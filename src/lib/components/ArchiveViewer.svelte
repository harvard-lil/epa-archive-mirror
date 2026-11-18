<script lang="ts">
  import { onMount } from "svelte";
  import { ARCHIVE_COLLECTION_URL } from "$app/env/public";
  import { resolve } from "$app/paths";
  import type { ResolvedPathname } from "$app/types";
  import { ArrowLeft, ExternalLink, LoaderCircle } from "@lucide/svelte";
  import ArchiveNotFound from "./ArchiveNotFound.svelte";

  interface Props {
    url: string;
    /** 14-digit capture time; the latest capture is shown when omitted */
    ts?: string;
    /** File name of the WACZ holding the page, so ReplayWeb.page looks there first */
    wacz?: string;
    /** Where the bar's site link goes, such as the search the visitor came from */
    searchHref?: ResolvedPathname;
  }

  interface ReplayLocation {
    url: string;
    ts?: string;
  }

  let { url, ts, wacz, searchHref = resolve("/") }: Props = $props();
  let loaded = $state(false);
  let loadError = $state<string | null>(null);
  let replayFrame = $state<HTMLIFrameElement>();
  let waczHashes = $state.raw(new Map<string, string>());
  // Updated as the visitor follows links inside the archived page
  let replayLocation = $state<ReplayLocation | null>(null);
  // Reported by the viewer's navigation messages or ReplayWeb.page's not-found page
  let missingUrl = $state<string | null>(null);
  // Covers the replay until the archived page has loaded, hiding blank and half-drawn frames
  let pageLoading = $state(true);
  let slowLoad = $state(false);
  const slowLoadSeconds = 8;
  // Fails open if ReplayWeb.page's frames ever change shape and the archived page can't be found
  const maximumLoadingSeconds = 90;
  let documentAtLoadStart: Document | null = null;
  let loadStartedUnreadable = false;
  let loadStartedAt = 0;
  let lastReplayFrameLoad = 0;
  const framesWithLoadListener = new WeakSet<HTMLIFrameElement>();
  // Files browsers save rather than show; following a link to one leaves the page where it is
  const downloadExtensions =
    /\.(csv|tsv|xlsx?|xlsm|docx?|pptx?|zip|gz|tgz|tar|7z|rar|kmz|kml|shp|dbf|mdb|accdb|exe|msi|wpd|rtf|dat)$/i;
  const downloadClickWindowMs = 2000;
  let downloadClickedAt = 0;
  const documentsWithClickListener = new WeakSet<Document>();

  const replayBase = resolve("/replay/[file]", { file: "sw.js" }).replace(/sw\.js$/, "");

  const isWebAddress = $derived.by(() => {
    try {
      return ["http:", "https:"].includes(new URL(url).protocol);
    } catch {
      return false;
    }
  });
  const shownUrl = $derived(missingUrl ?? replayLocation?.url ?? url);
  const notCaptured = $derived(missingUrl !== null);
  const captureDate = $derived(formatCaptureDate(replayLocation?.ts ?? ts));

  function reportMissingPage(reportedUrl: string) {
    // The panel covers the page, so a second report can only be about the same missing page
    if (missingUrl === null) missingUrl = reportedUrl;
  }

  // The address ReplayWeb.page's own embed element gives its replay app, plus the WACZ to look in first
  const frameSource = $derived.by(() => {
    const settings = new URLSearchParams({
      source: new URL(ARCHIVE_COLLECTION_URL, location.href).href,
      customColl: "",
      config: "",
      basePageUrl: new URL(resolve("/"), location.href).href,
      baseUrlSourcePrefix: "https://replayweb.page/",
      embed: "replayonly"
    });
    const waczHash = wacz ? waczHashes.get(wacz) : undefined;
    const page = new URLSearchParams({
      url,
      ...(ts && /^\d+$/.test(ts) ? { ts } : {}),
      query: "",
      ...(waczHash ? { waczhash: waczHash } : {})
    });
    return `${replayBase}?${settings}#${page}`;
  });

  function formatCaptureDate(timestamp: string | undefined): string | null {
    const parts = timestamp?.match(/^(\d{4})(\d{2})(\d{2})\d*$/);
    if (!parts) return null;
    const [, year, month, day] = parts.map(Number);
    return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("en-US", {
      dateStyle: "long",
      timeZone: "UTC"
    });
  }

  // The frame showing the archived page sits in the replay app's shadow roots; ReplayWeb.page names it
  function findReplayFrame(
    root: ParentNode | null | undefined,
    depth = 0
  ): HTMLIFrameElement | null {
    if (!root || depth > 8) return null;
    const named = root.querySelector<HTMLIFrameElement>('iframe[name="___wb_replay_top_frame"]');
    if (named) return named;
    for (const host of root.querySelectorAll("*")) {
      const found = host.shadowRoot ? findReplayFrame(host.shadowRoot, depth + 1) : null;
      if (found) return found;
    }
    return null;
  }

  // Null when the browser shows the content itself, as Firefox does with PDFs
  function readableDocument(frame: HTMLIFrameElement | null): Document | null {
    try {
      return frame?.contentDocument ?? null;
    } catch {
      return null;
    }
  }

  function watchForDownloadClicks(replayedDocument: Document) {
    if (documentsWithClickListener.has(replayedDocument)) return;
    documentsWithClickListener.add(replayedDocument);
    const onClick = (event: Event) => {
      // The page lives in another frame, so its elements aren't instances of this window's classes
      const link = (event.target as Element | null)?.closest?.("a");
      if (!link) return;
      try {
        const path = new URL(link.href).pathname;
        if (link.hasAttribute("download") || downloadExtensions.test(path)) {
          downloadClickedAt = Date.now();
        }
      } catch {
        return;
      }
    };
    replayedDocument.addEventListener("click", onClick, true);
  }

  function startLoading() {
    pageLoading = true;
    loadStartedAt = Date.now();
    const replayed = findReplayFrame(replayFrame?.contentDocument);
    documentAtLoadStart = readableDocument(replayed);
    loadStartedUnreadable = Boolean(replayed) && !documentAtLoadStart;
  }

  // Hashes identify WACZs in replay addresses; without them ReplayWeb.page searches every WACZ instead
  async function loadWaczHashes(): Promise<Map<string, string>> {
    try {
      const response = await fetch(ARCHIVE_COLLECTION_URL);
      const collection = (await response.json()) as {
        resources?: { name?: string; hash?: string }[];
      };
      return new Map(
        (collection.resources ?? []).flatMap((resource) =>
          resource.name && resource.hash ? [[resource.name, resource.hash.split(":").at(-1)!]] : []
        )
      );
    } catch {
      return new Map();
    }
  }

  // The frame must wait until the worker is active, or Firefox sends its first request to the server
  async function activateServiceWorker(): Promise<void> {
    if (!navigator.serviceWorker) return;
    // Matches the address the replay app registers, so both share one registration
    const registration = await navigator.serviceWorker.register(`${replayBase}sw.js?serveIndex=1`, {
      scope: replayBase
    });
    const worker = registration.installing ?? registration.waiting ?? registration.active;
    if (!worker || worker.state === "activated") return;
    await new Promise<void>((resolveActivation) => {
      worker.addEventListener("statechange", () => {
        // A worker that failed to install is "redundant"; ReplayWeb.page reports the failure itself
        if (worker.state === "activated" || worker.state === "redundant") resolveActivation();
      });
    });
  }

  onMount(() => {
    Promise.all([activateServiceWorker(), loadWaczHashes()]).then(
      ([, hashes]) => {
        waczHashes = hashes;
        loaded = true;
      },
      (error) => (loadError = String(error))
    );
  });

  $effect(() => {
    void url;
    replayLocation = null;
    missingUrl = null;
    startLoading();
  });

  // The replay app reports navigation and loading to the page that frames it
  $effect(() => {
    const frame = replayFrame;
    if (!frame) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow) return;
      const message = event.data as {
        type?: string;
        url?: string;
        ts?: string;
        loading?: boolean;
        replayNotFoundError?: boolean;
      };
      if (message.type === "urlchange" && message.url) {
        if (message.replayNotFoundError) return reportMissingPage(message.url);
        if (message.url === missingUrl) return;
        // Any other page, such as the one "Go back" returns to, means the visitor has moved on
        missingUrl = null;
        replayLocation = { url: message.url, ts: message.ts };
      } else if (message.type === "page-loading" && message.loading) {
        // Its "finished" signal fires on a timer during slow loads, so the frames are checked instead
        if (Date.now() - downloadClickedAt > downloadClickWindowMs) startLoading();
      } else if (message.type === "page-loading" && pageLoading) {
        // Finished with the same page still showing: the link was a download, so nothing will load
        const current = readableDocument(findReplayFrame(frame.contentDocument));
        const samePageStillShown =
          current === documentAtLoadStart &&
          current?.location.pathname.includes("mp_/") &&
          current.readyState === "complete";
        if (samePageStillShown) pageLoading = false;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  });

  $effect(() => {
    const frame = replayFrame;
    if (!frame || !pageLoading) return;
    const timer = setInterval(() => {
      const replayed = findReplayFrame(frame.contentDocument);
      if (replayed && !framesWithLoadListener.has(replayed)) {
        replayed.addEventListener("load", () => (lastReplayFrameLoad = Date.now()));
        framesWithLoadListener.add(replayed);
      }
      const replayedDocument = readableDocument(replayed);
      // Google's anti-flicker snippet hides EPA pages until a script loads that the archive never has
      replayedDocument?.documentElement?.classList.remove("async-hide");
      // Unreadable content (a PDF in Firefox) has its own progress display, so it counts as shown
      const unreadableContentShown =
        Boolean(replayed) &&
        !replayedDocument &&
        (!loadStartedUnreadable || lastReplayFrameLoad > loadStartedAt);
      const newPageLoaded =
        replayedDocument?.location.pathname.includes("mp_/") &&
        replayedDocument !== documentAtLoadStart &&
        replayedDocument.readyState === "complete";
      const tooLong = Date.now() - loadStartedAt > maximumLoadingSeconds * 1000;
      if (newPageLoaded && replayedDocument) watchForDownloadClicks(replayedDocument);
      if (newPageLoaded || unreadableContentShown || tooLong) pageLoading = false;
    }, 250);
    return () => clearInterval(timer);
  });

  $effect(() => {
    slowLoad = false;
    if (!pageLoading) return;
    const timer = setTimeout(() => (slowLoad = true), slowLoadSeconds * 1000);
    return () => clearTimeout(timer);
  });

  // The not-found page posts to the replay app's window, which is this component's frame
  function onMissingPageMessage(event: MessageEvent) {
    if (event.data?.wb_type === "archive-not-found" && typeof event.data.url === "string") {
      reportMissingPage(event.data.url);
    }
  }

  const uncontrolledReloadDelaysMs = [100, 500, 1500, 3000, 6000];
  let uncontrolledReloads = 0;

  function onFrameLoad() {
    const frameWindow = replayFrame?.contentWindow;
    if (!frameWindow) return;
    // A frame's window is replaced on each load, so the listener is added again every time
    frameWindow.addEventListener("message", onMissingPageMessage);
    // After a hard refresh the server's placeholder loads instead; a reload started here uses the worker
    if (navigator.serviceWorker && !frameWindow.navigator.serviceWorker?.controller) {
      const delay = uncontrolledReloadDelaysMs[uncontrolledReloads++];
      if (delay !== undefined) setTimeout(() => frameWindow.location.reload(), delay);
    } else {
      uncontrolledReloads = 0;
    }
  }
