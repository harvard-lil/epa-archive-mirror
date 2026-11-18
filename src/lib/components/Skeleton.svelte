<script lang="ts">
  let { class: className = "h-4 w-full" }: { class?: string } = $props();

  // A caller's own rounding, such as a pill shape, replaces the default
  const rounding = $derived(/\brounded-/.test(className) ? "" : "rounded");
</script>

<div
  class="bg-neutral-300 motion-safe:animate-pulse {rounding} {className}"
  aria-hidden="true"
></div>
