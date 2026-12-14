import { createReadStream, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { createGunzip, gzipSync } from "node:zlib";
import { addressBucket, addressKey } from "../src/lib/search/addresses.ts";
import { isErrorPage } from "./error-pages.ts";
import type { DocumentRecord } from "./wacz.ts";

const usage = `Usage: node scripts/build-search-index.ts --documents <documents.jsonl.gz> [options]

Builds a SQLite full-text search database, plus one gzipped JSON file per document,
from the output of scripts/extract-text.ts.

Writes into the output directory:
  search.sqlite3                 Full-text index (FTS5) and filter values
  documents/<id / 1000>/<id>.json.gz   Each document's metadata and text, for results and excerpts
  words.tsv.gz                   Words found in at least 5 documents, with document counts, for spelling suggestions
  urls/<hash prefix>.json.gz     Document ids by address, including addresses that redirect, for pasted addresses

Options:
  --documents <path>      Gzipped JSON lines file written by extract-text.ts (required)
  --output <path>         Directory to write to (default: search-index)
  --max-chars <n>         Keep at most this many characters per document; 0 for no limit (default: 100000)
  --page-size <bytes>     SQLite page size (default: 4096)
  --help                  Show this message`;

const { values: options } = parseArgs({
  options: {
    documents: { type: "string" },
    output: { type: "string", default: "search-index" },
    "max-chars": { type: "string", default: "100000" },
    "page-size": { type: "string", default: "4096" },
    help: { type: "boolean", default: false }
  }
});

if (options.help || !options.documents) {
  console.log(usage);
  process.exit(options.help ? 0 : 1);
}

const documentsPath = path.resolve(options.documents);
const outputDir = path.resolve(options.output);
const databasePath = path.join(outputDir, "search.sqlite3");
const documentsDir = path.join(outputDir, "documents");
const wordListPath = path.join(outputDir, "words.tsv.gz");
const addressesDir = path.join(outputDir, "urls");
const maxChars = Number(options["max-chars"]);
const pageSize = Number(options["page-size"]);

if (!Number.isInteger(maxChars) || maxChars < 0) {
  console.error("--max-chars must be a non-negative integer\n");
  console.log(usage);
  process.exit(1);
}
// SQLite page sizes must be a power of two from 512 to 65536
if (
  !Number.isInteger(pageSize) ||
  pageSize < 512 ||
  pageSize > 65536 ||
  (pageSize & (pageSize - 1)) !== 0
) {
  console.error("--page-size must be a power of two between 512 and 65536\n");
  console.log(usage);
  process.exit(1);
}

const facetNames = ["type"] as const;
type Facet = (typeof facetNames)[number];

class FacetCodes {
  private codes = Object.fromEntries(facetNames.map((facet) => [facet, new Map()])) as Record<
    Facet,
    Map<string, number>
  >;
  private counts = Object.fromEntries(facetNames.map((facet) => [facet, new Map()])) as Record<
    Facet,
    Map<string, number>
  >;

  codeFor(facet: Facet, value: string, counted: boolean): number {
    if (!this.codes[facet].has(value)) this.codes[facet].set(value, this.codes[facet].size);
    const count = this.counts[facet].get(value) ?? 0;
    this.counts[facet].set(value, counted ? count + 1 : count);
    return this.codes[facet].get(value)!;
  }

  *entries(): Generator<[Facet, number, string, number]> {
    for (const facet of facetNames) {
      for (const [value, code] of this.codes[facet]) {
        yield [facet, code, value, this.counts[facet].get(value)!];
      }
    }
  }
}

const minimumWordDocuments = 5;

function addDocumentWords(wordCounts: Map<string, number>, text: string): void {
  const wordsInDocument = new Set<string>();
  for (const [match] of text.matchAll(/\p{L}+/gu)) {
    if (match.length >= 3 && match.length <= 30) wordsInDocument.add(match.toLowerCase());
  }
  for (const word of wordsInDocument) wordCounts.set(word, (wordCounts.get(word) ?? 0) + 1);
}

function writeWordList(wordCounts: Map<string, number>): number {
  const kept = [...wordCounts]
    .filter(([, count]) => count >= minimumWordDocuments)
    .sort((a, b) => b[1] - a[1]);
  writeFileSync(
    wordListPath,
    gzipSync(kept.map(([word, count]) => `${word}\t${count}`).join("\n"))
  );
  return kept.length;
}

class AddressIds {
  private ownIds = new Map<string, number>();
  private redirectIds = new Map<string, number>();

  add(id: number, url: string, redirectSources: string[] = []): void {
    const ownKey = addressKey(url);
    if (ownKey && !this.ownIds.has(ownKey)) this.ownIds.set(ownKey, id);
    for (const source of redirectSources) {
      const key = addressKey(source);
      if (key && !this.redirectIds.has(key)) this.redirectIds.set(key, id);
    }
  }

  // Let a page's own address win over another page's redirect from it
  async write(): Promise<{ addressCount: number; fileCount: number }> {
    const merged = new Map([...this.redirectIds, ...this.ownIds]);
    const buckets = new Map<string, Record<string, number>>();
    for (const [key, id] of merged) {
      const bucket = await addressBucket(key);
      if (!buckets.has(bucket)) buckets.set(bucket, {});
      buckets.get(bucket)![key] = id;
    }
    mkdirSync(addressesDir, { recursive: true });
    for (const [bucket, ids] of buckets) {
      writeFileSync(path.join(addressesDir, `${bucket}.json.gz`), gzipSync(JSON.stringify(ids)));
    }
    return { addressCount: merged.size, fileCount: buckets.size };
  }
}

function documentFilePath(id: number): string {
  return path.join(documentsDir, String(Math.floor(id / 1000)), `${id}.json.gz`);
}

async function main() {
  const startTime = Date.now();
  const elapsed = () => `${((Date.now() - startTime) / 1000).toFixed(0)}s`;

  mkdirSync(outputDir, { recursive: true });
  rmSync(databasePath, { force: true });
  rmSync(documentsDir, { recursive: true, force: true });
  rmSync(addressesDir, { recursive: true, force: true });

  const db = new DatabaseSync(databasePath);
  // sql.js-httpvfs reads the file directly, so it needs the default rollback journal rather than WAL
  db.exec(`
    PRAGMA page_size = ${pageSize};
    PRAGMA journal_mode = DELETE;
    PRAGMA synchronous = OFF;
    CREATE TABLE facets (id INTEGER PRIMARY KEY, type_code INTEGER, error_page INTEGER);
    CREATE TABLE facet_values (facet TEXT, code INTEGER, value TEXT, document_count INTEGER);
    CREATE VIRTUAL TABLE documents_fts USING fts5(title, text, content = '', tokenize = 'porter unicode61');
    INSERT INTO documents_fts(documents_fts, rank) VALUES ('rank', 'bm25(5.0, 1.0)');
  `);

  const insertFts = db.prepare("INSERT INTO documents_fts (rowid, title, text) VALUES (?, ?, ?)");
  const insertFacet = db.prepare("INSERT INTO facets VALUES (?, ?, ?)");
  const facetCodes = new FacetCodes();
  const wordCounts = new Map<string, number>();
  const addressIds = new AddressIds();

  let id = 0;
  let documentBytes = 0;
  let errorPageCount = 0;
  db.exec("BEGIN");
  const lines = createInterface({
    input: createReadStream(documentsPath).pipe(createGunzip()),
    crlfDelay: Infinity
  });
  for await (const line of lines) {
    if (!line) continue;
    const { redirectSources, ...document } = JSON.parse(line) as DocumentRecord;
    const text = maxChars > 0 ? document.text.slice(0, maxChars) : document.text;
    id++;

    const errorPage = isErrorPage(document);
    if (errorPage) errorPageCount++;
    insertFts.run(id, document.title, text);
    if (!errorPage) {
      addDocumentWords(wordCounts, `${document.title} ${text}`);
      addressIds.add(id, document.url, redirectSources);
    }
    // Searches leave out error pages, so the counts shown beside filters do too
    insertFacet.run(id, facetCodes.codeFor("type", document.type, !errorPage), errorPage ? 1 : 0);

    const filePath = documentFilePath(id);
    if (id === 1 || id % 1000 === 0) mkdirSync(path.dirname(filePath), { recursive: true });
    const compressed = gzipSync(JSON.stringify({ ...document, text }));
    writeFileSync(filePath, compressed);
    documentBytes += compressed.length;

    if (id % 20000 === 0) console.log(`  ${id} documents (${elapsed()})`);
  }

  const insertFacetValue = db.prepare("INSERT INTO facet_values VALUES (?, ?, ?, ?)");
  for (const [facet, code, value, count] of facetCodes.entries()) {
    insertFacetValue.run(facet, code, value, count);
  }
  db.exec("COMMIT");
  const wordCount = writeWordList(wordCounts);
  wordCounts.clear();
  const { addressCount, fileCount } = await addressIds.write();

  console.log(`Inserted ${id} documents, ${errorPageCount} of them error pages (${elapsed()})`);
  console.log(`Merging the full-text index (${elapsed()})`);
  db.exec("INSERT INTO documents_fts(documents_fts) VALUES ('optimize')");
  console.log(`Compacting (${elapsed()})`);
  db.exec("VACUUM");
  db.close();

  const databaseMegabytes = (statSync(databasePath).size / 1024 ** 2).toFixed(0);
  const documentMegabytes = (documentBytes / 1024 ** 2).toFixed(0);
  console.log(`Wrote ${databasePath} (${databaseMegabytes} MB)`);
  console.log(`Wrote ${id} document files to ${documentsDir} (${documentMegabytes} MB)`);
  console.log(`Wrote ${wordCount} words to ${wordListPath}`);
  console.log(`Wrote ${addressCount} addresses to ${fileCount} files in ${addressesDir}`);
  console.log(`Finished in ${elapsed()}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
