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
    class="focus-visible:outline-epa-blue min-w-0 flex-1 rounded-l-lg border-2 border-r-0 border-neutral-800 bg-neutral-100 px-5 py-3 text-xl placeholder:text-neutral-500 focus-visible:outline-2 focus-visible:outline-offset-2 max-sm:text-base"
    name="q"
    aria-label="Search the EPA Archive Mirror"
    placeholder="Search…"
    bind:value={query}
  />
  <button
    type="submit"
    {disabled}
    class="bg-epa-blue focus-visible:outline-epa-blue flex shrink-0 cursor-pointer items-center gap-2 rounded-r-lg border-2 border-neutral-800 px-6 font-bold tracking-tight text-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-wait disabled:bg-neutral-500 motion-safe:transition-colors max-sm:px-4"
  >
    <Search size={20} strokeWidth={2.5} aria-hidden="true" />
    <span class="max-sm:sr-only">Search</span>
  </button>
</form>
