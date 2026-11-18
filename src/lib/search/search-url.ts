import { resolve } from "$app/paths";
import { facetNames, type Filters } from "./search-index.ts";

export function searchUrl(query: string, filters: Filters, exact = false) {
  const entries = [
    ...(query ? [["q", query]] : []),
    ...facetNames.flatMap((facet) => (filters[facet] ?? []).map((value) => [facet, value])),
    ...(filters.includeErrorPages ? [["errors", ""]] : []),
    ...(exact ? [["exact", ""]] : [])
  ];
  return resolve(`/?${new URLSearchParams(entries)}`);
}

/** The WACZ is optional; given its path, the viewer finds the page without searching every WACZ */
export function viewerUrl(archivedUrl: string, timestamp?: string, waczPath?: string) {
  const waczName = waczPath?.split("/").at(-1);
  const entries = [
    ["url", archivedUrl],
    ...(timestamp ? [["ts", timestamp]] : []),
    ...(waczName ? [["wacz", waczName]] : [])
  ];
  return resolve(`/?${new URLSearchParams(entries)}`);
}
