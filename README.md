# Connect Groups Dashboard

An executive dashboard for Connect Groups, sourced live from
[Planning Center Online](https://www.planningcenter.com/) (Groups + Services).
Built with Next.js (App Router), TypeScript, Tailwind CSS, and Recharts.

## Features

- **Home / Overview tabs** — a calm landing page with summary cards, and a full
  Overview with filters and charts.
- **Executive summary** — an auto-generated takeaway that interprets the data and
  surfaces data-quality caveats.
- **KPI cards with targets** — people in groups, signups, attendance, % serving,
  and average group size, each with a goal line and good/warn/bad status.
- **At-risk members** — who is disengaging, broken down by the groups that need
  the most attention.
- **Charts** — signup trend & cumulative, attendance % over time, group-size
  distribution, % serving, and a group → serving assimilation funnel.
- **Filters** — by campus, by granularity (daily / weekly / monthly), and by date
  range.
- **Dark + light themes** and a fully responsive (mobile-friendly) layout.

## Getting started (local)

Requires Node 18.17+.

```bash
npm install
cp .env.example .env   # then fill in your PCO credentials
npm run dev            # http://localhost:3000
```

### Environment variables

| Variable      | Required | Description                                              |
| ------------- | -------- | -------------------------------------------------------- |
| `PCO_APP_ID`  | yes      | Planning Center Personal Access Token — Application ID   |
| `PCO_SECRET`  | yes      | Planning Center Personal Access Token — Secret           |

Create a token under **Planning Center → Developer →
[Personal Access Tokens](https://api.planningcenteronline.com/oauth/applications)**.
Credentials are used server-side only and are never exposed to the browser.

## How it works

- `lib/pco.ts` — Planning Center API client (Basic auth, pagination, 429/5xx retry).
- `lib/metrics.ts` — fetches and normalizes Groups, memberships, attendance, and
  serving data into a snapshot.
- `lib/cache.ts` — stale-while-revalidate cache with tiered TTLs. Locally it
  writes to the project's `.cache/`; on Netlify it uses **Netlify Blobs** — a
  site-wide store shared across every function instance, so the cache survives
  cold starts and new instances (an in-instance temp dir would not).
- `lib/compute.ts` — pure aggregation: snapshot + filters → dashboard payload.
- `app/api/metrics/route.ts` — the dynamic API the dashboard fetches from.
- `netlify/functions/warm.mts` — scheduled (every 10 min) trigger.
- `netlify/functions/warm-cache-background.mts` — background function (15-min
  budget) that runs the full Planning Center fetch and writes it to Blobs, so
  live requests always hit a warm cache instead of blocking on the ~80s build.

## Deploying to Netlify

1. Push this repository to GitHub.
2. In Netlify, **Add new site → Import an existing project** and pick the repo.
3. Build settings are picked up automatically from `netlify.toml`
   (`npm run build`, Next.js runtime plugin). No manual config needed.
4. Add the environment variables under **Site settings → Environment variables**:
   - `PCO_APP_ID`
   - `PCO_SECRET`
5. Deploy.
6. **Warm the cache once** right after the first deploy (it then stays warm via
   the scheduled function):
   ```bash
   curl -X POST https://<your-site>.netlify.app/.netlify/functions/warm-cache-background
   ```

### Cache warming

The full Planning Center fetch takes ~80s — far longer than a serverless
function's request timeout. To keep the dashboard fast and avoid timeouts:

- The cache lives in **Netlify Blobs**, shared across all function instances.
- A **scheduled function** (`warm`, every 10 min) triggers a **background
  function** (`warm-cache-background`, 15-min budget) that rebuilds the cache.
- Live `/api/metrics` requests only ever read the warm Blobs cache, so they
  return in well under a second.

> **First-load note:** if a request lands before the cache has been warmed (e.g.
> immediately after the very first deploy, before you run the curl above or the
> scheduler fires), it may hit the function timeout. The UI shows a "still
> warming up — retry in a moment" message; retry once the warmer has run.

## License

Private / internal use.
