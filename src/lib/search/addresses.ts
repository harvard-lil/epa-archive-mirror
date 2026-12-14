// Shared by scripts/build-search-index.ts, so keep this free of SvelteKit imports

/** Lookup files are named by this many leading hex digits of each key's SHA-256 hash */
const bucketDigits = 3;

const schemePattern = /^[a-z][a-z0-9+.-]*:\/\//i;
const bareAddressPattern = /^([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?([/?#]|$)/i;

export function looksLikeAddress(query: string): boolean {
  const trimmed = query.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  return /^https?:\/\//i.test(trimmed) || bareAddressPattern.test(trimmed);
}

/** Ignore what commonly differs between copies of an address: scheme, fragment, host case, trailing slash */
export function addressKey(address: string): string | null {
  const trimmed = address.trim();
  let url: URL;
  try {
    url = new URL(schemePattern.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return `${url.host}${url.pathname.replace(/\/+$/, "")}${url.search}`;
}

export async function addressBucket(key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest).slice(0, 2), (byte) =>
    byte.toString(16).padStart(2, "0")
  )
    .join("")
    .slice(0, bucketDigits);
}
