<script lang="ts">
  import { ArrowLeft, ExternalLink, FileQuestionMark, Search } from "@lucide/svelte";
  import { stopWords } from "#lib/search/query.ts";
  import { searchUrl } from "#lib/search/search-url.ts";

  let { url }: { url: string } = $props();

  // Path parts that say nothing about a page's subject
  const genericSegments = new Set([
    "index",
    "default",
    "home",
    "main",
    "web",
    "html",
    "pdf",
    "www"
  ]);
  const maximumSearchWords = 8;

  /** Words from the end of the address's path, which usually name the page's subject */
  function searchTermsFor(address: string): string {
    let pathname: string;
    try {
      pathname = new URL(address).pathname;
    } catch {
      return "";
    }
    const words: string[] = [];
    const segments = pathname.split("/").filter(Boolean).reverse();
    for (const segment of segments) {
      let decoded = segment;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        // Keep the segment as it is
      }
      const name = decoded.replace(/\.[a-z0-9]{1,5}$/i, "").toLowerCase();
      if (genericSegments.has(name)) continue;
      const segmentWords = name
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word.length > 1 && !stopWords.has(word))
        // Long mixes of letters and digits are database IDs, not words
        .filter((word) => !(word.length > 12 && /\d/.test(word) && /\p{L}/u.test(word)));
      words.unshift(...segmentWords);
      if (words.length >= 3) break;
    }
    return words.slice(-maximumSearchWords).join(" ");
  }

  const searchTerms = $derived(searchTermsFor(url));
</script>

<section
  class="mx-auto max-w-xl rounded-xl border border-neutral-300 bg-white p-6 shadow-lg sm:p-10"
  aria-labelledby="not-found-heading"
>
  <FileQuestionMark size={40} strokeWidth={1.5} class="text-epa-blue mb-4" aria-hidden="true" />
  <h2 id="not-found-heading" class="text-epa-blue mb-3 text-3xl font-bold tracking-tight">
    This page isn’t in the archive
  </h2>
  <p class="mb-2 text-neutral-600">
    The EPA Archive Mirror doesn’t include a copy of this address:
  </p>
  <p
    class="mb-8 rounded-md border border-dotted border-neutral-400 bg-neutral-100 px-3 py-2 font-mono text-sm break-all"
  >
    {url}
  </p>
  <div class="flex flex-wrap gap-3">
    <button
      type="button"
      class="bg-epa-blue hover:bg-epa-blue-dark focus-visible:outline-epa-blue flex cursor-pointer items-center gap-2 rounded-lg px-5 py-2 font-semibold text-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-colors"
      onclick={() => history.back()}
    >
      <ArrowLeft size={18} strokeWidth={2.5} aria-hidden="true" />
      Go back
    </button>
    <a
      class="focus-visible:outline-epa-blue flex min-w-0 items-center gap-2 rounded-lg border border-neutral-400 px-5 py-2 font-semibold hover:border-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-colors"
      href={searchUrl(searchTerms, {})}
    >
      <Search size={18} strokeWidth={2.5} class="shrink-0" aria-hidden="true" />
      {#if searchTerms}
        <span class="min-w-0">Search for “{searchTerms}”</span>
      {:else}
        Search the archive
      {/if}
    </a>
  </div>
  <p class="mt-8 border-t border-dotted border-neutral-400 pt-4 text-sm text-neutral-600">
    You can also
    <a
      class="hover:text-epa-blue inline-flex items-center gap-1 font-semibold underline underline-offset-2"
      href={url}
      target="_blank"
      rel="external noopener"
      >open the live page<ExternalLink size={12} strokeWidth={2.5} aria-hidden="true" /></a
    >, though it may no longer exist.
  </p>
</section>
