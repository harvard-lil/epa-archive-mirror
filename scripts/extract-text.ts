import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { Worker } from "node:worker_threads";
import { createGzip } from "node:zlib";
import type {
  ExtractedRecord,
  ExtractionTask,
  Skip,
  TaskResult,
  WorkerMessage
} from "./extract-text-worker.ts";
import { findCaptureFiles, openZip, readPageList, readZipEntries, warcEntriesOf } from "./wacz.ts";

const usage = `Usage: node scripts/extract-text.ts --collection <collection.json> [options]

Writes one JSON line per document (url, title, wacz, timestamp, type, host, text) to a gzipped file.
Each WARC file is extracted by a separate worker thread; the results are then merged in
collection order, keeping the first successful capture of each URL. Listed pages that were
captured as redirects are replaced by their destinations, found through each WACZ's record index.

Options:
  --collection <path>     Path to the multi-WACZ collection.json (required)
  --output <path>         File to write (default: documents.jsonl.gz)
  --only <name>           Only extract from this WACZ, by name; may be repeated
  --workers <n>           Worker threads (default: number of CPUs)
  --document-timeout <s>  Give up on a document after this many seconds (default: 120)
  --skipped-log <path>    Write a JSON line for every page that was not extracted
  --help                  Show this message`;

interface CollectionResource {
  name: string;
  path: string;
}

interface PlannedTask extends ExtractionTask {
  compressedSize: number;
}

interface WaczSummary {
  waczPath: string;
  pageUrls: string[];
  taskIndexes: number[];
}

const { values: options } = parseArgs({
  options: {
    collection: { type: "string" },
    output: { type: "string", default: "documents.jsonl.gz" },
    only: { type: "string", multiple: true, default: [] },
    workers: { type: "string", default: String(os.availableParallelism()) },
    "document-timeout": { type: "string", default: "120" },
    "skipped-log": { type: "string" },
    help: { type: "boolean", default: false }
  }
});

if (options.help || !options.collection) {
  console.log(usage);
  process.exit(options.help ? 0 : 1);
}

const collectionPath = path.resolve(options.collection);
const outputPath = path.resolve(options.output);
const workerCount = Number(options.workers);
const documentTimeoutSeconds = Number(options["document-timeout"]);

for (const [name, value] of [
  ["--workers", workerCount],
  ["--document-timeout", documentTimeoutSeconds]
] as const) {
  if (!Number.isInteger(value) || value < 1) {
    console.error(`${name} must be a positive integer\n`);
    console.log(usage);
    process.exit(1);
  }
}

// Node shares 4 helper threads for gzip and file I/O across all workers unless told otherwise
process.env.UV_THREADPOOL_SIZE ??= "16";

const startTime = Date.now();
const minutesElapsed = () => ((Date.now() - startTime) / 60_000).toFixed(1);

async function planTasks(
  resources: CollectionResource[],
  collectionDir: string,
  tempDir: string
): Promise<{ tasks: PlannedTask[]; waczSummaries: WaczSummary[] }> {
  const tasks: PlannedTask[] = [];
  const waczSummaries: WaczSummary[] = [];
  for (const resource of resources) {
    const waczFile = path.join(collectionDir, resource.path);
    const zip = await openZip(waczFile);
    try {
      const entries = await readZipEntries(zip);
      const pages = await readPageList(zip, entries);
      const warcEntries = warcEntriesOf(entries);
      console.log(
        `${resource.name}: ${pages.size} pages listed in ${warcEntries.length} WARC files`
      );

      const summary: WaczSummary = {
        waczPath: resource.path,
        pageUrls: [...pages.keys()],
        taskIndexes: []
      };
      for (const entry of warcEntries) {
        const index = tasks.length;
        summary.taskIndexes.push(index);
        tasks.push({
          index,
          waczFile,
          waczPath: resource.path,
          warcEntryName: entry.fileName,
          outputPath: path.join(tempDir, `${index}.jsonl`),
          skipUrls: [],
          compressedSize: entry.compressedSize
        });
      }
      waczSummaries.push(summary);
    } finally {
      zip.close();
    }
  }
  return { tasks, waczSummaries };
}

type AttemptOutcome =
  { result: TaskResult } | { failedUrl: string | null; reason: string; detail: string };

