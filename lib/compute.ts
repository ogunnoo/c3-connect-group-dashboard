// Pure aggregation: snapshot + filters -> dashboard payload.

import { Snapshot, Campus, CAMPUSES, AttRow } from "./metrics";

export type Granularity = "daily" | "weekly" | "monthly";
export interface DateRange {
  from?: number; // epoch ms, inclusive
  to?: number; // epoch ms, exclusive
}

const DAY = 24 * 60 * 60 * 1000;
const AT_RISK_THRESHOLD = 0.4; // attended < 40% of tracked gatherings
const AT_RISK_MIN_GATHERINGS = 2;

function bucketKey(iso: string, g: Granularity): string {
  const d = new Date(iso);
  if (g === "monthly") {
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  }
  if (g === "weekly") {
    // ISO week start (Monday), in UTC.
    const tmp = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    const day = (tmp.getUTCDay() + 6) % 7; // 0 = Monday
    tmp.setUTCDate(tmp.getUTCDate() - day);
    return tmp.toISOString().slice(0, 10);
  }
  return d.toISOString().slice(0, 10); // daily
}

function windowDays(g: Granularity): number {
  return g === "daily" ? 1 : g === "weekly" ? 7 : 30;
}

const inRange = (iso: string, r: DateRange): boolean => {
  const t = Date.parse(iso);
  if (r.from !== undefined && t < r.from) return false;
  if (r.to !== undefined && t >= r.to) return false;
  return true;
};

export interface DashboardPayload {
  meta: {
    campus: Campus | "all";
    granularity: Granularity;
    builtAt: number;
    stale: boolean;
    range: { from: number | null; to: number | null };
  };
  cards: {
    totalMembers: number;
    totalGroups: number;
    avgGroupSize: number;
    pctServing: number;
    servingCount: number;
    attendanceRate: number;
    attendanceDeltaPct: number | null;
    attendanceCoverage: number;
    signupsThisPeriod: number;
    signupsDeltaPct: number | null;
  };
  trend: { bucket: string; signups: number; cumulative: number }[];
  attendanceTrend: { bucket: string; rate: number; present: number; total: number }[];
  sizeBuckets: { label: string; count: number }[];
  leaders: { leaderCount: number; membersPerLeader: number };
  campusBreakdown: { campus: string; members: number; groups: number }[];
  funnel: { stage: string; value: number; pctOfTop: number }[];
  atRisk: {
    atRiskCount: number;
    trackedMembers: number;
    atRiskPct: number;
    byCampus: { campus: string; atRisk: number; tracked: number }[];
    topGroups: { groupId: string; name: string; atRisk: number; tracked: number }[];
  };
}

