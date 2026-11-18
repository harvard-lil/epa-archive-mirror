import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import { createGunzip } from "node:zlib";
import { init as initPdfium } from "@embedpdf/pdfium";
import { isTag, isText } from "domhandler";
import type { AnyNode, Element, ParentNode } from "domhandler";
import { parseDocument } from "htmlparser2";
import { AsyncIterReader, WARCParser } from "warcio";
import type { WARCRecord } from "warcio";
import { openZip, openZipEntry, readPageList, readZipEntries } from "./wacz.ts";
import type { DocumentRecord, DocumentType, PageInfo } from "./wacz.ts";

export interface ExtractionTask {
  index: number;
  waczFile: string;
  waczPath: string;
  warcEntryName: string;
  outputPath: string;
  // Documents a previous attempt hung or crashed on
  skipUrls: string[];
  // Redirect destinations to extract instead of the WACZ's page list
  extraPages?: Record<string, PageInfo>;
}

export interface Redirect {
  url: string;
  target: string;
}

export interface Skip {
  url: string;
  reason: string;
  detail?: string;
}

export interface TaskResult {
  index: number;
  recordCount: number;
  seenUrls: string[];
  // URLs with a 200 response, whether or not extraction succeeded
  okUrls: string[];
  redirects: Redirect[];
  skips: Skip[];
}

export type ExtractedRecord = DocumentRecord & {
  contentSource: string;
  // Set when the content didn't match the type the page list gave
  listedType?: DocumentType;
  redirectedFrom?: string;
};

export type WorkerMessage =
  | { started: string }
  | { progress: string }
  | { finished: string }
  | { result: TaskResult }
  | { error: string };

class SkippedError extends Error {}

interface ExtractedDocument {
  title: string;
  text: string;
}

function documentTypeFor(mime: string | undefined): DocumentType | null {
  if (!mime) return null;
  if (mime.startsWith("text/html") || mime.startsWith("application/xhtml")) return "HTML";
  if (mime.startsWith("application/pdf")) return "PDF";
  return null;
}

const binarySignatures: [name: string, bytes: number[]][] = [
  ["Microsoft compound file", [0xd0, 0xcf, 0x11, 0xe0]],
  ["ZIP archive", [0x50, 0x4b, 0x03, 0x04]],
  ["PNG image", [0x89, 0x50, 0x4e, 0x47]],
  ["GIF image", [0x47, 0x49, 0x46, 0x38]],
  ["JPEG image", [0xff, 0xd8, 0xff]]
];

type SniffedType = DocumentType | { binary: string } | null;

/** Identifies a body by its opening bytes, since servers sometimes send a type that doesn't match */
function sniffDocumentType(body: Uint8Array): SniffedType {
  const binary = binarySignatures.find(([, bytes]) =>
    bytes.every((byte, index) => body[index] === byte)
  );
  if (binary) return { binary: binary[0] };
  const head = new TextDecoder("latin1").decode(body.subarray(0, 1024));
  if (/^(\xEF\xBB\xBF)?\s*<(!doctype html|html|head|body|title)\b/i.test(head)) return "HTML";
  // The PDF format allows the header anywhere in the first 1024 bytes
  if (head.includes("%PDF-")) return "PDF";
  return null;
}