// Runs one task in a fresh worker, so pdfium's memory is released after each WARC
function attemptTask(task: PlannedTask): Promise<AttemptOutcome> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./extract-text-worker.ts", import.meta.url), {
      workerData: task
    });
    let currentUrl: string | null = null;
    let timer: NodeJS.Timeout | undefined;
    let settled = false;

    const finish = (outcome: AttemptOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(outcome);
    };

    worker.on("message", (message: WorkerMessage) => {
      if ("started" in message || "progress" in message) {
        currentUrl = "started" in message ? message.started : message.progress;
        clearTimeout(timer);
        timer = setTimeout(
          () =>
            finish({
              failedUrl: currentUrl,
              reason: "extraction timed out",
              detail: `no progress after ${documentTimeoutSeconds} s`
            }),
          documentTimeoutSeconds * 1000
        );
      } else if ("finished" in message) {
        currentUrl = null;
        clearTimeout(timer);
      } else if ("result" in message) {
        finish({ result: message.result });
      } else {
        finish({ failedUrl: currentUrl, reason: "worker error", detail: message.error });
      }
    });
    worker.on("error", (error) =>
      finish({ failedUrl: currentUrl, reason: "worker crashed", detail: String(error) })
    );
    worker.on("exit", (code) =>
      finish({ failedUrl: currentUrl, reason: "worker crashed", detail: `exit code ${code}` })
    );
  });
}

// Each retry skips one more document, so retrying always terminates
async function runTask(task: PlannedTask): Promise<TaskResult> {
  const recoveredSkips: Skip[] = [];
  for (;;) {
    const outcome = await attemptTask(task);
    if ("result" in outcome) {
      outcome.result.skips.push(...recoveredSkips);
      return outcome.result;
    }
    const label = `${path.basename(task.waczPath)} ${path.basename(task.warcEntryName)}`;
    if (!outcome.failedUrl || task.skipUrls.includes(outcome.failedUrl)) {
      throw new Error(`${label}: ${outcome.reason} (${outcome.detail})`);
    }
    console.warn(`  ${label}: ${outcome.reason} on ${outcome.failedUrl}; retrying without it`);
    recoveredSkips.push({ url: outcome.failedUrl, reason: outcome.reason, detail: outcome.detail });
    task.skipUrls.push(outcome.failedUrl);
  }
}

// Results are stored by task index, so later batches of tasks can share the array
async function runTasks(tasks: PlannedTask[], results: TaskResult[]): Promise<void> {
  // Largest WARCs first, so one big file isn't left running alone at the end
  const queue = [...tasks].sort((a, b) => b.compressedSize - a.compressedSize);
  let completed = 0;

  async function takeTasks(): Promise<void> {
    for (let task = queue.shift(); task; task = queue.shift()) {
      const result = await runTask(task);
      results[task.index] = result;
      completed++;
      console.log(
        `  [${completed}/${tasks.length}] ${path.basename(task.waczPath)} ${path.basename(task.warcEntryName)}: ` +
          `${result.recordCount} documents (${minutesElapsed()} min)`
      );
    }
  }

  await Promise.all(Array.from({ length: Math.min(workerCount, tasks.length) }, takeTasks));
}

const maxRedirectHops = 3;

async function planRedirectTasks(
  resources: CollectionResource[],
  collectionDir: string,
  tempDir: string,
  destinations: Map<string, string>,
  firstIndex: number
): Promise<PlannedTask[]> {
  const tasksByFile = new Map<string, PlannedTask>();
  const wantedUrls = new Set(destinations.keys());
  for (const resource of resources) {
    const waczFile = path.join(collectionDir, resource.path);
    const zip = await openZip(waczFile);
    try {
      const entries = await readZipEntries(zip);
      for (const [url, warcEntryNames] of await findCaptureFiles(zip, entries, wantedUrls)) {
        for (const warcEntryName of warcEntryNames) {
          const entry = entries.get(warcEntryName);
          if (!entry) continue;
          const key = `${waczFile}\n${warcEntryName}`;
          if (!tasksByFile.has(key)) {
            const index = firstIndex + tasksByFile.size;
            tasksByFile.set(key, {
              index,
              waczFile,
              waczPath: resource.path,
              warcEntryName,
              outputPath: path.join(tempDir, `${index}.jsonl`),
              skipUrls: [],
              extraPages: {},
              compressedSize: entry.compressedSize
            });
          }
          tasksByFile.get(key)!.extraPages![url] = { redirectedFrom: destinations.get(url) };
        }
      }
    } finally {
      zip.close();
    }
  }
  return [...tasksByFile.values()];
}

