// Data layer: fetch raw PCO data for Connect Groups, normalize into a snapshot.
// Each raw dataset is cached independently so TTLs can differ.

import { pcoGet, pcoGetAll, JsonApiResource } from "./pco";
import { cached, prewarm, TTL } from "./cache";
import { mapLimit } from "./concurrency";

export const CONNECT_GROUP_TYPE_ID = "448862";
export const CAMPUSES = ["Downtown", "Midtown", "Hamilton", "Mexico City"] as const;
export type Campus = (typeof CAMPUSES)[number];

// Cache keys for the four independent datasets that make up a snapshot.
// Defined once so the read path (getSnapshot) and the warm path (warmSnapshot)
// can never drift apart.
const KEYS = {
  groups: "groups:campus:v1",
  members: "members:v2", // v2: now carries person display name
  attendance: "attendance:v2",
  serving: "serving:v1",
  applications: "applications:v1",
} as const;

export interface GroupInfo {
  id: string;
  name: string;
  campus: Campus | null;
  membersCount: number;
}

export interface MemberRec {
  groupId: string;
  personId: string;
  name: string;
  joinedAt: string | null;
  role: string;
}

// A request to join a group. status is "pending" | "approved" | "rejected".
export interface ApplicationRec {
  groupId: string;
  personId: string;
  personName: string;
  appliedAt: string | null;
  status: string;
}

// One row per (event, person) with their attendance flag — enables both
// aggregate attendance % and per-person at-risk analysis.
export interface AttRow {
  groupId: string;
  eventId: string;
  startsAt: string;
  personId: string;
  attended: boolean;
}

export interface Snapshot {
  builtAt: number;
  groups: GroupInfo[];
  members: MemberRec[];
  attendance: AttRow[];
  servingPersonIds: string[];
  applications: ApplicationRec[];
}

// Build an id -> "First Last" map from JSON:API `included` Person resources.
function personNames(included: JsonApiResource[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const inc of included) {
    if (inc.type !== "Person") continue;
    const a = inc.attributes ?? {};
    names.set(inc.id, [a.first_name, a.last_name].filter(Boolean).join(" ").trim());
  }
  return names;
}

// --- Groups + campus (from per-group Location tag) ----------------------------

async function fetchGroupsWithCampus(): Promise<GroupInfo[]> {
  const { data } = await pcoGetAll(
    `/groups/v2/group_types/${CONNECT_GROUP_TYPE_ID}/groups`
  );
  const base = data.map((g) => ({
    id: g.id,
    name: g.attributes.name as string,
    membersCount: (g.attributes.memberships_count as number) ?? 0,
  }));

  const campuses = await mapLimit(base, 6, async (g) => {
    const res = await pcoGet(`/groups/v2/groups/${g.id}/tags`);
    const tags = (Array.isArray(res.data) ? res.data : [res.data]) as JsonApiResource[];
    const names = tags.map((t) => String(t.attributes?.name ?? "").trim());
    const match = CAMPUSES.find((c) => names.includes(c));
    return match ?? null;
  });

  return base.map((g, i) => ({ ...g, campus: campuses[i] }));
}

export function getGroups() {
  return cached<GroupInfo[]>(KEYS.groups, TTL.long, fetchGroupsWithCampus);
}

// --- Memberships --------------------------------------------------------------

async function fetchMembers(groupIds: string[]): Promise<MemberRec[]> {
  const perGroup = await mapLimit(groupIds, 6, async (groupId) => {
    const { data, included } = await pcoGetAll(
      `/groups/v2/groups/${groupId}/memberships?include=person`
    );
    const names = personNames(included);
    return data.map((m) => {
      const personId = m.relationships?.person?.data?.id as string;
      return {
        groupId,
        personId,
        name: names.get(personId) ?? "",
        joinedAt: (m.attributes.joined_at as string) ?? null,
        role: (m.attributes.role as string) ?? "member",
      };
    });
  });
  return perGroup.flat();
}

// --- Applications (pending / approved / rejected join requests) ----------------

async function fetchApplications(groupIds: string[]): Promise<ApplicationRec[]> {
  const perGroup = await mapLimit(groupIds, 6, async (groupId) => {
    const { data, included } = await pcoGetAll(
      `/groups/v2/groups/${groupId}/applications?include=person`
    );
    const names = personNames(included);
    return data.map((ap) => {
      const personId = ap.relationships?.person?.data?.id as string;
      return {
        groupId,
        personId,
        personName: names.get(personId) ?? "",
        appliedAt: (ap.attributes.applied_at as string) ?? null,
        status: (ap.attributes.status as string) ?? "",
      };
    });
  });
  return perGroup.flat();
}

