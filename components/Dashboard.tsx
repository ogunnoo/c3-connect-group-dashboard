"use client";

import { useEffect, useState } from "react";
import {
  ComposedChart,
  Bar,
  Line,
  Area,
  AreaChart,
  PieChart,
  Pie,
  Cell,
  BarChart,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Legend,
  ReferenceDot,
} from "recharts";

const CAMPUSES = ["all", "Downtown", "Midtown", "Hamilton", "Mexico City"] as const;
const GRANS = ["daily", "weekly", "monthly"] as const;

type Payload = {
  meta: {
    campus: string;
    granularity: string;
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
};

const ACCENT = "#f97316";
const ACCENT_SOFT = "#fb923c";
const ACCENT_PALE = "#7c2d12";
const AMBER = "#fbbf24";

// Semantic status palette — reserved for "how am I doing vs. goal", distinct
// from the orange brand/data colors so a warning actually reads as a warning.
const STATUS = { good: "#34d399", warn: "#fbbf24", bad: "#fb7185" } as const;
type Status = keyof typeof STATUS;

// Business goal lines. These are the "is this good?" reference points.
const TARGETS = {
  serving: 0.7,
  attendance: 0.7,
  atRisk: 0.15, // ceiling — at or below is healthy
  groupSizeMin: 5,
  groupSizeMax: 12,
};

const servingStatus = (v: number): Status =>
  v >= TARGETS.serving ? "good" : v >= 0.5 ? "warn" : "bad";
const attendanceStatus = (rate: number, coverage: number): Status =>
  coverage < 0.25 ? "warn" : rate >= TARGETS.attendance ? "good" : rate >= 0.5 ? "warn" : "bad";
const groupSizeStatus = (v: number): Status =>
  v >= TARGETS.groupSizeMin && v <= TARGETS.groupSizeMax ? "good" : "warn";
const atRiskStatus = (p: number): Status =>
  p <= TARGETS.atRisk ? "good" : p <= 0.3 ? "warn" : "bad";

const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const num = (n: number) => Math.round(n).toLocaleString();

// Time-to-acceptance vs. the target turnaround: green at/under target, amber up
// to 2x, red beyond.
const acceptanceSpeedStatus = (hours: number, target: number): Status =>
  hours <= target ? "good" : hours <= target * 2 ? "warn" : "bad";

// Compact human duration from a number of hours.
const fmtHours = (hours: number | null): string => {
  if (hours === null) return "—";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  if (hours < 48) return `${hours.toFixed(1)} hrs`;
  return `${(hours / 24).toFixed(1)} days`;
};

// Human-readable wait time since an ISO timestamp.
const waitingSince = (iso: string): string => {
  const ms = Date.now() - Date.parse(iso);
  if (Number.isNaN(ms)) return "—";
  const days = Math.floor(ms / 86400000);
  if (days < 1) {
    const hours = Math.max(1, Math.floor(ms / 3600000));
    return `${hours} hr${hours === 1 ? "" : "s"}`;
  }
  return `${days} day${days === 1 ? "" : "s"}`;
};

function Delta({ value, suffix }: { value: number | null; suffix?: string }) {
  if (value === null) return null;
  const up = value >= 0;
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold"
      style={{
        backgroundColor: up ? "rgba(52,211,153,0.12)" : "rgba(251,113,133,0.12)",
        color: up ? "var(--good)" : "var(--bad)",
      }}
    >
      {up ? "▲" : "▼"} {Math.abs(value * 100).toFixed(0)}%{suffix ? ` ${suffix}` : ""}
    </span>
  );
}

function Kpi({
  label,
  value,
  dot,
  delta,
  deltaSuffix,
  sub,
  primary,
  status,
  target,
  caution,
}: {
  label: string;
  value: string;
  dot?: string;
  delta?: number | null;
  deltaSuffix?: string;
  sub?: string;
  primary?: boolean;
  status?: Status;
  target?: string;
  caution?: string;
}) {
  const dotColor = status ? STATUS[status] : dot;
  return (
    <div
      className={primary ? "rounded-2xl p-5" : "panel p-5"}
      style={
        primary
          ? {
              background: "linear-gradient(135deg, #9a3412 0%, #ea580c 60%, #fb923c 120%)",
              boxShadow: "0 10px 40px -12px rgba(249,115,22,0.55)",
            }
          : undefined
      }
    >
      <div className="flex items-center gap-2">
        {dotColor && <span className="dot" style={{ backgroundColor: dotColor }} />}
        <span
          className="text-[0.6875rem] font-semibold uppercase tracking-wider"
          style={{ color: primary ? "rgba(255,255,255,0.85)" : "var(--muted-2)" }}
        >
          {label}
        </span>
      </div>
      <div className="mt-3 flex items-end gap-2">
        <span
          className="kpi-number text-3xl sm:text-4xl"
          style={{ color: primary ? "#fff" : "var(--text)" }}
        >
          {value}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {delta !== undefined && <Delta value={delta} />}
        {sub && (
          <span
            className="text-xs"
            style={{ color: primary ? "rgba(255,255,255,0.8)" : "var(--muted)" }}
          >
            {sub}
          </span>
        )}
      </div>
      {target && (
        <div className="mt-1.5 flex items-center gap-1.5">
          <span className="text-[0.65rem]" style={{ color: status ? STATUS[status] : "var(--muted-2)" }}>
            ●
          </span>
          <span className="text-[0.7rem]" style={{ color: "var(--muted-2)" }}>
            {target}
          </span>
        </div>
      )}
      {caution && (
        <div
          className="mt-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.65rem] font-medium"
          style={{ backgroundColor: "rgba(251,191,36,0.14)", color: AMBER }}
        >
          ⚠ {caution}
        </div>
      )}
    </div>
  );
}