// The crawler records https captures of pages that redirect to plain http
function schemeVariants(url: string): string[] {
  if (url.startsWith("http://")) return [url, `https://${url.slice("http://".length)}`];
  if (url.startsWith("https://")) return [url, `http://${url.slice("https://".length)}`];
  return [url];
}

/** Extracts the destinations of listed pages that were only captured as redirects; returns every redirect seen */
async function followRedirects(
  resources: CollectionResource[],
  collectionDir: string,
  tempDir: string,
  tasks: PlannedTask[],
  results: TaskResult[]
): Promise<Map<string, string>> {
  const okUrls = new Set(results.flatMap((result) => result.okUrls));
  const redirects = new Map(
    results.flatMap((result) => result.redirects.map(({ url, target }) => [url, target]))
  );
  const attemptedUrls = new Set<string>();
  const listedPageOf = new Map<string, string>();
  let sources = [...redirects.keys()].filter((url) => !okUrls.has(url));

  for (let hop = 1; hop <= maxRedirectHops; hop++) {
    // Each destination is mapped to the listed page whose redirect led to it
    const destinations = new Map<string, string>();
    let targetCount = 0;
    for (const source of sources) {
      const target = redirects.get(source);
      if (!target || attemptedUrls.has(target)) continue;
      const variants = schemeVariants(target);
      if (variants.some((variant) => okUrls.has(variant))) continue;
      targetCount++;
      for (const variant of variants) {
        attemptedUrls.add(variant);
        destinations.set(variant, listedPageOf.get(source) ?? source);
      }
    }
    if (!destinations.size) break;

    const redirectTasks = await planRedirectTasks(
      resources,
      collectionDir,
      tempDir,
      destinations,
      tasks.length
    );
    console.log(
      `Following ${targetCount} redirects: ${redirectTasks.length} WARC files hold their destinations (${minutesElapsed()} min)`
    );
    tasks.push(...redirectTasks);
    await runTasks(redirectTasks, results);
    for (const task of redirectTasks) {
      for (const url of results[task.index].okUrls) okUrls.add(url);
      for (const { url, target } of results[task.index].redirects) redirects.set(url, target);
    }
    for (const [destination, listedPage] of destinations) listedPageOf.set(destination, listedPage);
    sources = [...destinations.keys()];
  }
  return redirects;
}

function finalDestination(url: string, redirects: Map<string, string>): string | null {
  let current = url;
  for (let hop = 0; hop <= maxRedirectHops; hop++) {
    const next = schemeVariants(current)
      .map((variant) => redirects.get(variant))
      .find(Boolean);
    if (!next) break;
    current = next;
  }
  return current === url ? null : current;
}

/** Maps each redirect destination, under both schemes, to the listed pages that redirect to it */
function redirectSourcesByDestination(
  waczSummaries: WaczSummary[],
  redirects: Map<string, string>
): Map<string, Set<string>> {
  const sourcesByDestination = new Map<string, Set<string>>();
  for (const summary of waczSummaries) {
    for (const url of summary.pageUrls) {
      const destination = finalDestination(url, redirects);
      if (!destination) continue;
      for (const variant of schemeVariants(destination)) {
        if (!sourcesByDestination.has(variant)) sourcesByDestination.set(variant, new Set());
        sourcesByDestination.get(variant)!.add(url);
      }
    }
  }
  return sourcesByDestination;
}

