<script lang="ts">
  import { Check } from "@lucide/svelte";
  import type { Facet, Filters } from "#lib/search/search-index.ts";
  import Skeleton from "./Skeleton.svelte";

  interface Props {
    facets: Record<Facet, Map<string, number>> | null;
    filters: Filters;
    ontoggle: (facet: Facet, value: string, selected: boolean) => void;
  }

  let { facets, filters, ontoggle }: Props = $props();

  const facetLabels: Record<Facet, string> = { type: "Document type" };
  const valueLabels: Record<string, string> = { HTML: "Web page", PDF: "PDF" };
</script>

{#if facets}
  <div class="flex flex-wrap items-center gap-x-6 gap-y-3 text-sm">
    {#each Object.entries(facets) as [facet, values] (facet)}
      <fieldset class="flex flex-wrap items-center gap-2">
        <legend class="float-left mr-1 font-bold max-sm:text-xs"
          >{facetLabels[facet as Facet]}</legend
        >
        {#each values as [value, documentCount] (value)}
          <label
            class="group has-checked:border-epa-blue has-checked:bg-epa-blue has-focus-visible:outline-epa-blue flex cursor-pointer items-center gap-1.5 rounded-lg border border-neutral-800 bg-neutral-100 px-3 py-1 select-none has-checked:text-neutral-100 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 motion-safe:transition-colors max-sm:text-xs"
          >
            <input
              type="checkbox"
              class="sr-only"
              checked={filters[facet as Facet]?.includes(value) ?? false}
              onchange={(event) => ontoggle(facet as Facet, value, event.currentTarget.checked)}
            />
            <Check
              size={14}
              strokeWidth={3}
              class="hidden group-has-checked:block"
              aria-hidden="true"
            />
            {valueLabels[value] ?? value}
            <span class="text-xs tabular-nums max-sm:sr-only">{documentCount.toLocaleString()}</span
            >
          </label>
        {/each}
      </fieldset>
    {/each}
  </div>
{:else}
  <div class="flex flex-wrap items-center gap-x-6 gap-y-3" aria-hidden="true">
    <div class="flex items-center gap-2">
      <Skeleton class="mr-1 h-4 w-10" />
      <Skeleton class="h-8 w-36 rounded-full" />
      <Skeleton class="h-8 w-28 rounded-full" />
    </div>
  </div>
{/if}