export function computeDashboard(
  snapshot: Snapshot,
  campus: Campus | "all",
  granularity: Granularity,
  range: DateRange,
  stale: boolean
): DashboardPayload {
  const groups =
    campus === "all" ? snapshot.groups : snapshot.groups.filter((g) => g.campus === campus);
  const groupIds = new Set(groups.map((g) => g.id));
  const members = snapshot.members.filter((m) => groupIds.has(m.groupId));
  const attendanceAll = snapshot.attendance.filter((a) => groupIds.has(a.groupId));
  const servingSet = new Set(snapshot.servingPersonIds);

  // Unique people in (filtered) groups.
  const uniquePeople = new Set(members.map((m) => m.personId));
  const totalMembers = uniquePeople.size;

  // % serving (rolling 90d by definition — not affected by date range).
  let servingCount = 0;
  for (const pid of uniquePeople) if (servingSet.has(pid)) servingCount++;
  const pctServing = totalMembers ? servingCount / totalMembers : 0;

  // --- Signup trend + cumulative (cumulative is full-history, sliced to range) -
  const joinsAll = members
    .filter((m) => m.joinedAt)
    .map((m) => m.joinedAt as string)
    .sort();
  const signupByBucket = new Map<string, number>();
  for (const j of joinsAll) {
    const k = bucketKey(j, granularity);
    signupByBucket.set(k, (signupByBucket.get(k) ?? 0) + 1);
  }
  const trend: { bucket: string; signups: number; cumulative: number }[] = [];
  let running = 0;
  for (const k of Array.from(signupByBucket.keys()).sort()) {
    const signups = signupByBucket.get(k)!;
    running += signups;
    // Slice display to range by bucket start date.
    if (inRange(k, range)) trend.push({ bucket: k, signups, cumulative: running });
  }

  // --- Signups this period vs previous --------------------------------------
  let signupsThisPeriod: number;
  let signupsDeltaPct: number | null;
  if (range.from !== undefined || range.to !== undefined) {
    const to = range.to ?? Date.now();
    const from = range.from ?? to - 30 * DAY;
    const span = to - from;
    const inSpan = (iso: string, a: number, b: number) => {
      const t = Date.parse(iso);
      return t >= a && t < b;
    };
    signupsThisPeriod = joinsAll.filter((j) => inSpan(j, from, to)).length;
    const prev = joinsAll.filter((j) => inSpan(j, from - span, from)).length;
    signupsDeltaPct = prev ? (signupsThisPeriod - prev) / prev : null;
  } else {
    const win = windowDays(granularity) * DAY;
    const now = Date.now();
    const inWindow = (iso: string, a: number, b: number) => {
      const t = Date.parse(iso);
      return t >= a && t < b;
    };
    signupsThisPeriod = joinsAll.filter((j) => inWindow(j, now - win, now)).length;
    const prev = joinsAll.filter((j) => inWindow(j, now - 2 * win, now - win)).length;
    signupsDeltaPct = prev ? (signupsThisPeriod - prev) / prev : null;
  }

  // --- Attendance (derived from per-person rows, range-filtered) -------------
  const attendance = attendanceAll.filter((a) => inRange(a.startsAt, range));

  // Per-event aggregates.
  const eventAgg = new Map<string, { present: number; total: number; startsAt: string; groupId: string }>();
  for (const a of attendance) {
    const cur =
      eventAgg.get(a.eventId) ?? { present: 0, total: 0, startsAt: a.startsAt, groupId: a.groupId };
    cur.total += 1;
    if (a.attended) cur.present += 1;
    eventAgg.set(a.eventId, cur);
  }

  const attByBucket = new Map<string, { present: number; total: number }>();
  for (const e of eventAgg.values()) {
    const k = bucketKey(e.startsAt, granularity);
    const cur = attByBucket.get(k) ?? { present: 0, total: 0 };
    cur.present += e.present;
    cur.total += e.total;
    attByBucket.set(k, cur);
  }
  const attendanceTrend = Array.from(attByBucket.keys())
    .sort()
    .map((k) => {
      const v = attByBucket.get(k)!;
      return { bucket: k, rate: v.total ? v.present / v.total : 0, present: v.present, total: v.total };
    });

  const overall = Array.from(eventAgg.values()).reduce(
    (acc, e) => ({ present: acc.present + e.present, total: acc.total + e.total }),
    { present: 0, total: 0 }
  );
  const attendanceRate = overall.total ? overall.present / overall.total : 0;
  const n = attendanceTrend.length;
  const attendanceDeltaPct =
    n >= 2 && attendanceTrend[n - 2].rate
      ? (attendanceTrend[n - 1].rate - attendanceTrend[n - 2].rate) / attendanceTrend[n - 2].rate
      : null;

  const groupsWithAttendance = new Set(Array.from(eventAgg.values()).map((e) => e.groupId)).size;
  const attendanceCoverage = groups.length ? groupsWithAttendance / groups.length : 0;

  // --- At-risk / inactive (per-person attendance from rows) -----------------
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const perPerson = new Map<string, { attended: number; total: number; groupId: string }>();
  for (const a of attendance) {
    const cur = perPerson.get(a.personId) ?? { attended: 0, total: 0, groupId: a.groupId };
    cur.total += 1;
    if (a.attended) cur.attended += 1;
    perPerson.set(a.personId, cur);
  }
  let atRiskCount = 0;
  let trackedMembers = 0;
  const riskByCampus = new Map<string, { atRisk: number; tracked: number }>();
  const riskByGroup = new Map<string, { atRisk: number; tracked: number }>();
  for (const v of perPerson.values()) {
    if (v.total < AT_RISK_MIN_GATHERINGS) continue;
    trackedMembers += 1;
    const isRisk = v.attended / v.total < AT_RISK_THRESHOLD;
    if (isRisk) atRiskCount += 1;

    const campusName = groupById.get(v.groupId)?.campus ?? "Unknown";
    const cc = riskByCampus.get(campusName) ?? { atRisk: 0, tracked: 0 };
    cc.tracked += 1;
    if (isRisk) cc.atRisk += 1;
    riskByCampus.set(campusName, cc);

    const gg = riskByGroup.get(v.groupId) ?? { atRisk: 0, tracked: 0 };
    gg.tracked += 1;
    if (isRisk) gg.atRisk += 1;
    riskByGroup.set(v.groupId, gg);
  }
  const atRiskPct = trackedMembers ? atRiskCount / trackedMembers : 0;
  const atRiskByCampus = Array.from(riskByCampus.entries())
    .map(([campus, v]) => ({ campus, atRisk: v.atRisk, tracked: v.tracked }))
    .sort((a, b) => b.atRisk - a.atRisk);
  const atRiskTopGroups = Array.from(riskByGroup.entries())
    .map(([groupId, v]) => ({
      groupId,
      name: groupById.get(groupId)?.name ?? groupId,
      atRisk: v.atRisk,
      tracked: v.tracked,
    }))
    .filter((g) => g.atRisk > 0)
    .sort((a, b) => b.atRisk - a.atRisk)
    .slice(0, 5);

  // --- Group health size buckets --------------------------------------------
  const sizeBuckets = [
    { label: "Small (<5)", count: 0 },
    { label: "Healthy (5–12)", count: 0 },
    { label: "Large (13+)", count: 0 },
  ];
  for (const g of groups) {
    if (g.membersCount < 5) sizeBuckets[0].count++;
    else if (g.membersCount <= 12) sizeBuckets[1].count++;
    else sizeBuckets[2].count++;
  }

  // --- Leader span of care --------------------------------------------------
  const leaderPeople = new Set(
    members.filter((m) => m.role === "leader").map((m) => m.personId)
  );
  const leaderCount = leaderPeople.size;
  const membersPerLeader = leaderCount ? totalMembers / leaderCount : 0;

  // --- Campus breakdown ------------------------------------------------------
  const campusBreakdown = CAMPUSES.map((c) => {
    const cg = snapshot.groups.filter((g) => g.campus === c);
    const cgIds = new Set(cg.map((g) => g.id));
    const people = new Set(
      snapshot.members.filter((m) => cgIds.has(m.groupId)).map((m) => m.personId)
    );
    return { campus: c, members: people.size, groups: cg.length };
  });

  // --- Assimilation funnel (2-step: in a group -> serving) ------------------
  const funnel = [
    { stage: "In a connect group", value: totalMembers, pctOfTop: 1 },
    {
      stage: "Serving on a team",
      value: servingCount,
      pctOfTop: totalMembers ? servingCount / totalMembers : 0,
    },
  ];

  const avgGroupSize = groups.length ? totalMembers / groups.length : 0;

  return {
    meta: {
      campus,
      granularity,
      builtAt: snapshot.builtAt,
      stale,
      range: { from: range.from ?? null, to: range.to ?? null },
    },
    cards: {
      totalMembers,
      totalGroups: groups.length,
      avgGroupSize,
      pctServing,
      servingCount,
      attendanceRate,
      attendanceDeltaPct,
      attendanceCoverage,
      signupsThisPeriod,
      signupsDeltaPct,
    },
    trend,
    attendanceTrend,
    sizeBuckets,
    leaders: { leaderCount, membersPerLeader },
    campusBreakdown,
    funnel,
    atRisk: {
      atRiskCount,
      trackedMembers,
      atRiskPct,
      byCampus: atRiskByCampus,
      topGroups: atRiskTopGroups,
    },
  };
}
