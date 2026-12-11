<script lang="ts">
  import type { SearchResult } from "#lib/search/search.ts";
  import { viewerUrl } from "#lib/search/search-url.ts";

  let { result }: { result: SearchResult } = $props();

  // const captureDate = $derived(
  //   `${result.timestamp.slice(0, 4)}-${result.timestamp.slice(4, 6)}-${result.timestamp.slice(6, 8)}`
  // );
</script>

<li class="border-t border-dotted py-5 first:border-none first:pt-4">
  <div class="mb-1.5">
    <a class="font-bold" href={viewerUrl(result.url, result.timestamp, result.wacz)}
      >{result.title || result.url}</a
    > <span class="text-xs">{result.type}</span>
  </div>
  <div class="mb-1.5 font-mono text-sm break-all">{result.url}</div>
  <p class="text-sm italic">
    {#each result.excerpt as part, partIndex (partIndex)}
      {#if part.highlighted}<mark class="bg-noise-yellow text-black">{part.text}</mark
        >{:else}{part.text}
      {/if}
    {/each}
  </p>
</li>