async function mergeResults(
  tasks: PlannedTask[],
  results: TaskResult[],
  waczSummaries: WaczSummary[],
  redirects: Map<string, string>
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const count = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);

  const output = createGzip();
  const outputFile = createWriteStream(outputPath);
  output.pipe(outputFile);

  const sourcesByDestination = redirectSourcesByDestination(waczSummaries, redirects);
  const extractedUrls = new Set<string>();
  for (const task of tasks) {
    const lines = createInterface({
      input: createReadStream(task.outputPath),
      crlfDelay: Infinity
    });
    for await (const line of lines) {
      if (!line) continue;
      const { contentSource, listedType, redirectedFrom, ...documentRecord } = JSON.parse(
        line
      ) as ExtractedRecord;
      if (extractedUrls.has(documentRecord.url)) {
        count("duplicate captures dropped");
        continue;
      }
      extractedUrls.add(documentRecord.url);
      count(`extracted: ${documentRecord.type}`);
      if (listedType) count(`listed as ${listedType} but contained ${documentRecord.type}`);
      if (redirectedFrom) count("extracted: redirect destinations");
      if (documentRecord.type === "HTML") count(`HTML content taken from ${contentSource}`);
      else if (!documentRecord.text) count("PDFs with no text layer");
      const ownAddresses = schemeVariants(documentRecord.url);
      const redirectSources = [...(sourcesByDestination.get(documentRecord.url) ?? [])].filter(
        (source) => !ownAddresses.includes(source)
      );
      if (redirectSources.length) {
        documentRecord.redirectSources = redirectSources;
        count("documents with redirect sources");
      }
      if (!output.write(JSON.stringify(documentRecord) + "\n")) await once(output, "drain");
    }
  }
  output.end();
  await once(outputFile, "finish");

  const skippedLog = options["skipped-log"] ? createWriteStream(options["skipped-log"]) : null;
  const reportedUrls = new Set<string>();
  const reportSkip = (waczPath: string, { url, reason, detail }: Skip) => {
    if (extractedUrls.has(url) || reportedUrls.has(url)) return;
    reportedUrls.add(url);
    count(`skipped: ${reason}`);
    skippedLog?.write(JSON.stringify({ url, wacz: waczPath, reason, detail }) + "\n");
  };

  for (const task of tasks) {
    for (const skip of results[task.index].skips) reportSkip(task.waczPath, skip);
  }
  for (const summary of waczSummaries) {
    const seenUrls = new Set(summary.taskIndexes.flatMap((index) => results[index].seenUrls));
    for (const url of summary.pageUrls) {
      const destination = finalDestination(url, redirects);
      if (destination) {
        const extracted = schemeVariants(destination).some((variant) => extractedUrls.has(variant));
        const reason = extracted
          ? "redirected (destination extracted)"
          : "redirected (destination not extracted)";
        reportSkip(summary.waczPath, { url, reason, detail: destination });
      } else {
        const reason = seenUrls.has(url) ? "no 200 response" : "no response record found";
        reportSkip(summary.waczPath, { url, reason });
      }
    }
  }
  if (skippedLog) {
    skippedLog.end();
    await once(skippedLog, "finish");
  }
  return counts;
}

async function main() {
  const collection = JSON.parse(await readFile(collectionPath, "utf8")) as {
    resources: CollectionResource[];
  };
  const collectionDir = path.dirname(collectionPath);
  const onlyNames = new Set(options.only);
  const unknownNames = [...onlyNames].filter(
    (name) => !collection.resources.some((resource) => resource.name === name)
  );
  if (unknownNames.length) throw new Error(`Not in collection.json: ${unknownNames.join(", ")}`);
  const resources = collection.resources.filter(
    (resource) => !onlyNames.size || onlyNames.has(resource.name)
  );

  const tempDir = await mkdtemp(path.join(os.tmpdir(), "epa-extract-text-"));
  try {
    const { tasks, waczSummaries } = await planTasks(resources, collectionDir, tempDir);
    console.log(`Extracting ${tasks.length} WARC files with ${workerCount} workers`);
    const results: TaskResult[] = [];
    await runTasks(tasks, results);
    // Destinations are looked up across the whole collection, even when --only narrows the pages
    const redirects = await followRedirects(
      collection.resources,
      collectionDir,
      tempDir,
      tasks,
      results
    );
    console.log(`Merging (${minutesElapsed()} min)`);
    const counts = await mergeResults(tasks, results, waczSummaries, redirects);

    console.log(`\nWrote ${outputPath}`);
    console.log(`Finished in ${minutesElapsed()} minutes`);
    for (const [key, value] of [...counts].sort()) console.log(`  ${key}: ${value}`);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
