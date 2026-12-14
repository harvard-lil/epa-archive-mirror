import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import yauzl from "yauzl";
import type { Entry, ZipFile } from "yauzl";

export type DocumentType = "HTML" | "PDF";

export interface DocumentRecord {
  url: string;
  title: string;
  wacz: string;
  timestamp: string;
  type: DocumentType;
  host: string;
  text: string;
  /** Listed addresses that were captured only as redirects to this page */
  redirectSources?: string[];
}

export interface PageInfo {
  title?: string;
  mime?: string;
  // The listed page that redirected here, for pages reached by following a redirect
  redirectedFrom?: string;
}

export function openZip(file: string): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: false }, (error, zip) =>
      error ? reject(error) : resolve(zip)
    );
  });
}

export function readZipEntries(zip: ZipFile): Promise<Map<string, Entry>> {
  return new Promise((resolve, reject) => {
    const entries = new Map<string, Entry>();
    zip.on("entry", (entry: Entry) => {
      entries.set(entry.fileName, entry);
      zip.readEntry();
    });
    zip.on("end", () => resolve(entries));
    zip.on("error", reject);
    zip.readEntry();
  });
}

export function openZipEntry(zip: ZipFile, entry: Entry): Promise<Readable> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => (error ? reject(error) : resolve(stream)));
  });
}

async function readZipText(zip: ZipFile, entry: Entry): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of await openZipEntry(zip, entry)) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

export async function readPageList(
  zip: ZipFile,
  entries: Map<string, Entry>
): Promise<Map<string, PageInfo>> {
  const pages = new Map<string, PageInfo>();
  for (const name of ["pages/pages.jsonl", "pages/extraPages.jsonl"]) {
    const entry = entries.get(name);
    if (!entry) continue;
    for (const line of (await readZipText(zip, entry)).split("\n")) {
      if (!line.trim()) continue;
      const page = JSON.parse(line);
      if (page.url && !pages.has(page.url))
        pages.set(page.url, { title: page.title, mime: page.mime });
    }
  }
  return pages;
}

export function warcEntriesOf(entries: Map<string, Entry>): Entry[] {
  return [...entries.values()]
    .filter((entry) => /^archive\/.+\.warc(\.gz)?$/.test(entry.fileName))
    .sort((a, b) => a.fileName.localeCompare(b.fileName));
}

/** Maps each of the given URLs to the WARC files holding a capture of it, using the WACZ's record index */
export async function findCaptureFiles(
  zip: ZipFile,
  entries: Map<string, Entry>,
  urls: Set<string>
): Promise<Map<string, Set<string>>> {
  const captureFiles = new Map<string, Set<string>>();
  const index = entries.get("indexes/index.cdx.gz") ?? entries.get("indexes/index.cdx");
  if (!index) return captureFiles;
  const raw = await openZipEntry(zip, index);
  const input = index.fileName.endsWith(".gz") ? raw.pipe(createGunzip()) : raw;
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    const fieldsStart = line.indexOf("{");
    // Reading the URL before parsing the line skips the cost of parsing millions of unwanted records
    const urlMatch =
      fieldsStart >= 0 && /"url": ?"((?:[^"\\]|\\.)*)"/.exec(line.slice(fieldsStart));
    if (!urlMatch) continue;
    const url = urlMatch[1].includes("\\")
      ? (JSON.parse(`"${urlMatch[1]}"`) as string)
      : urlMatch[1];
    if (!urls.has(url)) continue;
    const { filename } = JSON.parse(line.slice(fieldsStart)) as { filename?: string };
    if (!filename) continue;
    if (!captureFiles.has(url)) captureFiles.set(url, new Set());
    captureFiles.get(url)!.add(`archive/${filename}`);
  }
  return captureFiles;
}
