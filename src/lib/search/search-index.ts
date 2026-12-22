import sqliteWorkerUrl from "sql.js-httpvfs/dist/sqlite.worker.js?url";
import sqliteWasmUrl from "sql.js-httpvfs/dist/sql-wasm.wasm?url";
import { addressBucket, addressKey } from "./addresses.ts";
import { parseWordList, type WordList } from "./suggestions.ts";
import { toFtsQuery } from "./query.ts";

export const facetNames = ["type"] as const;
export type Facet = (typeof facetNames)[number];
export interface Filters extends Partial<Record<Facet, string[]>> {
  /** Include "page not found" and similar pages, which are left out by default */
  includeErrorPages?: boolean;
}

export const hasFacetFilters = (filters: Filters) =>
  facetNames.some((facet) => filters[facet]?.length);

export interface ArchivedDocument {
  url: string;
  title: string;
  wacz: string;
  /** 14-digit capture time, as in WARC records: YYYYMMDDhhmmss */
  timestamp: string;
  type: "HTML" | "PDF";
  host: string;
  text: string;
}

export interface SearchIndex {
  documentCount: number;
  /** Document count for each value of each facet */
  facets: Record<Facet, Map<string, number>>;
  count(query: string, filters: Filters): Promise<number>;
  rankedIds(query: string, filters: Filters, offset: number, limit: number): Promise<number[]>;
  fetchDocument(id: number): Promise<ArchivedDocument>;
  /** The id of the document archived at this address, or that it redirects to */
  lookupAddress(address: string): Promise<number | null>;
  loadWordList(): Promise<WordList>;
}

// Repeated searches show the same documents, which would otherwise be fetched again
const documentCacheSize = 200;

// Larger requests mean fewer round trips per search, at the cost of downloading more unused data
const requestChunkSize = 256 * 1024;

async function fetchGzipText(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  // Some hosts mark .gz files as already compressed, so the browser hands back the decompressed text
  const isGzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (!isGzip) return new TextDecoder().decode(bytes);
  return new Response(
    new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))
  ).text();
}

function indexBase(baseUrl: string): string {
  return baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
}

async function lookupAddressId(baseUrl: string, address: string): Promise<number | null> {
  const key = addressKey(address);
  if (!key) return null;
  try {
    const ids = JSON.parse(
      await fetchGzipText(`${indexBase(baseUrl)}urls/${await addressBucket(key)}.json.gz`)
    ) as Record<string, number>;
    return Object.hasOwn(ids, key) ? ids[key] : null;
  } catch {
    return null;
  }
}

async function fetchArchivedDocument(baseUrl: string, id: number): Promise<ArchivedDocument> {
  const text = await fetchGzipText(
    `${indexBase(baseUrl)}documents/${Math.floor(id / 1000)}/${id}.json.gz`
  );
  return JSON.parse(text) as ArchivedDocument;
}

export interface ArchivedCapture {
  /** File name of the WACZ holding the document */
  wacz: string;
  /** Left out when the address redirects, since the time is the destination's */
  timestamp?: string;
}

/** Where and when an address was captured, read from the index's files without opening the database */
export async function findCapture(
  baseUrl: string,
  address: string
): Promise<ArchivedCapture | null> {
  const id = await lookupAddressId(baseUrl, address);
  if (id === null) return null;
  const document = await fetchArchivedDocument(baseUrl, id);
  const sameAddress = addressKey(document.url) === addressKey(address);
  return {
    wacz: document.wacz.split("/").at(-1)!,
    ...(sameAddress ? { timestamp: document.timestamp } : {})
  };
}