// --- Attendance (events with recorded attendance) -----------------------------

async function fetchAttendance(groupIds: string[]): Promise<AttRow[]> {
  const sinceMs = Date.now() - 200 * 24 * 60 * 60 * 1000; // last ~200 days
  const perGroup = await mapLimit(groupIds, 5, async (groupId) => {
    const { data: events } = await pcoGetAll(
      `/groups/v2/groups/${groupId}/events?order=-starts_at`,
      { max: 40 }
    );
    const past = events.filter((e) => {
      const ts = Date.parse(e.attributes.starts_at as string);
      return ts <= Date.now() && ts >= sinceMs;
    });
    const recs = await mapLimit(past, 4, async (e) => {
      const { data: rows } = await pcoGetAll(
        `/groups/v2/events/${e.id}/attendances`
      );
      const startsAt = e.attributes.starts_at as string;
      return rows
        .map((r) => {
          const personId = r.relationships?.person?.data?.id as string | undefined;
          if (!personId) return null;
          return {
            groupId,
            eventId: e.id,
            startsAt,
            personId,
            attended: r.attributes.attended === true,
          } as AttRow;
        })
        .filter((r): r is AttRow => r !== null);
    });
    return recs.flat();
  });
  return perGroup.flat();
}

// --- Serving (scheduled in Services, last 90 days) ----------------------------

async function fetchServingPersonIds(): Promise<string[]> {
  const after = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
  const { data: serviceTypes } = await pcoGetAll(`/services/v2/service_types`);

  const ids = new Set<string>();
  await mapLimit(serviceTypes, 4, async (st) => {
    const { data: plans } = await pcoGetAll(
      `/services/v2/service_types/${st.id}/plans?filter=after&after=${after}&order=sort_date`,
      { max: 60 }
    );
    await mapLimit(plans, 4, async (plan) => {
      const { data: members } = await pcoGetAll(
        `/services/v2/service_types/${st.id}/plans/${plan.id}/team_members`
      );
      for (const m of members) {
        const status = String(m.attributes.status ?? "");
        if (status === "D") continue; // declined — didn't serve
        const pid = m.relationships?.person?.data?.id as string | undefined;
        if (pid) ids.add(pid);
      }
    });
  });
  return Array.from(ids);
}

// --- Snapshot assembly --------------------------------------------------------

export async function getSnapshot(): Promise<{
  snapshot: Snapshot;
  stale: boolean;
}> {
  const groupsRes = await getGroups();
  const groupIds = groupsRes.value.map((g) => g.id);

  const [membersRes, attendanceRes, servingRes, applicationsRes] = await Promise.all([
    cached<MemberRec[]>(KEYS.members, TTL.short, () => fetchMembers(groupIds)),
    cached<AttRow[]>(KEYS.attendance, TTL.short, () => fetchAttendance(groupIds)),
    cached<string[]>(KEYS.serving, TTL.serving, fetchServingPersonIds),
    cached<ApplicationRec[]>(KEYS.applications, TTL.short, () =>
      fetchApplications(groupIds)
    ),
  ]);

  return {
    snapshot: {
      builtAt: Math.min(
        groupsRes.storedAt,
        membersRes.storedAt,
        attendanceRes.storedAt,
        servingRes.storedAt,
        applicationsRes.storedAt
      ),
      groups: groupsRes.value,
      members: membersRes.value,
      attendance: attendanceRes.value,
      servingPersonIds: servingRes.value,
      applications: applicationsRes.value,
    },
    stale:
      groupsRes.stale ||
      membersRes.stale ||
      attendanceRes.stale ||
      servingRes.stale ||
      applicationsRes.stale,
  };
}

// Force-rebuild every dataset that backs a snapshot and persist it to the cache.
// Called by the scheduled Netlify warmer so live requests always hit a warm
// cache instead of blocking on the full (~80s) Planning Center fetch.
//
// Unlike getSnapshot (which is stale-while-revalidate), this awaits each fetch
// to completion. Groups is refreshed first because members/attendance need the
// group IDs.
export async function warmSnapshot(): Promise<void> {
  await prewarm(KEYS.groups, fetchGroupsWithCampus);
  const groupsRes = await getGroups(); // now fresh — returns immediately
  const groupIds = groupsRes.value.map((g) => g.id);

  await Promise.all([
    prewarm(KEYS.members, () => fetchMembers(groupIds)),
    prewarm(KEYS.attendance, () => fetchAttendance(groupIds)),
    prewarm(KEYS.serving, fetchServingPersonIds),
    prewarm(KEYS.applications, () => fetchApplications(groupIds)),
  ]);
}
