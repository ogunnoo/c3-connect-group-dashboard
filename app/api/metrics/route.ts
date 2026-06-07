import { NextRequest, NextResponse } from "next/server";
import { getSnapshot, CAMPUSES, Campus } from "@/lib/metrics";
import { computeDashboard, Granularity } from "@/lib/compute";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;

  const campusParam = sp.get("campus") ?? "all";
  const campus: Campus | "all" =
    campusParam !== "all" && CAMPUSES.includes(campusParam as Campus)
      ? (campusParam as Campus)
      : "all";

  const gParam = sp.get("granularity") ?? "weekly";
  const granularity: Granularity = (["daily", "weekly", "monthly"] as const).includes(
    gParam as Granularity
  )
    ? (gParam as Granularity)
    : "weekly";

  const parseDate = (v: string | null): number | undefined => {
    if (!v) return undefined;
    const t = Date.parse(v);
    return Number.isNaN(t) ? undefined : t;
  };
  const from = parseDate(sp.get("from"));
  // `to` is exclusive — treat a bare YYYY-MM-DD as end-of-day by adding a day.
  const toRaw = parseDate(sp.get("to"));
  const to = toRaw !== undefined ? toRaw + 24 * 60 * 60 * 1000 : undefined;

  try {
    const { snapshot, stale } = await getSnapshot();
    const payload = computeDashboard(
      snapshot,
      campus,
      granularity,
      { from, to },
      stale
    );
    return NextResponse.json(payload);
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message ?? "Failed to load metrics" },
      { status: 500 }
    );
  }
}
