<script lang="ts">
  import Skeleton from "./Skeleton.svelte";

  let { count = 8 }: { count?: number } = $props();

  interface Line {
    width: number;
    narrowOnly: boolean;
  }

  const between = (low: number, high: number) => Math.round(low + Math.random() * (high - low));

  // Wrapped lines run nearly full width, with a shorter last line; narrow screens wrap once more
  function wrappedLines(lineCount: number, lastLine: [number, number]): Line[] {
    const fullLines = Array.from({ length: lineCount - 1 }, () => ({
      width: between(88, 100),
      narrowOnly: false
    }));
    return [
      ...fullLines,
      { width: between(88, 100), narrowOnly: true },
      { width: between(...lastLine), narrowOnly: false }
    ];
  }

  // Match typical results: titles wrap to one to three lines, addresses usually to two
  const rows = $derived(
    Array.from({ length: count }, () => ({
      title: wrappedLines(between(1, 3), [25, 80]),
      address: wrappedLines(Math.random() < 0.7 ? 2 : between(1, 3), [20, 90]),
      excerpt: wrappedLines(3, [30, 90])
    }))
  );
</script>

{#snippet textLines(lines: Line[], lineClass: string, barClass: string, typeLabel = false)}
  {#each lines as line, position (position)}
    <div class="{line.narrowOnly ? 'hidden max-sm:flex' : 'flex'} items-center gap-2 {lineClass}">
      <div style:width="{line.width}%">
        <Skeleton class="w-full {barClass}" />
      </div>
      {#if typeLabel && position === lines.length - 1}
        <Skeleton class="h-2.5 w-8 shrink-0" />
      {/if}
    </div>
  {/each}
{/snippet}

<div role="status">
  <span class="sr-only">Loading…</span>
  <div aria-hidden="true">
    <div class="flex h-5 items-center">
      <Skeleton class="h-3 w-28" />
    </div>
    <ol>
      {#each rows as row, position (position)}
        <li class="border-t border-dotted py-5 first:border-none first:pt-4 last:pb-2">
          <div class="mb-1.5">
            {@render textLines(row.title, "h-6 max-sm:h-5", "h-4 max-sm:h-3", true)}
          </div>
          <div class="mb-1.5">
            {@render textLines(row.address, "h-5 max-sm:h-4", "h-3 max-sm:h-2.5")}
          </div>
          {@render textLines(row.excerpt, "h-5 max-sm:h-4", "h-3 max-sm:h-2.5")}
        </li>
      {/each}
    </ol>
  </div>
</div>
