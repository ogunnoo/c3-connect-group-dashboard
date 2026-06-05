// Scheduled function (cron).
//
// Netlify scheduled functions have a short execution limit — not enough for the
// full Planning Center fetch — so this function does NOT do the work itself. It
// simply triggers the long-running `warm-cache-background` function (which has a
// 15-minute budget) and returns immediately.
import type { Config } from "@netlify/functions";

export default async () => {
  const base = process.env.URL ?? process.env.DEPLOY_PRIME_URL;
  if (!base) {
    console.error("[warm] no site URL in env; cannot trigger background warmer");
    return new Response("no base url", { status: 500 });
  }
  // Background functions respond 202 immediately and keep running afterward.
  await fetch(`${base}/.netlify/functions/warm-cache-background`, { method: "POST" });
  return new Response("warm triggered");
};

// Run every 10 minutes — comfortably inside the 15-minute TTL on the
// members/attendance datasets, so the cache never goes stale enough to force a
// blocking rebuild on a live request.
export const config: Config = { schedule: "*/10 * * * *" };
