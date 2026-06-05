// Netlify *background* function.
//
// The `-background` suffix is significant: Netlify runs these asynchronously
// with a 15-minute execution limit (vs. the short limit on normal/scheduled
// functions). That headroom is what lets us run the full Planning Center fetch
// (~80s) to completion and write the result into the shared Blobs cache, so live
// dashboard requests always read a warm cache instead of timing out.
//
// Triggered every 10 minutes by the scheduled `warm` function, and can also be
// invoked manually once right after a deploy to warm the cache immediately:
//   curl -X POST https://<your-site>/.netlify/functions/warm-cache-background
import { warmSnapshot } from "../../lib/metrics";

export default async () => {
  const start = Date.now();
  try {
    await warmSnapshot();
    console.log(`[warm-cache] snapshot rebuilt in ${Date.now() - start}ms`);
  } catch (err) {
    console.error("[warm-cache] failed:", err);
  }
};
