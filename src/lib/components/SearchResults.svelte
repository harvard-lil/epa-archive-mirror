<script lang="ts">
  import SearchResult from "./SearchResult.svelte";
  import type { Filters } from "#lib/search/search-index.ts";
  import type { SearchOutcome, SearchResult as Result } from "#lib/search/search.ts";
  import { searchUrl } from "#lib/search/search-url.ts";

  interface Props {
    outcome: SearchOutcome;
    results: Result[];
    filters: Filters;
    onloadmore: () => Promise<void>;
  }

  let { outcome, results, filters, onloadmore }: Props = $props();

  let loadingMore = $state(false);

  async function loadMore() {
    loadingMore = true;
    try {
      await onloadmore();
    } finally {
      loadingMore = false;
    }
  }
</script>

<div class="space-y-4 text-sm">
  {#if outcome.correctedFrom}
    <p>
      Showing results for <a class="underline" href={searchUrl(outcome.query, filters, true)}
        >{outcome.query}</a
      >. Search instead for
      <a class="underline" href={searchUrl(outcome.correctedFrom, filters, true)}
        >{outcome.correctedFrom}</a
      >?
    </p>
  {/if}
  {#await outcome.suggestion then suggestion}
    {#if suggestion}
      <p>
        Did you mean <a class="underline" href={searchUrl(suggestion.query, filters)}
          >{suggestion.query}</a
        >? ({suggestion.total.toLocaleString()}
        results)
      </p>
    {/if}
  {/await}

  <p>
    {outcome.total.toLocaleString()}
    {outcome.total === 1 ? "result" : "results"}
  </p>
</div>
<ol>
  {#each results as result (result.id)}
    <SearchResult {result} />
  {/each}
</ol>
{#if results.length < outcome.total}
  <button
    type="button"
    class="focus-visible:outline-epa-blue mt-4 w-full cursor-pointer rounded-lg border border-neutral-800 px-8 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-wait disabled:text-neutral-500 motion-safe:transition-colors max-sm:text-sm"
    disabled={loadingMore}
    onclick={loadMore}>{loadingMore ? "Loading…" : "More results"}</button
  >
{/if}
