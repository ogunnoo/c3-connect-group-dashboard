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
import os from "os";
import crypto from "crypto";

// Serverless platforms (Netlify, AWS Lambda) ship a read-only filesystem except
// for the OS temp dir, so write the cache there in production. Locally we keep it
// in-project (.cache) so it survives restarts and is easy to inspect.
const onServerless = !!(
  process.env.NETLIFY ||
  process.env.AWS_LAMBDA_FUNCTION_NAME ||
  process.env.LAMBDA_TASK_ROOT
);
const CACHE_DIR = onServerless
  ? path.join(os.tmpdir(), "cgd-cache")
  : path.join(process.cwd(), ".cache");

interface Entry<T> {
  value: T;
  storedAt: number;
}

const inflight = new Map<string, Promise<any>>();

function fileFor(key: string): string {
  const hash = crypto.createHash("sha1").update(key).digest("hex");
  return path.join(CACHE_DIR, `${hash}.json`);
}

async function readEntry<T>(key: string): Promise<Entry<T> | null> {
  try {
    const raw = await fs.readFile(fileFor(key), "utf8");
    return JSON.parse(raw) as Entry<T>;
  } catch {
    return null;
  }
}

async function writeEntry<T>(key: string, value: T): Promise<void> {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const entry: Entry<T> = { value, storedAt: Date.now() };
  await fs.writeFile(fileFor(key), JSON.stringify(entry), "utf8");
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

export const TTL = {
  short: 15 * 60 * 1000, // 15 min — signups, attendance, totals
  long: 6 * 60 * 60 * 1000, // 6 h — group→campus map
  serving: 60 * 60 * 1000, // 1 h — expensive Services cross-ref
};
