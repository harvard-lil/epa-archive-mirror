<script lang="ts">
  import type { SearchResult } from "#lib/search/search.ts";
  import { viewerUrl } from "#lib/search/search-url.ts";

  let { result }: { result: SearchResult } = $props();
</script>

<li class="relative border-t border-dotted py-5 first:border-none first:pt-4 last:pb-2">
  <div class="mb-1.5 max-sm:text-sm">
    <a
      class="font-bold after:absolute after:inset-0"
      href={viewerUrl(result.url, result.timestamp, result.wacz)}>{result.title || result.url}</a
    > <span class="text-xs">{result.type}</span>
  </div>
  <div class="mb-1.5 font-mono text-sm break-all max-sm:text-xs">{result.url}</div>
  <p class="text-sm italic max-sm:text-xs">
    {#each result.excerpt as part, partIndex (partIndex)}
      {#if part.highlighted}<mark class="bg-noise-yellow text-black">{part.text}</mark
        >{:else}{part.text}
      {/if}
    {/each}
  </p>
</li>