export async function openSearchIndex(baseUrl: string): Promise<SearchIndex> {
  const base = indexBase(baseUrl);
  const { createDbWorker } = await import("sql.js-httpvfs");
  const worker = await createDbWorker(
    [
      {
        from: "inline",
        config: { serverMode: "full", url: `${base}search.sqlite3`, requestChunkSize }
      }
    ],
    new URL(sqliteWorkerUrl, location.href).href,
    new URL(sqliteWasmUrl, location.href).href
  );
  const run = <Row>(sql: string, params: unknown[] = []) =>
    worker.db.query(sql, params) as Promise<Row[]>;

  const facets = Object.fromEntries(facetNames.map((facet) => [facet, new Map()])) as Record<
    Facet,
    Map<string, number>
  >;
  const facetCodes = Object.fromEntries(facetNames.map((facet) => [facet, new Map()])) as Record<
    Facet,
    Map<string, number>
  >;
  const facetRows = await run<{
    facet: Facet;
    code: number;
    value: string;
    document_count: number;
  }>(
    `SELECT facet, code, value, document_count FROM facet_values
     WHERE facet IN (${facetNames.map(() => "?").join(", ")}) ORDER BY document_count DESC`,
    [...facetNames]
  );
  for (const row of facetRows) {
    facets[row.facet].set(row.value, row.document_count);
    facetCodes[row.facet].set(row.value, row.code);
  }
  const documentCount = [...facets.type.values()].reduce((sum, count) => sum + count, 0);

  // Values come from fixed facet names and numeric codes, never from the query text
  function filterConditions(filters: Filters): string[] {
    const conditions = facetNames.flatMap((facet) => {
      const values = filters[facet];
      if (!values?.length) return [];
      const codes = values.map((value) => facetCodes[facet].get(value) ?? -1);
      return [`facets.${facet}_code IN (${codes.join(", ")})`];
    });
    if (!filters.includeErrorPages) conditions.push("facets.error_page = 0");
    return conditions;
  }

  // CROSS JOIN keeps the full-text match as the outer loop, so filters only check matching documents
  function matchingFrom(match: string, conditions: string[]): string {
    if (!match) return `facets WHERE ${conditions.join(" AND ")}`;
    if (!conditions.length) return "documents_fts WHERE documents_fts MATCH ?";
    return (
      "documents_fts CROSS JOIN facets ON facets.id = documents_fts.rowid " +
      `WHERE documents_fts MATCH ? AND ${conditions.join(" AND ")}`
    );
  }

  let wordListPromise: Promise<WordList> | undefined;
  // Insertion order doubles as recency: a document is moved to the end each time it's used
  const documentCache = new Map<number, Promise<ArchivedDocument>>();

  return {
    documentCount,
    facets,

    async count(query, filters) {
      const match = toFtsQuery(query);
      if (!match && !hasFacetFilters(filters)) return 0;
      const conditions = filterConditions(filters);
      const [{ total }] = await run<{ total: number }>(
        `SELECT count(*) AS total FROM ${matchingFrom(match, conditions)}`,
        match ? [match] : []
      );
      return total;
    },

    async rankedIds(query, filters, offset, limit) {
      const match = toFtsQuery(query);
      if (!match && !hasFacetFilters(filters)) return [];
      const conditions = filterConditions(filters);
      const sql = match
        ? `SELECT documents_fts.rowid AS id FROM ${matchingFrom(match, conditions)} ORDER BY rank LIMIT ? OFFSET ?`
        : `SELECT facets.id AS id FROM ${matchingFrom(match, conditions)} ORDER BY facets.id LIMIT ? OFFSET ?`;
      const rows = await run<{ id: number }>(sql, match ? [match, limit, offset] : [limit, offset]);
      return rows.map((row) => row.id);
    },

    fetchDocument(id) {
      const cached = documentCache.get(id);
      if (cached) {
        documentCache.delete(id);
        documentCache.set(id, cached);
        return cached;
      }
      const loading = fetchArchivedDocument(base, id);
      documentCache.set(id, loading);
      loading.catch(() => documentCache.delete(id));
      if (documentCache.size > documentCacheSize) {
        documentCache.delete(documentCache.keys().next().value!);
      }
      return loading;
    },

    lookupAddress(address) {
      return lookupAddressId(base, address);
    },

    loadWordList() {
      wordListPromise ??= fetchGzipText(`${base}words.tsv.gz`).then(parseWordList);
      wordListPromise.catch(() => (wordListPromise = undefined));
      return wordListPromise;
    }
  };
}