</script>

<div class="fixed inset-0 flex flex-col bg-neutral-100">
  <header
    class="bg-epa-blue-dark flex shrink-0 items-center gap-2 px-2 py-1.5 text-sm text-neutral-100 selection:bg-neutral-100 selection:text-neutral-800 sm:gap-3 sm:px-3"
  >
    <a
      class="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 font-bold tracking-tight hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-neutral-100 motion-safe:transition-colors"
      href={searchHref}
      title="Back to search"
    >
      <ArrowLeft size={16} strokeWidth={2.5} aria-hidden="true" />
      <span class="max-sm:sr-only">EPA Archive Mirror</span>
    </a>
    {#if isWebAddress}
      <span class="h-5 w-px shrink-0 bg-white/30" aria-hidden="true"></span>
      <p class="flex min-w-0 flex-1 items-center gap-2">
        {#if notCaptured}
          <span
            class="bg-noise-yellow shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold text-neutral-900"
            ><span class="max-sm:hidden">Not in the archive</span><span class="sm:hidden"
              >Not archived</span
            ></span
          >
        {:else}
          <span class="shrink-0 rounded-full bg-white/15 px-2 py-0.5 text-xs font-semibold"
            >Archived<span class="sr-only">&nbsp;page</span></span
          >
        {/if}
        <span class="truncate" title={shownUrl}>{shownUrl}</span>
        {#if captureDate && !notCaptured}
          <span class="shrink-0 text-neutral-300 max-md:hidden">Captured {captureDate}</span>
        {/if}
      </p>
      <a
        class="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-neutral-100 motion-safe:transition-colors"
        href={shownUrl}
        target="_blank"
        rel="external noopener"
        title="Open the live page in a new tab"
      >
        <span class="max-sm:sr-only">Live page</span>
        <ExternalLink size={14} strokeWidth={2.5} aria-hidden="true" />
      </a>
    {/if}
  </header>

  {#if !isWebAddress}
    <p class="p-4">Not a web address: {url}</p>
  {:else if loadError}
    <p class="p-4">Could not load the archive viewer: {loadError}</p>
  {:else}
    <!-- The replay stays loaded under the panel, so going back returns to the previous capture -->
    <div class="relative min-h-0 flex-1">
      {#if loaded}
        <iframe
          bind:this={replayFrame}
          class="absolute inset-0 h-full w-full border-0 bg-white"
          src={frameSource}
          title="Archived page"
          allow="autoplay *; fullscreen"
          onload={onFrameLoad}
        ></iframe>
      {/if}
      {#if missingUrl !== null}
        <div class="absolute inset-0 overflow-auto bg-neutral-100 px-5 py-10 sm:py-16">
          <ArchiveNotFound url={missingUrl} />
        </div>
      {:else if pageLoading}
        <div
          class="absolute inset-0 grid place-items-center bg-neutral-100 p-4 text-center"
          role="status"
        >
          <div class="flex flex-col items-center gap-3">
            <LoaderCircle
              size={32}
              class="text-epa-blue motion-safe:animate-spin"
              aria-hidden="true"
            />
            <p class="font-semibold">Loading the archived page…</p>
            {#if slowLoad}
              <p class="max-w-sm text-sm text-neutral-600">
                Large pages and PDFs can take a little longer.
              </p>
            {/if}
          </div>
        </div>
      {/if}
    </div>
  {/if}
</div>
