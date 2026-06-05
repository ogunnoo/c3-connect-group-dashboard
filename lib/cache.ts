// Disk-backed cache with stale-while-revalidate.
//
// - Reads return the cached value immediately if present.
// - If the entry is older than `ttlMs`, a background refresh is kicked off
//   (deduped per key) but the stale value is still returned to the caller.
// - On a true cold miss the loader is awaited.
//
// Survives server restarts because entries are persisted to .cache/*.json.

import { promises as fs } from "fs";
import path from "path";
import crypto from "crypto";
import { getStore, type Store } from "@netlify/blobs";

// Where the cache lives:
// - On serverless (Netlify), each function instance has its own ephemeral
//   filesystem that is NOT shared between instances, so a disk cache is cold on
//   every fresh instance — which means real requests keep blocking on the
//   (~80s) full Planning Center fetch and hit the function timeout. Instead we
//   use Netlify Blobs: a site-wide, persistent key/value store shared across
//   all function instances and the scheduled warmer, so once warm it stays warm.
// - Locally we keep an in-project .cache/ directory so it survives restarts and
//   is easy to inspect.
const onServerless = !!(
  process.env.NETLIFY ||
  process.env.AWS_LAMBDA_FUNCTION_NAME ||
  process.env.LAMBDA_TASK_ROOT
);
const DISK_CACHE_DIR = path.join(process.cwd(), ".cache");
const BLOB_STORE_NAME = "cgd-cache";

interface Entry<T> {
  value: T;
  storedAt: number;
}

const inflight = new Map<string, Promise<any>>();

function keyId(key: string): string {
  return crypto.createHash("sha1").update(key).digest("hex");
}

let _store: Store | null = null;
function blobStore(): Store {
  // Strong consistency so the API route reliably reads what the warmer just
  // wrote, instead of a globally-cached older value.
  if (!_store) _store = getStore({ name: BLOB_STORE_NAME, consistency: "strong" });
  return _store;
}

async function readEntry<T>(key: string): Promise<Entry<T> | null> {
  const id = keyId(key);
  try {
    if (onServerless) {
      return ((await blobStore().get(id, { type: "json" })) as Entry<T> | null) ?? null;
    }
    const raw = await fs.readFile(path.join(DISK_CACHE_DIR, `${id}.json`), "utf8");
    return JSON.parse(raw) as Entry<T>;
  } catch {
    return null;
  }
}

async function writeEntry<T>(key: string, value: T): Promise<void> {
  const id = keyId(key);
  const entry: Entry<T> = { value, storedAt: Date.now() };
  if (onServerless) {
    await blobStore().setJSON(id, entry);
    return;
  }
  await fs.mkdir(DISK_CACHE_DIR, { recursive: true });
  await fs.writeFile(path.join(DISK_CACHE_DIR, `${id}.json`), JSON.stringify(entry), "utf8");
}

function refresh<T>(key: string, loader: () => Promise<T>): Promise<T> {
  if (inflight.has(key)) return inflight.get(key)!;
  const p = (async () => {
    try {
      const value = await loader();
      await writeEntry(key, value);
      return value;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}

export async function cached<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>
): Promise<{ value: T; storedAt: number; stale: boolean }> {
  const entry = await readEntry<T>(key);
  if (entry) {
    const age = Date.now() - entry.storedAt;
    const stale = age > ttlMs;
    if (stale) void refresh(key, loader).catch(() => {});
    return { value: entry.value, storedAt: entry.storedAt, stale };
  }
  const value = await refresh(key, loader);
  return { value, storedAt: Date.now(), stale: false };
}

// Force-rebuild a cache entry, awaiting the loader and the write.
//
// `cached()` uses stale-while-revalidate: it returns the stale value
// immediately and refreshes in the background. That's wrong for the scheduled
// warmer, which runs in a function that exits as soon as it returns — the
// background refresh would be killed before it persists. `prewarm` blocks until
// the fresh value is written, so the warmer actually populates the cache.
export async function prewarm<T>(key: string, loader: () => Promise<T>): Promise<void> {
  await refresh(key, loader);
}

export const TTL = {
  short: 15 * 60 * 1000, // 15 min — signups, attendance, totals
  long: 6 * 60 * 60 * 1000, // 6 h — group→campus map
  serving: 60 * 60 * 1000, // 1 h — expensive Services cross-ref
};
