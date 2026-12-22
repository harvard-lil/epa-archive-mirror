<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { SvelteMap, SvelteSet } from "svelte/reactivity";
  import { ARCHIVE_COLLECTION_URL, SEARCH_INDEX_URL } from "$app/env/public";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import type { ResolvedPathname } from "$app/types";
  import { ArrowLeft, Check, Copy, Download, LoaderCircle } from "@lucide/svelte";
  import { findCapture, type ArchivedCapture } from "#lib/search/search-index.ts";
  import { viewerUrl } from "#lib/search/search-url.ts";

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
  let collectionSource = $state<string>();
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
  const missingPageRedirectSeconds = 5;
  let urlCopied = $state(false);
  let urlCopiedTimer: ReturnType<typeof setTimeout> | undefined;
  const copiedConfirmationSeconds = 2;
  // The replay address of the original file, when the page shown is a PDF
  let pdfAddress = $state<string | null>(null);
  let pdfDownloading = $state(false);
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
  let clickedLinkUrl: string | null = null;
  let replayedFrameLoads = $state(0);
  // Set while the header shows a PDF, whose leaving the replay app doesn't report either
  let locationFromPdf = false;
  // Fill in a missing capture time or WACZ from the search index; null when the address isn't indexed
  const foundCaptures = new SvelteMap<string, ArchivedCapture | null>();
  const captureLookupsStarted = new SvelteSet<string>();
  const captureLookupSeconds = 3;

  const replayBase = resolve("/replay/[file]", { file: "sw.js" }).replace(/sw\.js$/, "");
  // Injected scripts load from <replay>/static/proxy/, so this resolves to <replay>/static/
  const replayConfig = JSON.stringify({ injectScripts: ["../suppress-dialogs.js"] });

  const isWebAddress = $derived(isHttpAddress(url));
  const shownUrl = $derived(missingUrl ?? replayLocation?.url ?? url);
  const notCaptured = $derived(missingUrl !== null);
  const shownLocation = $derived(replayLocation ?? { url, ts });
  const captureDate = $derived(formatCaptureDate(knownTimestamp(shownLocation)));
  const initialCapture = $derived(foundCaptures.get(url));
  const replayWacz = $derived(wacz ?? initialCapture?.wacz);
  // Wait for a missing WACZ, so the frame's address doesn't change once it has loaded
  const readyToReplay = $derived(loaded && (wacz !== undefined || initialCapture !== undefined));

  function reportedTimestamp(location: ReplayLocation): string | undefined {
    if (location.ts && /^\d+$/.test(location.ts)) return location.ts;
    if (location.url === url && ts && /^\d+$/.test(ts)) return ts;
    return undefined;
  }

  function knownTimestamp(location: ReplayLocation): string | undefined {
    return reportedTimestamp(location) ?? foundCaptures.get(location.url)?.timestamp;
  }

  function lookUpCapture(address: string) {
    if (captureLookupsStarted.has(address)) return;
    captureLookupsStarted.add(address);
    const timeout = new Promise<null>((resolveTimeout) =>
      setTimeout(() => resolveTimeout(null), captureLookupSeconds * 1000)
    );
    // Keep only the first answer, so a late one can't change the frame's address
    Promise.race([findCapture(SEARCH_INDEX_URL, address).catch(() => null), timeout]).then(
      (capture) => foundCaptures.set(address, capture)
    );
  }

  function isHttpAddress(address: string): boolean {
    try {
      return ["http:", "https:"].includes(new URL(address).protocol);
    } catch {
      return false;
    }
  }

  function reportMissingPage(reportedUrl: string) {
    // Pages in the replay frame can send this, so only web addresses are followed
    if (missingUrl === null && isHttpAddress(reportedUrl)) missingUrl = reportedUrl;
  }

  // Shallow, so the props and the replay stay as they are; the frame's own history entries handle Back
  async function copyShownUrl() {
    try {
      await navigator.clipboard.writeText(shownUrl);
    } catch {
      return;
    }
    urlCopied = true;
    clearTimeout(urlCopiedTimer);
    urlCopiedTimer = setTimeout(() => (urlCopied = false), copiedConfirmationSeconds * 1000);
  }

  // The id_ form of a replay address serves the file exactly as captured, without the replay's rewriting
  function originalFileAddress(replayAddress: string): string {
    return replayAddress.replace(/mp_\//, "id_/");
  }

  // Firefox hides where an unreadable frame went, so the link clicked last is the likeliest address
  function unreadableFrameAddresses(frame: HTMLIFrameElement): string[] {
    const shown = replayLocation ?? { url, ts };
    const collectionPrefix = frame.src.match(/^.*?\/w\/[^/]+\//)?.[0];
    if (!collectionPrefix) return [];
    const capture = shown.ts ?? "";
    const addresses = clickedLinkUrl ? [`${collectionPrefix}${capture}id_/${clickedLinkUrl}`] : [];
    if (frame.src.endsWith(`mp_/${shown.url}`)) addresses.push(originalFileAddress(frame.src));
    else addresses.push(`${collectionPrefix}${capture}id_/${shown.url}`);
    return addresses;
  }

  // The replay's Date header is the capture time, which can differ from the time in the address
  function replayedLocation(fileAddress: string, capturedAt: string | null): ReplayLocation {
    const [, addressTimestamp, archivedUrl] = fileAddress.match(/\/(\d*)id_\/(.*)$/) ?? [];
    const captureTime = capturedAt ? new Date(capturedAt) : null;
    const capturedTimestamp =
      captureTime && !isNaN(captureTime.getTime())
        ? captureTime.toISOString().replace(/\D/g, "").slice(0, 14)
        : undefined;
    return { url: archivedUrl, ts: capturedTimestamp ?? (addressTimestamp || undefined) };
  }

  async function findPdf(): Promise<{ address: string; location: ReplayLocation } | null> {
    const appWindow = replayFrame?.contentWindow;
    const frame = findReplayFrame(replayFrame?.contentDocument);
    if (!appWindow || !frame) return null;
    const replayedDocument = readableDocument(frame);
    let candidates: string[];
    if (replayedDocument) {
      const isPdf =
        replayedDocument.contentType === "application/pdf" &&
        replayedDocument.location.pathname.includes("mp_/");
      if (!isPdf) return null;
      candidates = [originalFileAddress(replayedDocument.location.href)];
    } else {
      candidates = unreadableFrameAddresses(frame);
    }
    for (const address of candidates) {
      const response = await appWindow.fetch(address, { method: "HEAD" });
      if (response.ok && response.headers.get("content-type")?.startsWith("application/pdf")) {
        return { address, location: replayedLocation(address, response.headers.get("date")) };
      }
    }
    return null;
  }

  function readableFrameLocation(): ReplayLocation | null {
    const replayedDocument = readableDocument(findReplayFrame(replayFrame?.contentDocument));
    if (!replayedDocument?.location.pathname.includes("mp_/")) return null;
    const replayAddress = replayedDocument.location.href.split("#")[0];
    return replayedLocation(originalFileAddress(replayAddress), null);
  }

  function pdfFileName(fileAddress: string): string {
    const archivedPath = fileAddress.slice(fileAddress.indexOf("id_/") + "id_/".length);
    const lastSegment = archivedPath.split(/[?#]/)[0].split("/").pop() ?? "";
    let name = lastSegment;
    try {
      name = decodeURIComponent(lastSegment);
    } catch {
      // Keep the encoded name when it isn't valid percent-encoding
    }
    if (!name) return "document.pdf";
    return /\.pdf$/i.test(name) ? name : `${name}.pdf`;
  }

  // Fetched through the replay app's window, since only its requests reach the replay's service worker
  async function downloadPdf() {
    const appWindow = replayFrame?.contentWindow;
    if (!pdfAddress || !appWindow || pdfDownloading) return;
    pdfDownloading = true;
    try {
      const response = await appWindow.fetch(pdfAddress);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const fileAddress = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = fileAddress;
      link.download = pdfFileName(pdfAddress);
      link.click();
      setTimeout(() => URL.revokeObjectURL(fileAddress), 60_000);
    } catch (error) {
      console.error("Could not download the PDF", error);
    } finally {
      pdfDownloading = false;
    }
  }

  function showInAddressBar(replayed: ReplayLocation) {
    const waczName = replayed.url === url ? replayWacz : foundCaptures.get(replayed.url)?.wacz;
    const address = viewerUrl(replayed.url, knownTimestamp(replayed), waczName);
    if (address === location.pathname + location.search) return;
    void goto(address, { shallow: true, replace: true });
  }

  $effect(() => {
    const liveUrl = missingUrl;
    if (liveUrl === null) return;
    // Replacing the viewer's history entry lets Back return to the search instead of redirecting again
    const timer = setTimeout(() => location.replace(liveUrl), missingPageRedirectSeconds * 1000);
    return () => clearTimeout(timer);
  });

  // Back from the live page restores this page from the browser's cache, still showing the notice
  function onPageShow(event: PageTransitionEvent) {
    if (event.persisted && missingUrl !== null) location.replace(searchHref);
  }

  // The address ReplayWeb.page's own embed element gives its replay app, plus the WACZ to look in first
  const frameSource = $derived.by(() => {
    const settings = new URLSearchParams({
      source: collectionSource ?? new URL(ARCHIVE_COLLECTION_URL, location.href).href,
      customColl: "",
      config: replayConfig,
      basePageUrl: new URL(resolve("/"), location.href).href,
      baseUrlSourcePrefix: "https://replayweb.page/",
      embed: "replayonly"
    });
    const waczHash = replayWacz ? waczHashes.get(replayWacz) : undefined;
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

  function watchLinkClicks(replayedDocument: Document) {
    if (documentsWithClickListener.has(replayedDocument)) return;
    documentsWithClickListener.add(replayedDocument);
    const onClick = (event: Event) => {
      // The page lives in another frame, so its elements aren't instances of this window's classes
      const link = (event.target as Element | null)?.closest?.("a");
      if (!link) return;
      clickedLinkUrl = link.href;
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

  // ReplayWeb.page stores a collection by its address and never rereads it, so each version gets its own
  async function loadCollection(): Promise<{ source: string; waczHashes: Map<string, string> }> {
    const source = new URL(ARCHIVE_COLLECTION_URL, location.href);
    try {
      const response = await fetch(source);
      const text = await response.text();
      const collection = JSON.parse(text) as {
        resources?: { name?: string; hash?: string }[];
      };
      // The stored collection keeps the config it was added with, so a config change needs a new address
      source.searchParams.set("v", await fingerprint(text + replayConfig));
      // Hashes identify WACZs in replay addresses; without them ReplayWeb.page searches every WACZ instead
      const waczHashes = new Map(
        (collection.resources ?? []).flatMap((resource) =>
          resource.name && resource.hash ? [[resource.name, resource.hash.split(":").at(-1)!]] : []
        )
      );
      return { source: source.href, waczHashes };
    } catch {
      return { source: source.href, waczHashes: new Map() };
    }
  }

  async function fingerprint(text: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest).slice(0, 8), (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join("");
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
    Promise.all([activateServiceWorker(), loadCollection()]).then(
      ([, collection]) => {
        collectionSource = collection.source;
        waczHashes = collection.waczHashes;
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

  $effect(() => {
    if (isWebAddress && !(wacz && reportedTimestamp({ url, ts }))) {
      untrack(() => lookUpCapture(url));
    }
  });

  // Linked pages, and PDFs especially, often arrive without a capture time
  $effect(() => {
    const shown = shownLocation;
    if (missingUrl !== null || !isHttpAddress(shown.url) || reportedTimestamp(shown)) return;
    untrack(() => lookUpCapture(shown.url));
  });

  // Add what the lookups found, so a copied or shared address is complete
  $effect(() => {
    const shown = shownLocation;
    if (missingUrl !== null || !foundCaptures.has(shown.url)) return;
    untrack(() => showInAddressBar(shown));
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
        // Any other page means the visitor has moved on
        missingUrl = null;
        replayLocation = { url: message.url, ts: message.ts };
        locationFromPdf = false;
        showInAddressBar(replayLocation);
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
        replayed.addEventListener("load", () => {
          lastReplayFrameLoad = Date.now();
          replayedFrameLoads++;
          const loadedDocument = readableDocument(replayed);
          if (loadedDocument) {
            clickedLinkUrl = null;
            watchLinkClicks(loadedDocument);
          }
        });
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
      if (newPageLoaded && replayedDocument) {
        clickedLinkUrl = null;
        watchLinkClicks(replayedDocument);
      }
      if (newPageLoaded || unreadableContentShown || tooLong) pageLoading = false;
    }, 250);
    return () => clearInterval(timer);
  });

  // The replay app reports no navigation to or from a PDF, so the header and address bar are updated here
  $effect(() => {
    if (pageLoading || missingUrl !== null) {
      pdfAddress = null;
      return;
    }
    void replayLocation;
    void replayedFrameLoads;
    let current = true;
    findPdf().then(
      (pdf) => {
        if (!current) return;
        pdfAddress = pdf?.address ?? null;
        const location = pdf?.location ?? (locationFromPdf ? readableFrameLocation() : null);
        locationFromPdf = pdf !== null;
        if (location && location.url !== (replayLocation?.url ?? url)) {
          replayLocation = location;
          showInAddressBar(location);
        }
      },
      () => current && (pdfAddress = null)
    );
    return () => (current = false);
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

<svelte:window onpageshow={onPageShow} />

<div class="fixed inset-0 flex flex-col bg-neutral-100">
  <header
    class="bg-epa-blue selection:text-epa-blue flex shrink-0 items-center gap-6 border-b-2 border-neutral-800 px-4 py-3 text-sm text-neutral-100 selection:bg-neutral-100 max-sm:flex-wrap max-sm:gap-y-2"
  >
    <a
      class="flex shrink-0 items-center gap-1.5 font-bold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-6 focus-visible:outline-neutral-100 motion-safe:transition-colors"
      href={searchHref}
      title="Back to search"
    >
      <ArrowLeft size={16} strokeWidth={2.5} aria-hidden="true" />
      <h1>EPA Archive Mirror</h1>
    </a>
    {#if isWebAddress}
      <p
        class="flex min-w-0 flex-1 items-baseline justify-between gap-6 max-sm:basis-full max-sm:flex-col max-sm:items-stretch max-sm:gap-2"
      >
        <span class="flex min-w-0 items-center gap-2 max-sm:justify-between">
          <span class="truncate font-mono text-xs" title={shownUrl}>{shownUrl}</span>
          <button
            type="button"
            class="shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-100"
            title={urlCopied ? "Copied" : "Copy address"}
            aria-label="Copy address"
            onclick={copyShownUrl}
          >
            {#if urlCopied}
              <Check size={14} strokeWidth={2.5} aria-hidden="true" />
            {:else}
              <Copy size={14} strokeWidth={2.5} aria-hidden="true" />
            {/if}
          </button>
          <span class="sr-only" role="status">{urlCopied ? "Address copied" : ""}</span>
        </span>
        {#if !notCaptured}
          <span class="flex shrink-0 items-center gap-2 max-sm:justify-between">
            <span class="text-xs">
              {#if captureDate}
                <b>Captured:</b> {captureDate}
              {:else if !pageLoading && foundCaptures.has(shownLocation.url)}
                <b>Captured:</b> date not recorded
              {/if}
            </span>
            {#if pdfAddress}
              <button
                type="button"
                class="shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-100"
                title="Download file"
                aria-label="Download file"
                aria-busy={pdfDownloading}
                onclick={downloadPdf}
              >
                {#if pdfDownloading}
                  <LoaderCircle
                    size={14}
                    strokeWidth={2.5}
                    class="motion-safe:animate-spin"
                    aria-hidden="true"
                  />
                {:else}
                  <Download size={14} strokeWidth={2.5} aria-hidden="true" />
                {/if}
              </button>
            {/if}
          </span>
        {/if}
      </p>
    {/if}
  </header>

  {#if !isWebAddress}
    <p class="p-4">Not a web address: {url}</p>
  {:else if loadError}
    <p class="p-4">Could not load the archive viewer: {loadError}</p>
  {:else}
    <div class="relative min-h-0 flex-1">
      {#if readyToReplay}
        <iframe
          bind:this={replayFrame}
          class="absolute inset-0 h-full w-full border-0 bg-neutral-100"
          src={frameSource}
          title="Archived page"
          allow="autoplay *; fullscreen"
          onload={onFrameLoad}
        ></iframe>
      {/if}
      {#if missingUrl !== null}
        <div
          class="absolute inset-0 grid place-items-center bg-neutral-100 p-4 text-center"
          role="status"
        >
          <div class="flex max-w-xl flex-col items-center gap-3">
            <LoaderCircle
              size={32}
              class="text-epa-blue motion-safe:animate-spin"
              aria-hidden="true"
            />
            <p class="font-bold text-balance">
              This resource was not found in the EPA's archive. Redirecting to the live URL:
            </p>
            <p>
              <a class="break-all underline" href={missingUrl} rel="external">{missingUrl}</a>
            </p>
          </div>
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
            <p>Loading the archived page…</p>
            {#if slowLoad}
              <p class="max-w-sm text-sm text-neutral-600">
                Large files such as PDFs may take a while to load.
              </p>
            {/if}
          </div>
        </div>
      {/if}
    </div>
  {/if}
</div>
