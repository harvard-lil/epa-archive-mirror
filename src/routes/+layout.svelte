<script lang="ts">
  import "./layout.css";
  import { onMount } from "svelte";
  import favicon from "#lib/assets/favicon.svg";

  import { browser } from "$app/env";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import type { LayoutProps } from "./$types";

  let { children }: LayoutProps = $props();

  // The archive viewer fills the window, so it goes without the site header and footer
  const viewingCapture = $derived(browser && page.url.searchParams.has("url"));

  // Reveal the page now that it shows what the address asks for, as app.html hid it until then
  onMount(() => delete document.documentElement.dataset.openingViewer);
</script>

<svelte:head>
  <title>EPA Archive Mirror</title>
  <link rel="icon" href={favicon} />
</svelte:head>

<!-- The page renders in one place, so it isn't recreated when switching between search and viewer -->
<main
  class={viewingCapture ? undefined : "mx-auto my-10 w-full max-w-xl grow px-5 max-sm:my-5 xl:px-0"}
>
  {#if !viewingCapture}
    <h1 class="text-epa-blue mb-6 text-5xl font-bold tracking-tighter max-sm:mb-2 max-sm:text-3xl">
      <a href={resolve("/")}>EPA Archive Mirror</a>
    </h1>
    <p
      class="text-epa-blue mb-8 text-xl font-normal tracking-tight hyphens-auto max-sm:mb-5 max-sm:text-sm"
    >
      This is a mirror of the U.S. Environmental Protection Agency’s Web Archive, captured in
      October–December 2026 by the <a
        class="underline"
        href="https://lil.law.harvard.edu/our-work/public-data-project/">Public Data Project</a
      >
      at Harvard Law School Library.
      <a class="underline" href="https://source.coop/harvard-lil/epa-archive/">
        Access the data
      </a>.
    </p>
  {/if}
  {@render children()}
</main>

{#if !viewingCapture}
  <footer class="bg-epa-blue selection:text-epa-blue selection:bg-neutral-100">
    <div class="mx-auto my-0 max-w-xl px-5 py-10 text-sm max-sm:py-5 xl:px-0">
      <p class="text-neutral-100">Developed and maintained by the</p>
      <div class="my-1.5">
        <a
          href="https://lil.law.harvard.edu/our-work/public-data-project/"
          title="Public Data Project"
          draggable="false"
        >
          <enhanced:img
            src="#lib/assets/public-data-project-logo.png"
            alt="Public Data Project, Harvard Law School Library"
            class="block invert select-none"
            draggable="false"
          />
        </a>
      </div>
      <p class="text-xs text-neutral-100">
        Web archive playback uses
        <a class="underline" href="https://replayweb.page">ReplayWeb.page</a>
        {__REPLAYWEBPAGE_VERSION__} (<a
          class="underline"
          href="https://github.com/webrecorder/replayweb.page/tree/v{__REPLAYWEBPAGE_VERSION__}"
          >source</a
        >) by Webrecorder, unmodified, under the
        <a class="underline" href="https://www.gnu.org/licenses/agpl-3.0.html">AGPL 3.0</a>.
      </p>
    </div>
  </footer>
{/if}
