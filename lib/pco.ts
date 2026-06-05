// Planning Center Online API client.
// Basic-auth (App ID / Secret), server-side only. Handles pagination and
// PCO's rate limit (HTTP 429 with a Retry-After header).

const BASE = "https://api.planningcenteronline.com";

function authHeader(): string {
  const id = process.env.PCO_APP_ID;
  const secret = process.env.PCO_SECRET;
  if (!id || !secret) {
    throw new Error("PCO_APP_ID / PCO_SECRET missing from environment (.env)");
  }
  return "Basic " + Buffer.from(`${id}:${secret}`).toString("base64");
}

export interface JsonApiResource {
  id: string;
  type: string;
  attributes: Record<string, any>;
  relationships?: Record<string, { data: any }>;
}

interface JsonApiResponse {
  data: JsonApiResource[] | JsonApiResource;
  included?: JsonApiResource[];
  meta?: { total_count?: number; next?: { offset: number } };
  links?: { next?: string };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Single GET with retry on 429 / transient 5xx.
async function getOnce(path: string): Promise<JsonApiResponse> {
  const url = path.startsWith("http") ? path : `${BASE}${path}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, {
      headers: { Authorization: authHeader(), Accept: "application/json" },
      cache: "no-store",
    });
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get("Retry-After") || "2");
      await sleep((retryAfter || 2) * 1000);
      continue;
    }
    if (res.status >= 500) {
      await sleep(500 * (attempt + 1));
      continue;
    }
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`PCO ${res.status} on ${url}: ${body.slice(0, 200)}`);
    }
    // Parse defensively: an empty 2xx/204 body would make res.json() throw the
    // opaque "Unexpected end of JSON input". Treat empty as no data, and give a
    // useful message if PCO ever returns malformed JSON.
    const text = await res.text();
    if (!text) return { data: [] };
    try {
      return JSON.parse(text) as JsonApiResponse;
    } catch {
      throw new Error(
        `PCO returned non-JSON (HTTP ${res.status}) on ${url}: ${text.slice(0, 200)}`
      );
    }
  }
  throw new Error(`PCO request failed after retries: ${url}`);
}

// GET that may return a single resource or a small first page.
export async function pcoGet(path: string): Promise<JsonApiResponse> {
  return getOnce(path);
}

// GET that walks every page, returning the concatenated `data` array.
// `included` from each page is merged too.
export async function pcoGetAll(
  path: string,
  opts: { perPage?: number; max?: number } = {}
): Promise<{ data: JsonApiResource[]; included: JsonApiResource[] }> {
  const perPage = opts.perPage ?? 100;
  const sep = path.includes("?") ? "&" : "?";
  let next: string | null = `${path}${sep}per_page=${perPage}`;
  const data: JsonApiResource[] = [];
  const included: JsonApiResource[] = [];
  while (next) {
    const page: JsonApiResponse = await getOnce(next);
    const pageData = Array.isArray(page.data) ? page.data : [page.data];
    data.push(...pageData);
    if (page.included) included.push(...page.included);
    if (opts.max && data.length >= opts.max) break;
    next = page.links?.next ?? null;
  }
  return { data, included };
}
