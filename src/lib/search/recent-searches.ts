import type { SearchOutcome, SearchResult } from "./search.ts";

export interface RememberedSearch {
  outcome: SearchOutcome;
  /** Every result shown so far, including those loaded with "More results" */
  results: SearchResult[];
}

/** The most recently used searches, so going back to one shows it at once */
export class RecentSearches {
  // Insertion order doubles as recency: a search is moved to the end each time it's used
  private readonly searches = new Map<string, RememberedSearch>();
  private readonly size: number;

  constructor(size: number) {
    this.size = size;
  }

  get(key: string): RememberedSearch | undefined {
    const search = this.searches.get(key);
    if (search) this.remember(key, search);
    return search;
  }

  remember(key: string, search: RememberedSearch): void {
    this.searches.delete(key);
    this.searches.set(key, search);
    if (this.searches.size > this.size) this.searches.delete(this.searches.keys().next().value!);
  }
}