function Panel({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="panel p-5">
      <div className="mb-4 flex items-center justify-between">
        <h3 className="eyebrow">{title}</h3>
        {hint && (
          <span className="text-xs" style={{ color: "var(--muted-2)" }}>
            {hint}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}

// Semicircular gauge for "time to acceptance" vs. a target. The arc fills from
// 0 to the value on a 0…(2×target) scale, colored by status, with a tick at the
// target and the headline value in the center.
function Gauge({
  hours,
  target,
  within24hPct,
  sampleSize,
  status,
}: {
  hours: number | null;
  target: number;
  within24hPct: number | null;
  sampleSize: number;
  status?: Status;
}) {
  const max = Math.max(target * 2, 1);
  const frac = hours === null ? 0 : Math.min(Math.max(hours / max, 0), 1);
  const color = status ? STATUS[status] : ACCENT;
  const W = 260,
    H = 156,
    cx = W / 2,
    cy = 132,
    r = 100,
    sw = 18;
  const polar = (deg: number) => {
    const a = (deg * Math.PI) / 180;
    return [cx + r * Math.cos(a), cy - r * Math.sin(a)] as const;
  };
  // Arc from fraction f0 to f1 along the top semicircle (180°→0°).
  const arc = (f0: number, f1: number) => {
    const [sx, sy] = polar(180 - 180 * f0);
    const [ex, ey] = polar(180 - 180 * f1);
    return `M ${sx} ${sy} A ${r} ${r} 0 0 1 ${ex} ${ey}`;
  };
  const targetF = Math.min(target / max, 1);
  const ta = ((180 - 180 * targetF) * Math.PI) / 180;
  const ri = r - sw / 2 - 3,
    ro = r + sw / 2 + 3;
  const tick = {
    x1: cx + ri * Math.cos(ta),
    y1: cy - ri * Math.sin(ta),
    x2: cx + ro * Math.cos(ta),
    y2: cy - ro * Math.sin(ta),
  };
  return (
    <div className="flex flex-col items-center">
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ maxWidth: W }}>
        <path d={arc(0, 1)} fill="none" stroke="var(--panel-2)" strokeWidth={sw} strokeLinecap="round" />
        {frac > 0 && (
          <path d={arc(0, frac)} fill="none" stroke={color} strokeWidth={sw} strokeLinecap="round" />
        )}
        <line x1={tick.x1} y1={tick.y1} x2={tick.x2} y2={tick.y2} stroke="var(--text)" strokeWidth={2} />
        <text x={cx} y={cy - 24} textAnchor="middle" style={{ fontSize: 30, fontWeight: 700, fill: "var(--text)" }}>
          {fmtHours(hours)}
        </text>
        <text x={cx} y={cy - 4} textAnchor="middle" style={{ fontSize: 12, fill: "var(--muted)" }}>
          {within24hPct === null ? `${num(sampleSize)} accepted` : `${pct(within24hPct)} within 24 hrs`}
        </text>
        <text x={polar(180)[0]} y={cy + 16} textAnchor="middle" style={{ fontSize: 10, fill: "var(--muted-2)" }}>
          0
        </text>
        <text x={polar(0)[0]} y={cy + 16} textAnchor="middle" style={{ fontSize: 10, fill: "var(--muted-2)" }}>
          {max}h
        </text>
      </svg>
      <div className="mt-1 flex items-center gap-1.5 text-xs" style={{ color: "var(--muted)" }}>
        <span style={{ color }}>●</span> Target ≤ {target} hrs
      </div>
    </div>
  );
}

export default function Dashboard() {
  const [view, setView] = useState<
    "home" | "overview" | "applications" | "attendance"
  >("home");
  const [campus, setCampus] = useState<(typeof CAMPUSES)[number]>("all");
  const [gran, setGran] = useState<(typeof GRANS)[number]>("weekly");
  const [from, setFrom] = useState<string>("");
  const [to, setTo] = useState<string>("");
  const [light, setLight] = useState(false);
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ campus, granularity: gran });
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    fetch(`/api/metrics?${params.toString()}`)
      .then(async (r) => {
        // Read the body once as text, then parse defensively. A gateway
        // timeout (504/502) or other infra error returns a non-JSON or empty
        // body, so calling r.json() directly would throw the misleading
        // "Unexpected end of JSON input" and mask the real status.
        const text = await r.text();
        let body: any = null;
        if (text) {
          try {
            body = JSON.parse(text);
          } catch {
            /* non-JSON body (e.g. gateway timeout HTML) — leave body null */
          }
        }
        if (!r.ok) {
          if (body?.error) throw new Error(body.error);
          if (r.status === 504 || r.status === 502)
            throw new Error(
              `The server took too long to respond (HTTP ${r.status}). The dashboard is still warming up its data — please retry in a moment.`
            );
          throw new Error(`Request failed (HTTP ${r.status} ${r.statusText}).`);
        }
        if (!body)
          throw new Error("The server returned an empty response — please retry in a moment.");
        return body;
      })
      .then((d) => !cancelled && setData(d))
      .catch((e) => !cancelled && setError(e.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [campus, gran, from, to]);

  const c = data?.cards;

  // Data-quality flags — surfaced honestly so headline numbers can't mislead.
  const signupSpike = !!c && c.signupsDeltaPct !== null && c.signupsDeltaPct > 0.75;
  const lowCoverage = !!c && c.attendanceCoverage < 0.25;

  // Auto-generated executive takeaway: a headline + the caveats that matter.
  const narrative = (() => {
    if (!c || !data) return null;
    const lines: { tone: "good" | "warn" | "info"; text: string }[] = [];
    lines.push({
      tone: servingStatus(c.pctServing) === "good" ? "good" : "info",
      text: `${pct(c.pctServing)} of ${num(c.totalMembers)} people in connect groups are serving on a team${
        c.pctServing < TARGETS.serving ? ` — below the ${pct(TARGETS.serving)} goal.` : "."
      }`,
    });
    if (data.atRisk.atRiskCount > 0) {
      const top = data.atRisk.topGroups[0];
      lines.push({
        tone: atRiskStatus(data.atRisk.atRiskPct) === "good" ? "good" : "warn",
        text: `${num(data.atRisk.atRiskCount)} of ${num(
          data.atRisk.trackedMembers
        )} tracked members are at risk (<40% attendance)${
          top ? `, concentrated in "${top.name}".` : "."
        }`,
      });
    }
    if (lowCoverage) {
      lines.push({
        tone: "warn",
        text: `Attendance reflects only ${pct(
          c.attendanceCoverage
        )} of groups logging attendance — treat the rate as directional, not definitive.`,
      });
    }
    if (signupSpike) {
      lines.push({
        tone: "warn",
        text: `The recent signup jump likely includes bulk-imported records — verify before reporting it as organic growth.`,
      });
    }
    return lines;
  })();

  const axis = light ? "#a8a29e" : "#52525b";
  const grid = light ? "rgba(0,0,0,0.06)" : "rgba(255,255,255,0.06)";
  const tip = {
    backgroundColor: light ? "#ffffff" : "#1c1b20",
    border: `1px solid ${light ? "rgba(0,0,0,0.10)" : "rgba(255,255,255,0.12)"}`,
    borderRadius: 12,
    color: light ? "#1c1917" : "#f5f5f4",
    fontSize: 12,
  };
  const tickStyle = { fontSize: 11, fill: axis };

  return (
    <main className={`app ${light ? "theme-light" : ""}`}>
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-7">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold">
              <span style={{ color: "var(--accent)" }}>Connect Groups</span>{" "}
              <span style={{ color: "var(--text)" }}>Dashboard</span>
            </h1>
            <p className="text-xs" style={{ color: "var(--muted)" }}>
              Connect Group Health Dashboard
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setLight((v) => !v)}
              className="field flex h-9 w-9 items-center justify-center text-sm"
              aria-label="Toggle theme"
            >
              {light ? "🌙" : "☀️"}
            </button>
            <div
              className="flex items-center gap-2 rounded-full px-3 py-1.5 text-xs"
              style={{ backgroundColor: "var(--panel)", border: "1px solid var(--border)" }}
            >
              <span
                className="dot"
                style={{ backgroundColor: data?.meta.stale ? AMBER : "var(--good)" }}
              />
              <span style={{ color: "var(--muted)" }}>
                {data?.meta.stale ? "Refreshing" : "Synced"}
              </span>
              <span className="hidden font-medium sm:inline" style={{ color: "var(--text)" }}>
                {data ? new Date(data.meta.builtAt).toLocaleString() : "—"}
              </span>
            </div>
          </div>
        </div>

        {/* Nav tabs */}
        <nav
          className="mt-6 flex items-center gap-6"
          style={{ borderBottom: "1px solid var(--border)" }}
        >
          {(["home", "overview", "applications", "attendance"] as const).map((v) => {
            const active = view === v;
            return (
              <button
                key={v}
                onClick={() => setView(v)}
                className="relative pb-3 text-sm font-semibold capitalize transition-colors"
                style={{
                  color: active ? "var(--text)" : "var(--muted)",
                  borderBottom: active
                    ? "2px solid var(--accent)"
                    : "2px solid transparent",
                  marginBottom: "-1px",
                }}
              >
                {v}
              </button>
            );
          })}
        </nav>

        {/* Home view */}
        {view === "home" && (
          <div className="mt-10">
            <p className="eyebrow">Overview</p>
            <h2
              className="mt-2 text-2xl font-bold tracking-tight sm:text-3xl"
              style={{ color: "var(--text)" }}
            >
              Welcome to the Connect Groups Dashboard
            </h2>
            <p className="mt-3 max-w-2xl text-sm" style={{ color: "var(--muted)" }}>
              Track signups, attendance, serving participation, and group health
              across every campus — sourced live from Planning Center. Open the
              Overview to explore the full breakdown.
            </p>

            {error && (
              <div
                className="mt-8 rounded-xl p-4"
                style={{
                  backgroundColor: "rgba(251,113,133,0.1)",
                  color: "var(--bad)",
                  border: "1px solid rgba(251,113,133,0.25)",
                }}
              >
                Error: {error}
              </div>
            )}
            {loading && !c && (
              <div className="mt-8 text-sm" style={{ color: "var(--muted)" }}>
                Loading from Planning Center…
              </div>
            )}

            {c && data && (
              <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                <button
                  onClick={() => setView("overview")}
                  className="panel p-6 text-left transition-transform hover:-translate-y-0.5"
                >
                  <p className="eyebrow">Groups &amp; Signups</p>
                  <div className="mt-4 flex items-end gap-4 sm:gap-6">
                    <div>
                      <div className="kpi-number text-3xl sm:text-4xl" style={{ color: "var(--text)" }}>
                        {num(c.totalMembers)}
                      </div>
                      <div className="mt-1 text-xs" style={{ color: "var(--muted)" }}>
                        people in {c.totalGroups} groups
                      </div>
                    </div>
                    <div>
                      <div className="kpi-number text-3xl sm:text-4xl" style={{ color: ACCENT_SOFT }}>
                        {num(c.signupsThisPeriod)}
                      </div>
                      <div className="mt-1 text-xs" style={{ color: "var(--muted)" }}>
                        signups ({gran})
                      </div>
                    </div>
                  </div>
                  <span
                    className="mt-5 inline-block text-sm font-semibold"
                    style={{ color: "var(--accent)" }}
                  >
                    Open Overview →
                  </span>
                </button>

                <button
                  onClick={() => setView("overview")}
                  className="panel p-6 text-left transition-transform hover:-translate-y-0.5"
                >
                  <p className="eyebrow">Engagement &amp; Serving</p>
                  <div className="mt-4 flex items-end gap-4 sm:gap-6">
                    <div>
                      <div className="kpi-number text-3xl sm:text-4xl" style={{ color: "var(--text)" }}>
                        {pct(c.attendanceRate)}
                      </div>
                      <div className="mt-1 text-xs" style={{ color: "var(--muted)" }}>
                        attendance rate
                      </div>
                    </div>
                    <div>
                      <div className="kpi-number text-3xl sm:text-4xl" style={{ color: ACCENT_SOFT }}>
                        {pct(c.pctServing)}
                      </div>
                      <div className="mt-1 text-xs" style={{ color: "var(--muted)" }}>
                        serving (90d)
                      </div>
                    </div>
                  </div>
                  <span
                    className="mt-5 inline-block text-sm font-semibold"
                    style={{ color: "var(--accent)" }}
                  >
                    Open Overview →
                  </span>
                </button>

                <button
                  onClick={() => setView("applications")}
                  className="panel p-6 text-left transition-transform hover:-translate-y-0.5"
                >
                  <p className="eyebrow">Applications</p>
                  <div className="mt-4 flex items-end gap-4 sm:gap-6">
                    <div>
                      <div className="kpi-number text-3xl sm:text-4xl" style={{ color: "var(--text)" }}>
                        {num(data.applications.pendingTotal)}
                      </div>
                      <div className="mt-1 text-xs" style={{ color: "var(--muted)" }}>
                        pending ({num(data.applications.pendingToday)} today)
                      </div>
                    </div>
                    <div>
                      <div className="kpi-number text-3xl sm:text-4xl" style={{ color: ACCENT_SOFT }}>
                        {fmtHours(data.applications.avgAcceptanceHours)}
                      </div>
                      <div className="mt-1 text-xs" style={{ color: "var(--muted)" }}>
                        avg to accept
                      </div>
                    </div>
                  </div>
                  <span
                    className="mt-5 inline-block text-sm font-semibold"
                    style={{ color: "var(--accent)" }}
                  >
                    Open Applications →
                  </span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Filter bar */}
        {view === "overview" && (
        <>
        <div className="mt-7 flex flex-wrap items-center gap-3">
          <span className="eyebrow mr-1">Filter by</span>
          <div className="relative">
            <select
              value={campus}
              onChange={(e) => setCampus(e.target.value as any)}
              className="field appearance-none py-2 pl-3 pr-9 text-sm font-medium focus:outline-none"
            >
              {CAMPUSES.map((cmp) => (
                <option key={cmp} value={cmp}>
                  {cmp === "all" ? "All campuses" : cmp}
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs" style={{ color: "var(--muted)" }}>▾</span>
          </div>
          <div className="relative">
            <select
              value={gran}
              onChange={(e) => setGran(e.target.value as any)}
              className="field appearance-none py-2 pl-3 pr-9 text-sm font-medium capitalize focus:outline-none"
            >
              {GRANS.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs" style={{ color: "var(--muted)" }}>▾</span>
          </div>
          <div className="field flex items-center gap-2 px-3 py-1.5">
            <input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="bg-transparent text-sm focus:outline-none"
              style={{ color: "var(--text)", colorScheme: light ? "light" : "dark" }}
              aria-label="From date"
            />
            <span style={{ color: "var(--muted-2)" }}>–</span>
            <input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="bg-transparent text-sm focus:outline-none"
              style={{ color: "var(--text)", colorScheme: light ? "light" : "dark" }}
              aria-label="To date"
            />
            {(from || to) && (
              <button
                onClick={() => {
                  setFrom("");
                  setTo("");
                }}
                className="text-sm"
                style={{ color: "var(--muted)" }}
                aria-label="Clear date range"
              >
                ✕
              </button>
            )}
          </div>
        </div>

        {loading && (
          <div className="mt-10 text-center" style={{ color: "var(--muted)" }}>
            Loading from Planning Center… first load can take a moment while the cache warms.
          </div>
        )}
        {error && (
          <div
            className="mt-10 rounded-xl p-4"
            style={{ backgroundColor: "rgba(251,113,133,0.1)", color: "var(--bad)", border: "1px solid rgba(251,113,133,0.25)" }}
          >
            Error: {error}
          </div>
        )}

        {c && data && (
          <>
            {/* Executive takeaway */}
            {narrative && narrative.length > 0 && (
              <div
                className="panel mt-6 p-5"
                style={{ borderLeft: "3px solid var(--accent)" }}
              >
                <p className="eyebrow mb-3">Executive summary</p>
                <ul className="space-y-2">
                  {narrative.map((l, i) => (
                    <li key={i} className="flex items-start gap-2.5 text-sm" style={{ color: "var(--text)" }}>
                      <span
                        className="mt-1.5 inline-block h-2 w-2 shrink-0 rounded-full"
                        style={{
                          backgroundColor:
                            l.tone === "good" ? STATUS.good : l.tone === "warn" ? STATUS.warn : ACCENT,
                        }}
                      />
                      <span>{l.text}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* KPI cards */}
            <div className="mt-6 grid grid-cols-2 gap-3 sm:gap-4 sm:grid-cols-3 lg:grid-cols-5">
              <Kpi
                label="People in groups"
                value={num(c.totalMembers)}
                sub={`${c.totalGroups} groups`}
                primary
              />
              <Kpi
                label={`Signups (${gran})`}
                value={num(c.signupsThisPeriod)}
                dot={ACCENT}
                delta={signupSpike ? undefined : c.signupsDeltaPct}
                sub="vs prior period"
                caution={signupSpike ? "Likely bulk-import spike" : undefined}
              />
              <Kpi
                label="Attendance"
                value={pct(c.attendanceRate)}
                status={attendanceStatus(c.attendanceRate, c.attendanceCoverage)}
                delta={lowCoverage ? undefined : c.attendanceDeltaPct}
                sub={`Target ${pct(TARGETS.attendance)}`}
                caution={lowCoverage ? `Only ${pct(c.attendanceCoverage)} of groups reporting` : undefined}
              />
              <Kpi
                label="% Serving (90d)"
                value={pct(c.pctServing)}
                status={servingStatus(c.pctServing)}
                sub={`${num(c.servingCount)} of ${num(c.totalMembers)}`}
                target={`Target ${pct(TARGETS.serving)}`}
              />
              <Kpi
                label="Avg group size"
                value={c.avgGroupSize.toFixed(1)}
                status={groupSizeStatus(c.avgGroupSize)}
                sub={`${data.leaders.membersPerLeader.toFixed(1)} / leader`}
                target={`Healthy ${TARGETS.groupSizeMin}–${TARGETS.groupSizeMax}`}
              />
            </div>

            {/* At-risk + serving */}
            <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div className="lg:col-span-2">
                <Panel title="At-risk members" hint="< 40% attendance">
                  <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
                    <div className="flex flex-col items-center justify-center sm:w-40 sm:shrink-0">
                      <div
                        className="text-5xl font-bold"
                        style={{ color: STATUS[atRiskStatus(data.atRisk.atRiskPct)] }}
                      >
                        {num(data.atRisk.atRiskCount)}
                      </div>
                      <div className="mt-1 text-sm" style={{ color: "var(--muted)" }}>
                        of {num(data.atRisk.trackedMembers)} tracked
                      </div>
                      <div
                        className="mt-1 text-sm font-semibold"
                        style={{ color: STATUS[atRiskStatus(data.atRisk.atRiskPct)] }}
                      >
                        {pct(data.atRisk.atRiskPct)} at risk
                      </div>
                    </div>
                    <div className="flex-1">
                      <div className="eyebrow mb-2">Where to focus</div>
                      {data.atRisk.topGroups.length > 0 ? (
                        <ul className="space-y-2">
                          {data.atRisk.topGroups.map((g) => (
                            <li key={g.groupId} className="flex items-center gap-3 text-sm">
                              <span className="flex-1 truncate" style={{ color: "var(--text)" }}>
                                {g.name}
                              </span>
                              <div
                                className="hidden h-1.5 w-24 overflow-hidden rounded-full sm:block"
                                style={{ backgroundColor: "var(--panel-2)" }}
                              >
                                <div
                                  className="h-full rounded-full"
                                  style={{
                                    width: `${(g.atRisk / g.tracked) * 100}%`,
                                    backgroundColor: "var(--bad)",
                                  }}
                                />
                              </div>
                              <span className="w-12 shrink-0 text-right font-semibold" style={{ color: "var(--bad)" }}>
                                {g.atRisk}
                                <span style={{ color: "var(--muted-2)" }}>/{g.tracked}</span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <div className="text-sm" style={{ color: "var(--muted)" }}>
                          No at-risk members in the selected range.
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="mt-4 text-xs" style={{ color: "var(--muted-2)" }}>
                    Attended fewer than 40% of their group&apos;s logged gatherings (min 2).
                    {lowCoverage && " Counts limited by attendance-logging coverage."}
                  </div>
                </Panel>
              </div>

              <Panel title="% Serving on a team" hint="last 90 days">
                <ResponsiveContainer width="100%" height={250}>
                  <PieChart>
                    <Pie
                      data={[
                        { name: "Serving", value: c.servingCount },
                        { name: "Not serving", value: Math.max(c.totalMembers - c.servingCount, 0) },
                      ]}
                      dataKey="value"
                      innerRadius={65}
                      outerRadius={95}
                      startAngle={90}
                      endAngle={-270}
                      stroke="none"
                    >
                      <Cell fill={ACCENT} />
                      <Cell fill={light ? "#fed7aa" : ACCENT_PALE} />
                    </Pie>
                    <Tooltip contentStyle={tip} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="text-center text-2xl font-bold" style={{ color: ACCENT_SOFT }}>
                  {pct(c.pctServing)}
                </div>
              </Panel>
            </div>

            {/* Attendance + size */}
            <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div className="lg:col-span-2">
                <Panel title="Connect group attendance %" hint={`by ${gran}`}>
                  <ResponsiveContainer width="100%" height={260}>
                    <AreaChart data={data.attendanceTrend}>
                      <defs>
                        <linearGradient id="att" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={ACCENT} stopOpacity={0.45} />
                          <stop offset="100%" stopColor={ACCENT} stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke={grid} vertical={false} />
                      <XAxis dataKey="bucket" tick={tickStyle} stroke={axis} />
                      <YAxis tickFormatter={(v) => `${Math.round(v * 100)}%`} domain={[0, 1]} tick={tickStyle} stroke={axis} />
                      <Tooltip contentStyle={tip} formatter={(v: number) => pct(v)} />
                      <Area type="monotone" dataKey="rate" name="Attendance" stroke={ACCENT} strokeWidth={2} fill="url(#att)" />
                      {(() => {
                        const peak = data.attendanceTrend.reduce(
                          (best, p) => (p.rate > best.rate ? p : best),
                          data.attendanceTrend[0]
                        );
                        if (!peak) return null;
                        return (
                          <ReferenceDot
                            x={peak.bucket}
                            y={peak.rate}
                            r={5}
                            fill={ACCENT}
                            stroke={light ? "#ffffff" : "#0a0a0b"}
                            strokeWidth={2}
                            label={{
                              value: pct(peak.rate),
                              position: "top",
                              fill: ACCENT,
                              fontSize: 12,
                              fontWeight: 700,
                            }}
                          />
                        );
                      })()}
                    </AreaChart>
                  </ResponsiveContainer>
                </Panel>
              </div>

              <Panel title="Group health (size)">
                <ResponsiveContainer width="100%" height={260}>
                  <BarChart data={data.sizeBuckets} layout="vertical" margin={{ left: 20 }}>
                    <defs>
                      <linearGradient id="barH" x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stopColor={ACCENT_SOFT} stopOpacity={0.35} />
                        <stop offset="100%" stopColor={ACCENT} stopOpacity={1} />
                      </linearGradient>
                    </defs>
                    <XAxis type="number" tick={tickStyle} stroke={axis} />
                    <YAxis type="category" dataKey="label" width={95} tick={tickStyle} stroke={axis} />
                    <Tooltip contentStyle={tip} cursor={{ fill: "rgba(249,115,22,0.08)" }} />
                    <Bar dataKey="count" fill="url(#barH)" radius={[0, 3, 3, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </Panel>
            </div>

            {/* Signups + funnel */}
            <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div className="lg:col-span-2">
                <Panel title="Signup trend & cumulative" hint={`by ${gran}`}>
                  <ResponsiveContainer width="100%" height={300}>
                    <ComposedChart data={data.trend}>
                      <defs>
                        <linearGradient id="barV" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={ACCENT} stopOpacity={1} />
                          <stop offset="100%" stopColor={ACCENT_SOFT} stopOpacity={0.35} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke={grid} vertical={false} />
                      <XAxis dataKey="bucket" tick={tickStyle} stroke={axis} />
                      <YAxis yAxisId="l" tick={tickStyle} stroke={axis} />
                      <YAxis yAxisId="r" orientation="right" tick={tickStyle} stroke={axis} />
                      <Tooltip contentStyle={tip} cursor={{ fill: "rgba(249,115,22,0.08)" }} />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Bar yAxisId="l" dataKey="signups" name="Signups" fill="url(#barV)" radius={[3, 3, 0, 0]} />
                      <Line yAxisId="r" type="monotone" dataKey="cumulative" name="Cumulative" stroke={AMBER} strokeWidth={2} dot={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                  {signupSpike && (
                    <div className="mt-1 text-center text-xs" style={{ color: AMBER }}>
                      ⚠ Spikes likely reflect bulk imports in join dates, not organic signups.
                    </div>
                  )}
                </Panel>
              </div>

              <Panel title="Assimilation funnel" hint="group → serving">
                <div className="flex flex-col gap-4 py-2">
                  {data.funnel.map((f, i) => (
                    <div key={f.stage}>
                      <div className="flex items-baseline justify-between">
                        <span className="text-sm" style={{ color: "var(--muted)" }}>
                          {f.stage}
                        </span>
                        <span
                          className="kpi-number text-2xl"
                          style={{ color: i === 0 ? "var(--text)" : ACCENT_SOFT }}
                        >
                          {num(f.value)}
                        </span>
                      </div>
                      <div
                        className="mt-1.5 h-2.5 w-full overflow-hidden rounded-full"
                        style={{ backgroundColor: "var(--panel-2)" }}
                      >
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${Math.max(f.pctOfTop * 100, 2)}%`,
                            background: `linear-gradient(90deg, ${ACCENT}, ${ACCENT_SOFT})`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                  <div
                    className="mt-1 rounded-xl p-3 text-center"
                    style={{ backgroundColor: "rgba(249,115,22,0.1)" }}
                  >
                    <div className="text-2xl font-bold" style={{ color: ACCENT_SOFT }}>
                      {pct(c.pctServing)}
                    </div>
                    <div className="text-xs" style={{ color: "var(--muted)" }}>
                      convert from group → serving
                    </div>
                  </div>
                </div>
              </Panel>
            </div>

            <div className="mt-6 text-center text-xs" style={{ color: "var(--muted-2)" }}>
              Data from Planning Center · built {new Date(data.meta.builtAt).toLocaleString()}
            </div>
          </>
        )}
        </>
        )}

        {/* Applications view */}
        {view === "applications" && (
        <>
        <div className="mt-7 flex flex-wrap items-center gap-3">
          <span className="eyebrow mr-1">Filter by</span>
          <div className="relative">
            <select
              value={campus}
              onChange={(e) => setCampus(e.target.value as any)}
              className="field appearance-none py-2 pl-3 pr-9 text-sm font-medium focus:outline-none"
            >
              {CAMPUSES.map((cmp) => (
                <option key={cmp} value={cmp}>
                  {cmp === "all" ? "All campuses" : cmp}
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs" style={{ color: "var(--muted)" }}>▾</span>
          </div>
        </div>

        {loading && (
          <div className="mt-10 text-center" style={{ color: "var(--muted)" }}>
            Loading from Planning Center… first load can take a moment while the cache warms.
          </div>
        )}
        {error && (
          <div
            className="mt-10 rounded-xl p-4"
            style={{ backgroundColor: "rgba(251,113,133,0.1)", color: "var(--bad)", border: "1px solid rgba(251,113,133,0.25)" }}
          >
            Error: {error}
          </div>
        )}

        {data && (() => {
          const a = data.applications;
          const accStatus =
            a.avgAcceptanceHours === null
              ? undefined
              : acceptanceSpeedStatus(a.avgAcceptanceHours, a.expectedAcceptanceHours);
          return (
            <>
              {/* Pending count + acceptance-speed gauge */}
              <div className="mt-6 grid grid-cols-1 gap-3 sm:gap-4 lg:grid-cols-2">
                <Kpi
                  label="Pending applications"
                  value={num(a.pendingTotal)}
                  sub={`${a.pendingToday} received today`}
                  primary
                />
                <Panel title="Avg time to acceptance" hint="apply → accepted">
                  <Gauge
                    hours={a.avgAcceptanceHours}
                    target={a.expectedAcceptanceHours}
                    within24hPct={a.within24hPct}
                    sampleSize={a.acceptanceSampleSize}
                    status={accStatus}
                  />
                </Panel>
              </div>

              {/* Pending sign-ups table */}
              <div className="mt-4">
                <Panel title="Connect groups with pending sign-ups" hint="longest waiting first">
                  {a.pending.length === 0 ? (
                    <div className="py-8 text-center text-sm" style={{ color: "var(--muted)" }}>
                      No pending applications{campus !== "all" ? ` for ${campus}` : ""}.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left" style={{ borderBottom: "1px solid var(--border)" }}>
                            <th className="pb-2 pr-4 font-semibold" style={{ color: "var(--muted-2)" }}>Person waiting</th>
                            <th className="pb-2 pr-4 font-semibold" style={{ color: "var(--muted-2)" }}>Connect group</th>
                            <th className="pb-2 pr-4 font-semibold" style={{ color: "var(--muted-2)" }}>Waiting</th>
                            <th className="pb-2 font-semibold" style={{ color: "var(--muted-2)" }}>Leader(s)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {a.pending.map((p, i) => {
                            const days = Math.floor((Date.now() - Date.parse(p.appliedAt)) / 86400000);
                            const stale = days >= 14;
                            return (
                              <tr key={i} style={{ borderBottom: "1px solid var(--border)" }}>
                                <td className="py-2.5 pr-4 font-medium" style={{ color: "var(--text)" }}>
                                  {p.personName}
                                </td>
                                <td className="py-2.5 pr-4" style={{ color: "var(--muted)" }}>
                                  {p.groupName}
                                  {campus === "all" && p.campus ? (
                                    <span style={{ color: "var(--muted-2)" }}> · {p.campus}</span>
                                  ) : null}
                                </td>
                                <td
                                  className="py-2.5 pr-4 whitespace-nowrap font-medium"
                                  style={{ color: stale ? STATUS.warn : "var(--text)" }}
                                >
                                  {stale ? "⚠ " : ""}
                                  {waitingSince(p.appliedAt)}
                                </td>
                                <td className="py-2.5" style={{ color: "var(--muted)" }}>
                                  {p.leaders.length ? p.leaders.join(", ") : "—"}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Panel>
              </div>

              <div className="mt-6 text-center text-xs" style={{ color: "var(--muted-2)" }}>
                Data from Planning Center · built {new Date(data.meta.builtAt).toLocaleString()}
              </div>
            </>
          );
        })()}
        </>
        )}

        {/* Attendance view */}
        {view === "attendance" && (
        <>
        <div className="mt-7 flex flex-wrap items-center gap-3">
          <span className="eyebrow mr-1">Filter by</span>
          <div className="relative">
            <select
              value={campus}
              onChange={(e) => setCampus(e.target.value as any)}
              className="field appearance-none py-2 pl-3 pr-9 text-sm font-medium focus:outline-none"
            >
              {CAMPUSES.map((cmp) => (
                <option key={cmp} value={cmp}>
                  {cmp === "all" ? "All campuses" : cmp}
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs" style={{ color: "var(--muted)" }}>▾</span>
          </div>
        </div>

        {loading && (
          <div className="mt-10 text-center" style={{ color: "var(--muted)" }}>
            Loading from Planning Center… first load can take a moment while the cache warms.
          </div>
        )}
        {error && (
          <div
            className="mt-10 rounded-xl p-4"
            style={{ backgroundColor: "rgba(251,113,133,0.1)", color: "var(--bad)", border: "1px solid rgba(251,113,133,0.25)" }}
          >
            Error: {error}
          </div>
        )}

        {data && (() => {
          const na = data.neverAttended;
          return (
            <>
              <div className="mt-6 grid grid-cols-1 gap-3 sm:gap-4 lg:grid-cols-3">
                <Kpi
                  label="Never attended"
                  value={num(na.total)}
                  sub="unique people, no recorded attendance"
                  primary
                />
                <Kpi
                  label="Groups affected"
                  value={num(na.byGroup.length)}
                  dot={ACCENT}
                  sub={`of ${num(data.cards.totalGroups)} groups`}
                />
                <Kpi
                  label="People in groups"
                  value={num(data.cards.totalMembers)}
                  sub={`${pct(data.cards.totalMembers ? na.total / data.cards.totalMembers : 0)} never attended`}
                />
              </div>

              {lowCoverage && (
                <div
                  className="mt-4 inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs"
                  style={{ backgroundColor: "rgba(251,191,36,0.12)", color: AMBER }}
                >
                  ⚠ Only {pct(data.cards.attendanceCoverage)} of groups log attendance, so
                  this likely overstates non-attendance.
                </div>
              )}

              <div className="mt-4">
                <Panel title="Never attended by connect group" hint="most non-attenders first">
                  {na.byGroup.length === 0 ? (
                    <div className="py-8 text-center text-sm" style={{ color: "var(--muted)" }}>
                      Everyone has a recorded attendance{campus !== "all" ? ` in ${campus}` : ""}.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left" style={{ borderBottom: "1px solid var(--border)" }}>
                            <th className="pb-2 pr-4 font-semibold" style={{ color: "var(--muted-2)" }}>Connect group</th>
                            <th className="pb-2 pr-4 font-semibold" style={{ color: "var(--muted-2)" }}>Never attended</th>
                            <th className="pb-2 font-semibold" style={{ color: "var(--muted-2)" }}>Leader(s)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {na.byGroup.map((g) => (
                            <tr key={g.groupId} style={{ borderBottom: "1px solid var(--border)" }}>
                              <td className="py-2.5 pr-4 font-medium" style={{ color: "var(--text)" }}>
                                {g.groupName}
                                {campus === "all" && g.campus ? (
                                  <span style={{ color: "var(--muted-2)" }}> · {g.campus}</span>
                                ) : null}
                              </td>
                              <td className="py-2.5 pr-4 font-semibold" style={{ color: ACCENT_SOFT }}>
                                {num(g.count)}
                              </td>
                              <td className="py-2.5" style={{ color: "var(--muted)" }}>
                                {g.leaders.length ? g.leaders.join(", ") : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Panel>
              </div>

              <div className="mt-6 text-center text-xs" style={{ color: "var(--muted-2)" }}>
                Data from Planning Center · built {new Date(data.meta.builtAt).toLocaleString()}
              </div>
            </>
          );
        })()}
        </>
        )}
      </div>
    </main>
  );
}
