<script lang="ts">
  import { browser } from "$app/env";
  import { SEARCH_INDEX_URL } from "$app/env/public";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import {
    facetNames,
    openSearchIndex,
    type Facet,
    type Filters,
    hasFacetFilters,
    type SearchIndex
  } from "#lib/search/search-index.ts";
  import { searchArchive, type SearchOutcome, type SearchResult } from "#lib/search/search.ts";
  import { searchUrl } from "#lib/search/search-url.ts";
  import { shuffledFeaturedResults } from "#lib/search/featured.ts";
  import { RecentSearches } from "#lib/search/recent-searches.ts";
  import SearchBar from "#lib/components/SearchBar.svelte";
  import SearchResultItem from "#lib/components/SearchResult.svelte";
  import SearchResults from "#lib/components/SearchResults.svelte";
  import SearchResultsSkeleton from "#lib/components/SearchResultsSkeleton.svelte";
  import SearchFilters from "#lib/components/SearchFilters.svelte";
  import ArchiveViewer from "#lib/components/ArchiveViewer.svelte";

  let index = $state.raw<SearchIndex | null>(null);
  let indexError = $state<string | null>(null);
  let outcome = $state.raw<SearchOutcome | null>(null);
  let results = $state.raw<SearchResult[]>([]);
  let searching = $state(false);
  let searchError = $state<string | null>(null);
  let latestSearchId = 0;
  // Shuffled in the browser only, so prerendered HTML never disagrees with the order shown
  const featuredResults = browser ? shuffledFeaturedResults() : [];

  // Returning to a search shows it at once, including results loaded with "More results"
  const recentSearches = new RecentSearches(20);
  let currentSearchKey: string | null = null;
  let indexRequested = false;

  // Prerendering has no query string, so the URL is only read in the browser
  const viewedUrl = $derived(browser ? page.url.searchParams.get("url") : null);
  // The page stays mounted while viewing, so the viewer can link back to the last search
  let lastSearchParams = $state("");
  const lastSearchHref = $derived(
    lastSearchParams ? resolve(`/?${lastSearchParams}`) : resolve("/")
  );
  $effect(() => {
    if (browser && viewedUrl === null) lastSearchParams = page.url.searchParams.toString();
  });
  const viewedTimestamp = $derived(
    browser ? (page.url.searchParams.get("ts") ?? undefined) : undefined
  );
  const viewedWacz = $derived(
    browser ? (page.url.searchParams.get("wacz") ?? undefined) : undefined
  );
  const urlQuery = $derived(browser ? (page.url.searchParams.get("q") ?? "") : "");
  // Follows the address, and typing overrides it until the address changes
  let queryInput = $derived(urlQuery);
  const urlExact = $derived(browser && page.url.searchParams.has("exact"));
  const urlFilters = $derived.by(() => {
    const filters: Filters = {};
    if (!browser) return filters;
    if (page.url.searchParams.has("errors")) filters.includeErrorPages = true;
    for (const facet of facetNames) {
      const values = page.url.searchParams.getAll(facet);
      if (values.length) filters[facet] = values;
    }
    return filters;
  });

  function toggleFilter(facet: Facet, value: string, selected: boolean) {
    const values = (urlFilters[facet] ?? []).filter((existing) => existing !== value);
    if (selected) values.push(value);
    // What's typed but not yet submitted is searched too, instead of being replaced by the last search
    const query = queryInput.trim();
    const exact = urlExact && query === urlQuery;
    goto(searchUrl(query, { ...urlFilters, [facet]: values }, exact), { reset: false });
  }

  async function runSearch(
    searchIndex: SearchIndex,
    query: string,
    filters: Filters,
    exact: boolean
  ) {
    const searchId = ++latestSearchId;
    searchError = null;
    if (!query && !hasFacetFilters(filters)) {
      outcome = null;
      results = [];
      return;
    }
    const key = JSON.stringify([query, filters, exact]);
    const remembered = recentSearches.get(key);
    if (remembered) {
      searching = false;
      currentSearchKey = key;
      outcome = remembered.outcome;
      results = remembered.results;
      return;
    }
    searching = true;
    try {
      const next = await searchArchive(searchIndex, query, { filters, exact });
      if (searchId !== latestSearchId) return;
      currentSearchKey = key;
      outcome = next;
      results = next.results;
      recentSearches.remember(key, { outcome: next, results: next.results });
    } catch (error) {
      if (searchId === latestSearchId) searchError = String(error);
    } finally {
      if (searchId === latestSearchId) searching = false;
    }
  }

  async function loadMore() {
    const current = outcome;
    if (!current) return;
    const more = await current.fetchResults(results.length);
    if (outcome !== current) return;
    results = [...results, ...more];
    if (currentSearchKey) recentSearches.remember(currentSearchKey, { outcome: current, results });
  }

  // Viewing an archived page doesn't need the search index, so it's only opened for searching
  $effect(() => {
    if (!browser || viewedUrl !== null || indexRequested) return;
    indexRequested = true;
    openSearchIndex(SEARCH_INDEX_URL).then(
      (opened) => (index = opened),
      (error) => (indexError = String(error))
    );
  });

  $effect(() => {
    if (index && viewedUrl === null) runSearch(index, urlQuery, urlFilters, urlExact);
  });
</script>

{#if viewedUrl !== null}
  <ArchiveViewer
    url={viewedUrl}
    ts={viewedTimestamp}
    wacz={viewedWacz}
    searchHref={lastSearchHref}
  />
{:else}
  <SearchBar
    bind:query={queryInput}
    disabled={!index}
    onsearch={(query) => goto(searchUrl(query, urlFilters))}
  />

  {#if indexError}
    <p class="mt-4 rounded-lg border border-red-800 bg-red-100 px-4 py-3 text-sm text-red-800">
      Could not load the search index: {indexError}
    </p>
  {:else}
    <div class="mt-4">
      <SearchFilters facets={index?.facets ?? null} filters={urlFilters} ontoggle={toggleFilter} />
    </div>
  {/if}

  {#if searchError}
    <p class="mt-6 rounded-lg border border-red-800 bg-red-100 px-4 py-3 text-sm text-red-800">
      Search failed: {searchError}
    </p>
  {/if}

  <div class="mt-4">
    {#if searching || (!index && !indexError && (urlQuery || hasFacetFilters(urlFilters)))}
      <SearchResultsSkeleton />
    {:else if outcome}
      <SearchResults {outcome} {results} filters={urlFilters} onloadmore={loadMore} />
    {:else if !urlQuery && !hasFacetFilters(urlFilters) && featuredResults.length}
      <p class="text-sm">Highlights from the archive:</p>
      <ol>
        {#each featuredResults as result (result.id)}
          <SearchResultItem {result} />
        {/each}
      </ol>
    {/if}
  </div>
{/if}
