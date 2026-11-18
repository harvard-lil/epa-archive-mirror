import { readFile } from "node:fs/promises";
import path from "node:path";
import { error } from "@sveltejs/kit";
import type { EntryGenerator, RequestHandler } from "./$types";

export const prerender = true;

// The service worker, and the viewer script that the service worker's replay page loads beside it
const replayFiles = ["sw.js", "ui.js"];

export const entries: EntryGenerator = () => replayFiles.map((file) => ({ file }));

// The package's exports don't include these files, so they're read from node_modules by path
export const GET: RequestHandler = async ({ params }) => {
  if (!replayFiles.includes(params.file)) error(404);
  const contents = await readFile(path.resolve("node_modules/replaywebpage", params.file), "utf8");
  return new Response(contents, { headers: { "Content-Type": "text/javascript" } });
};
