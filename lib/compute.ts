// Pure aggregation: snapshot + filters -> dashboard payload.

import { Snapshot, Campus, CAMPUSES, AttRow } from "./metrics";

export type Granularity = "daily" | "weekly" | "monthly";

export interface PeriodFilter {
  from?: number; // epoch ms, inclusive
  to?: number; // epoch ms, exclusive
}

const DAY = 24 * 60 * 60 * 1000;
const AT_RISK_THRESHOLD = 0.4; // attended < 40% of tracked gatherings
const AT_RISK_MIN_GATHERINGS = 2;
// Goal turnaround for accepting an applicant into a group: applicants should be
// welcomed within a day of requesting to join.
const EXPECTED_ACCEPTANCE_HOURS = 24;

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

// A bucket key is either YYYY-MM (monthly) or YYYY-MM-DD (daily/weekly).
// Normalize the monthly form to a parseable date.
const bucketDateIso = (k: string): string => (k.length === 7 ? `${k}-01` : k);

// Does a timestamp fall within the active date-range filter?
const matchesPeriod = (iso: string, f: PeriodFilter): boolean => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return false;
  if (f.from !== undefined && t < f.from) return false;
  if (f.to !== undefined && t >= f.to) return false;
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
  applications: {
    pendingTotal: number;
    pendingToday: number;
    // Time-to-acceptance: hours between applying and being added as a member.
    avgAcceptanceHours: number | null;
    medianAcceptanceHours: number | null;
    within24hPct: number | null;
    acceptanceSampleSize: number;
    expectedAcceptanceHours: number;
    approvedTotal: number;
    rejectedTotal: number;
    decidedTotal: number;
    pending: {
      personName: string;
      groupId: string;
      groupName: string;
      campus: string | null;
      appliedAt: string;
      leaders: string[];
    }[];
  };
  neverAttended: {
    total: number;
    byGroup: {
      groupId: string;
      groupName: string;
      campus: string | null;
      count: number;
      leaders: string[];
    }[];
  };
}

