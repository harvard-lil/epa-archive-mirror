<script lang="ts">
  import { Search } from "@lucide/svelte";

  interface Props {
    query: string;
    disabled?: boolean;
    onsearch: (query: string) => void;
  }

  let { query = $bindable(), disabled = false, onsearch }: Props = $props();
</script>

<form
  role="search"
  class="flex"
  onsubmit={(event) => {
    event.preventDefault();
    onsearch(query.trim());
  }}
>
  <input
    type="search"
    class="focus-visible:outline-epa-blue min-w-0 flex-1 rounded-l-lg border border-r-0 border-neutral-800 bg-white px-5 py-3 text-xl placeholder:text-neutral-400 focus-visible:outline-2 focus-visible:-outline-offset-1"
    name="q"
    aria-label="Search the EPA Archive Mirror"
    placeholder="Search web pages and PDFs…"
    bind:value={query}
  />
  <button
    type="submit"
    {disabled}
    class="bg-epa-blue hover:bg-epa-blue-dark focus-visible:outline-epa-blue flex shrink-0 cursor-pointer items-center gap-2 rounded-r-lg border border-neutral-800 px-6 font-semibold tracking-tight text-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-wait disabled:bg-neutral-400 motion-safe:transition-colors"
  >
    <Search size={20} strokeWidth={2.5} aria-hidden="true" />
    <span class="max-sm:sr-only">Search</span>
  </button>
</form>
