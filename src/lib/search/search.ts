import { buildExcerpt, queryStems, removeStopWords, type ExcerptPart } from "./query.ts";
import type { ArchivedDocument, Filters, SearchIndex } from "./search-index.ts";
import { suggestCorrection } from "./suggestions.ts";

export const resultsPerPage = 10;

export interface SearchOptions {
  filters?: Filters;
  ignoreStopWords?: boolean;
  /** Search exactly what was typed, without correcting or suggesting spellings */
  exact?: boolean;
}

export interface SearchResult extends Omit<ArchivedDocument, "text"> {
  id: number;
  excerpt: ExcerptPart[];
}

export interface Suggestion {
  query: string;
  total: number;
}

export interface SearchOutcome {
  /** The query results are shown for, which differs from what was typed after a spelling correction */
  query: string;
  /** What was typed, when it found nothing and a corrected spelling was searched instead */
  correctedFrom: string | null;
  ignoredWords: string[];
  total: number;
  results: SearchResult[];
  fetchResults(offset: number): Promise<SearchResult[]>;
  /** Resolves after the results are ready, since it may need to download the word list */
  suggestion: Promise<Suggestion | null>;
}

export async function searchArchive(
  index: SearchIndex,
  typedQuery: string,
  { filters = {}, ignoreStopWords = true, exact = false }: SearchOptions = {}
): Promise<SearchOutcome> {
  const effectiveQuery = (query: string) =>
    ignoreStopWords ? removeStopWords(query) : { query, ignored: [] };

  async function runQuery(query: string) {
    const { query: searchedQuery, ignored } = effectiveQuery(query);
    const stems = queryStems(searchedQuery);

    async function fetchResults(offset: number): Promise<SearchResult[]> {
      const ids = await index.rankedIds(searchedQuery, filters, offset, resultsPerPage);
      return Promise.all(
        ids.map(async (id) => {
          const { text, ...document } = await index.fetchDocument(id);
          return { ...document, id, excerpt: buildExcerpt(text, stems) };
        })
      );
    }

    const [total, results] = await Promise.all([
      index.count(searchedQuery, filters),
      fetchResults(0)
    ]);
    return { query, correctedFrom: null, ignoredWords: ignored, total, results, fetchResults };
  }

  async function findSuggestion(query: string): Promise<string | null> {
    if (exact || !query) return null;
    return suggestCorrection(query, await index.loadWordList());
  }

  const query = typedQuery.trim();
  const outcome = await runQuery(query);

  if (outcome.total === 0) {
    const correctedQuery = await findSuggestion(query).catch(() => null);
    const corrected = correctedQuery ? await runQuery(correctedQuery) : null;
    if (corrected?.total) {
      return { ...corrected, correctedFrom: query, suggestion: Promise.resolve(null) };
    }
    return { ...outcome, suggestion: Promise.resolve(null) };
  }

  const suggestion = findSuggestion(query)
    .then(async (suggestedQuery) => {
      if (!suggestedQuery) return null;
      const total = await index.count(effectiveQuery(suggestedQuery).query, filters);
      return total ? { query: suggestedQuery, total } : null;
    })
    .catch((error) => {
      console.error("Could not check spelling", error);
      return null;
    });
  return { ...outcome, suggestion };
}