export function computeDashboard(
  snapshot: Snapshot,
  campus: Campus | "all",
  granularity: Granularity,
  filter: PeriodFilter,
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

  // --- Signup trend + cumulative --------------------------------------------
  // Cumulative accumulates only over the buckets that pass the period filter, so
  // it starts at zero within the current selection (e.g. a season reads as
  // "signups accumulated during this season", not an all-time running total).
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
    if (!matchesPeriod(bucketDateIso(k), filter)) continue;
    const signups = signupByBucket.get(k)!;
    running += signups;
    trend.push({ bucket: k, signups, cumulative: running });
  }

  // --- Signups this period vs previous --------------------------------------
  let signupsThisPeriod: number;
  let signupsDeltaPct: number | null;
  if (filter.from !== undefined || filter.to !== undefined) {
    const to = filter.to ?? Date.now();
    const from = filter.from ?? to - 30 * DAY;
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

  // --- Attendance (derived from per-person rows, period-filtered) -----------
  const attendance = attendanceAll.filter((a) => matchesPeriod(a.startsAt, filter));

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

  // --- Applications / pending sign-ups (campus-filtered) --------------------
  const apps = snapshot.applications.filter((a) => groupIds.has(a.groupId));
  const approvedTotal = apps.filter((a) => a.status === "approved").length;
  const rejectedTotal = apps.filter((a) => a.status === "rejected").length;
  const decidedTotal = approvedTotal + rejectedTotal;

  // Time-to-acceptance: an approved application becomes a membership, so the
  // member's joined_at is when they were accepted. Match on (group, person)
  // and measure the gap from applied_at.
  const HOUR = 60 * 60 * 1000;
  const joinByGroupPerson = new Map<string, string>();
  for (const m of members) {
    if (m.joinedAt) joinByGroupPerson.set(`${m.groupId}:${m.personId}`, m.joinedAt);
  }
  const acceptHours: number[] = [];
  for (const a of apps) {
    if (a.status !== "approved" || !a.appliedAt) continue;
    const joined = joinByGroupPerson.get(`${a.groupId}:${a.personId}`);
    if (!joined) continue;
    const delta = Date.parse(joined) - Date.parse(a.appliedAt);
    if (delta >= 0) acceptHours.push(delta / HOUR);
  }
  acceptHours.sort((x, y) => x - y);
  const acceptanceSampleSize = acceptHours.length;
  const avgAcceptanceHours = acceptanceSampleSize
    ? acceptHours.reduce((s, x) => s + x, 0) / acceptanceSampleSize
    : null;
  const medianAcceptanceHours = acceptanceSampleSize
    ? acceptHours[Math.floor((acceptanceSampleSize - 1) * 0.5)]
    : null;
  const within24hPct = acceptanceSampleSize
    ? acceptHours.filter((h) => h <= 24).length / acceptanceSampleSize
    : null;

  const groupNameById = new Map(groups.map((g) => [g.id, g.name]));
  const groupCampusById = new Map(groups.map((g) => [g.id, g.campus]));
  const leadersByGroup = new Map<string, string[]>();
  for (const m of members) {
    if (m.role !== "leader" || !m.name) continue;
    const list = leadersByGroup.get(m.groupId) ?? [];
    list.push(m.name);
    leadersByGroup.set(m.groupId, list);
  }

  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);
  const todayStartMs = todayStart.getTime();

  const pendingApps = apps.filter((a) => a.status === "pending" && a.appliedAt);
  const pending = pendingApps
    .map((a) => ({
      personName: a.personName || "Unknown",
      groupId: a.groupId,
      groupName: groupNameById.get(a.groupId) ?? a.groupId,
      campus: groupCampusById.get(a.groupId) ?? null,
      appliedAt: a.appliedAt as string,
      leaders: leadersByGroup.get(a.groupId) ?? [],
    }))
    // Longest-waiting first so the most urgent reviews surface at the top.
    .sort((x, y) => Date.parse(x.appliedAt) - Date.parse(y.appliedAt));

  const pendingTotal = pending.length;
  const pendingToday = pendingApps.filter(
    (a) => Date.parse(a.appliedAt as string) >= todayStartMs
  ).length;

  // --- Never attended (unique people with no recorded attendance) -----------
  // "Attended" is global: showing up to any connect group counts, so a person
  // active in one group isn't flagged as a no-show in another. Membership rows
  // are already campus-filtered, so the headline total is the unique
  // never-attended people in the selection, de-duped across groups.
  const attendedPersonIds = new Set<string>();
  for (const a of snapshot.attendance) if (a.attended) attendedPersonIds.add(a.personId);

  const neverByGroup = new Map<string, Set<string>>();
  const neverUnique = new Set<string>();
  for (const m of members) {
    if (!m.personId || attendedPersonIds.has(m.personId)) continue;
    neverUnique.add(m.personId);
    const set = neverByGroup.get(m.groupId) ?? new Set<string>();
    set.add(m.personId);
    neverByGroup.set(m.groupId, set);
  }
  const neverAttendedByGroup = groups
    .map((g) => ({
      groupId: g.id,
      groupName: g.name,
      campus: g.campus,
      count: neverByGroup.get(g.id)?.size ?? 0,
      leaders: leadersByGroup.get(g.id) ?? [],
    }))
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count);

  return {
    meta: {
      campus,
      granularity,
      builtAt: snapshot.builtAt,
      stale,
      range: { from: filter.from ?? null, to: filter.to ?? null },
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
    applications: {
      pendingTotal,
      pendingToday,
      avgAcceptanceHours,
      medianAcceptanceHours,
      within24hPct,
      acceptanceSampleSize,
      expectedAcceptanceHours: EXPECTED_ACCEPTANCE_HOURS,
      approvedTotal,
      rejectedTotal,
      decidedTotal,
      pending,
    },
    neverAttended: {
      total: neverUnique.size,
      byGroup: neverAttendedByGroup,
    },
  };
}