function charsetFrom(text: string | null | undefined): string | null {
  return text?.match(/charset\s*=\s*["']?([\w.:-]+)/i)?.[1] ?? null;
}

function decodeHtml(body: Uint8Array, contentType: string | null): string {
  const leadingMarkup = Buffer.from(body.subarray(0, 4096)).toString("latin1");
  const declaredCharset =
    charsetFrom(contentType) ?? charsetFrom(leadingMarkup.match(/<meta[^>]*>/gi)?.join(" "));
  if (declaredCharset) {
    try {
      return new TextDecoder(declaredCharset).decode(body);
    } catch {
      // Unknown charset label; fall through to detection
    }
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return new TextDecoder("windows-1252").decode(body);
  }
}

const nonTextElements = new Set([
  "head",
  "title",
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "nav"
]);
const pageChromeElements = new Set([...nonTextElements, "header", "footer"]);

// Ordered from most to least specific, based on EPA templates from the 2000s through 2020s
const mainContentSelectors: [string, (element: Element) => boolean][] = [
  ["<main>", (element) => element.name === "main"],
  ['role="main"', (element) => element.attribs.role?.toLowerCase() === "main"],
  ['id="main-content"', (element) => element.attribs.id?.toLowerCase() === "main-content"],
  ['id="main"', (element) => element.attribs.id?.toLowerCase() === "main"],
  ['id="content"', (element) => element.attribs.id?.toLowerCase() === "content"]
];

function findFirstElement(root: ParentNode, test: (element: Element) => boolean): Element | null {
  const stack: AnyNode[] = [...root.children].reverse();
  while (stack.length) {
    const node = stack.pop()!;
    if (!isTag(node)) continue;
    if (test(node)) return node;
    for (let index = node.children.length - 1; index >= 0; index--)
      stack.push(node.children[index]);
  }
  return null;
}

function textOf(root: ParentNode, excludedElements: Set<string>): string {
  const textParts: string[] = [];
  const stack: AnyNode[] = [...root.children].reverse();
  while (stack.length) {
    const node = stack.pop()!;
    if (isText(node)) {
      textParts.push(node.data);
    } else if (isTag(node) && !excludedElements.has(node.name)) {
      textParts.push(" ");
      for (let index = node.children.length - 1; index >= 0; index--)
        stack.push(node.children[index]);
    }
  }
  return collapseWhitespace(textParts.join(""));
}

function extractHtml(html: string): ExtractedDocument & { contentSource: string } {
  const document = parseDocument(html);
  const titleElement = findFirstElement(document, (element) => element.name === "title");
  const title = titleElement ? textOf(titleElement, new Set()) : "";

  for (const [contentSource, test] of mainContentSelectors) {
    const element = findFirstElement(document, test);
    const text = element ? textOf(element, nonTextElements) : "";
    if (text) return { title, text, contentSource };
  }

  const body = findFirstElement(document, (element) => element.name === "body") ?? document;
  return { title, text: textOf(body, pageChromeElements), contentSource: "whole page" };
}

type Pdfium = Awaited<ReturnType<typeof initPdfium>>;

async function loadPdfium(): Promise<Pdfium> {
  const require = createRequire(import.meta.url);
  const wasmBinary = await readFile(require.resolve("@embedpdf/pdfium/pdfium.wasm"));
  const pdfium = await initPdfium({ wasmBinary: wasmBinary.buffer as ArrayBuffer });
  pdfium.PDFiumExt_Init();
  return pdfium;
}

const flattenSucceeded = 1;
const flattenForDisplay = 0;

// Annotation subtypes with no visible text of their own, from pdfium's fpdf_annot.h
const textlessAnnotationSubtypes = new Set([2 /* link */, 16 /* popup */]);

function hasTextBearingAnnotations(pdfium: Pdfium, page: number): boolean {
  const annotationCount = pdfium.FPDFPage_GetAnnotCount(page);
  for (let index = 0; index < annotationCount; index++) {
    const annotation = pdfium.FPDFPage_GetAnnot(page, index);
    if (!annotation) continue;
    const subtype = pdfium.FPDFAnnot_GetSubtype(annotation);
    pdfium.FPDFPage_CloseAnnot(annotation);
    if (!textlessAnnotationSubtypes.has(subtype)) return true;
  }
  return false;
}

// Annotation text (comments, stamps, form fields) only reaches the text layer once flattened
function loadPageWithAnnotations(pdfium: Pdfium, document: number, pageIndex: number): number {
  const page = pdfium.FPDF_LoadPage(document, pageIndex);
  if (!page || !hasTextBearingAnnotations(pdfium, page)) return page;
  if (pdfium.FPDFPage_Flatten(page, flattenForDisplay) !== flattenSucceeded) return page;
  // pdfium only sees flattened content after the page is reloaded
  pdfium.FPDF_ClosePage(page);
  return pdfium.FPDF_LoadPage(document, pageIndex);
}

// pdfium caches fonts and images per document and is capped at 2 GB, so long PDFs are reopened
const pagesPerDocumentOpen = 50;

function extractPdfText(pdfium: Pdfium, body: Uint8Array, onProgress: () => void): string {
  const runtime = pdfium.pdfium;
  const dataPointer = runtime.wasmExports.malloc(body.length);
  if (!dataPointer) throw new SkippedError("pdf too large for pdfium memory");
  runtime.HEAPU8.set(body, dataPointer);
  let document = pdfium.FPDF_LoadMemDocument(dataPointer, body.length, "");
  try {
    if (!document) {
      throw new SkippedError("pdf extraction failed", {
        cause: `pdfium error ${pdfium.FPDF_GetLastError()}`
      });
    }
    const pageTexts: string[] = [];
    const pageCount = pdfium.FPDF_GetPageCount(document);
    for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
      if (pageIndex > 0 && pageIndex % pagesPerDocumentOpen === 0) {
        pdfium.FPDF_CloseDocument(document);
        document = pdfium.FPDF_LoadMemDocument(dataPointer, body.length, "");
        onProgress();
      }
      const page = loadPageWithAnnotations(pdfium, document, pageIndex);
      if (!page) continue;
      const textPage = pdfium.FPDFText_LoadPage(page);
      const characterCount = textPage ? pdfium.FPDFText_CountChars(textPage) : 0;
      if (characterCount > 0) {
        // FPDFText_GetText writes UTF-16 plus a terminating null
        const textPointer = runtime.wasmExports.malloc((characterCount + 1) * 2);
        if (textPointer) {
          pdfium.FPDFText_GetText(textPage, 0, characterCount, textPointer);
          pageTexts.push(runtime.UTF16ToString(textPointer));
          runtime.wasmExports.free(textPointer);
        }
      }
      if (textPage) pdfium.FPDFText_ClosePage(textPage);
      pdfium.FPDF_ClosePage(page);
    }
    return collapseWhitespace(pageTexts.join("\n"));
  } finally {
    if (document) pdfium.FPDF_CloseDocument(document);
    runtime.wasmExports.free(dataPointer);
  }
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function titleFromUrl(url: string): string {
  try {
    const { hostname, pathname } = new URL(url);
    return decodeURIComponent(pathname.split("/").filter(Boolean).pop() ?? hostname);
  } catch {
    return url;
  }
}

function toReplayTimestamp(isoDate: string): string {
  return isoDate.replace(/\D/g, "").slice(0, 14);
}

async function extractDocument(
  pdfium: Pdfium,
  record: WARCRecord,
  url: string,
  page: PageInfo,
  documentType: DocumentType,
  waczPath: string,
  onProgress: () => void
): Promise<ExtractedRecord> {
  const body = await record.readFully(true);
  if (!body.length) throw new SkippedError("empty response", { cause: "0 bytes" });
  const sniffed = sniffDocumentType(body);
  if (sniffed && typeof sniffed === "object") {
    throw new SkippedError("unsupported type", {
      cause: `${sniffed.binary} listed as ${documentType}`
    });
  }
  const actualType = sniffed ?? documentType;

  let extracted: ExtractedDocument;
  let contentSource = "pdf";
  if (actualType === "HTML") {
    const contentType = record.httpHeaders?.headers.get("content-type") ?? null;
    ({ contentSource, ...extracted } = extractHtml(decodeHtml(body, contentType)));
  } else {
    extracted = { title: "", text: extractPdfText(pdfium, body, onProgress) };
  }

  return {
    url,
    title: extracted.title || page.title?.trim() || titleFromUrl(url),
    wacz: waczPath,
    timestamp: toReplayTimestamp(record.warcDate ?? ""),
    type: actualType,
    host: new URL(url).hostname,
    text: extracted.text,
    contentSource,
    ...(actualType !== documentType && { listedType: documentType }),
    ...(page.redirectedFrom && { redirectedFrom: page.redirectedFrom })
  };
}

function redirectTarget(
  url: string,
  status: string,
  location: string | null | undefined
): string | null {
  if (!status.startsWith("3") || !location) return null;
  try {
    const target = new URL(location, url);
    target.hash = "";
    return target.href === url ? null : target.href;
  } catch {
    return null;
  }
}

async function runTask(
  task: ExtractionTask,
  report: (message: WorkerMessage) => void
): Promise<TaskResult> {
  let pdfium = await loadPdfium();
  const zip = await openZip(task.waczFile);
  try {
    const entries = await readZipEntries(zip);
    const pages = task.extraPages
      ? new Map(Object.entries(task.extraPages))
      : await readPageList(zip, entries);
    const entry = entries.get(task.warcEntryName);
    if (!entry) throw new Error(`${task.warcEntryName} not found in ${task.waczPath}`);

    const rawStream = await openZipEntry(zip, entry);
    // Node's built-in gzip is several times faster than warcio's JavaScript decompressor
    const stream = task.warcEntryName.endsWith(".gz") ? rawStream.pipe(createGunzip()) : rawStream;
    const parser = new WARCParser(new AsyncIterReader(stream, null));

    const output = createWriteStream(task.outputPath);
    const skipUrls = new Set(task.skipUrls);
    const handledUrls = new Set<string>();
    const seenUrls = new Set<string>();
    const redirects: Redirect[] = [];
    const skips: Skip[] = [];
    let recordCount = 0;

    for await (const record of parser) {
      if (record.warcType !== "response") continue;
      const url = record.warcTargetURI;
      if (!url) continue;
      const page = pages.get(url);
      if (!page || handledUrls.has(url)) continue;
      seenUrls.add(url);
      const status = String(record.httpHeaders?.statusCode);
      if (status !== "200") {
        const target = redirectTarget(url, status, record.httpHeaders?.headers.get("location"));
        if (target) redirects.push({ url, target });
        continue;
      }
      handledUrls.add(url);
      if (skipUrls.has(url)) continue;

      const contentType = record.httpHeaders?.headers.get("content-type") ?? undefined;
      const documentType = documentTypeFor(page.mime ?? contentType);
      if (!documentType) {
        skips.push({ url, reason: "unsupported type", detail: page.mime });
        continue;
      }

      report({ started: url });
      try {
        const documentRecord = await extractDocument(
          pdfium,
          record,
          url,
          page,
          documentType,
          task.waczPath,
          () => report({ progress: url })
        );
        recordCount++;
        if (!output.write(JSON.stringify(documentRecord) + "\n")) await once(output, "drain");
      } catch (error) {
        const reason = error instanceof SkippedError ? error.message : "extraction error";
        skips.push({ url, reason, detail: String((error as Error).cause ?? error) });
        // An aborted WebAssembly instance can't be trusted with the next document
        if (error instanceof WebAssembly.RuntimeError) pdfium = await loadPdfium();
      }
      report({ finished: url });
    }
    output.end();
    await once(output, "finish");

    return {
      index: task.index,
      recordCount,
      seenUrls: [...seenUrls],
      okUrls: [...handledUrls],
      redirects,
      skips
    };
  } finally {
    zip.close();
  }
}

if (parentPort) {
  const port = parentPort;
  const report = (message: WorkerMessage) => port.postMessage(message);
  try {
    report({ result: await runTask(workerData as ExtractionTask, report) });
  } catch (error) {
    report({ error: String(error) });
  }
}
