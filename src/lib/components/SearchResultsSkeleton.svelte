<script lang="ts">
  import Skeleton from "./Skeleton.svelte";

  let { count = 8 }: { count?: number } = $props();
</script>

<div role="status">
  <span class="sr-only">Loading…</span>
  <div aria-hidden="true">
    <Skeleton class="my-0.5 h-4 w-28" />
    <ol class="mt-2">
      {#each Array.from({ length: count }, (_, position) => position) as position (position)}
        <li class="border-t border-dotted py-5 first:border-none">
          <Skeleton class="my-1 h-4 w-3/4" />
          <Skeleton class="my-1 h-4 w-1/2" />
          <Skeleton class="my-0.5 h-3 w-full" />
          <Skeleton class="my-0.5 h-3 w-5/6" />
        </li>
      {/each}
    </ol>
  </div>
</div>
