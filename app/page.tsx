"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, Copy, ExternalLink, Moon, Play, Sun, X } from "lucide-react";

interface MetaPayload {
  version: string;
  source: string;
  last_synced_at: string | null;
  datasets: {
    routes: number;
    stops: number;
    aggregated: number;
    route_numbers: number | null;
  };
}

interface HealthPayload {
  status: "ok" | "down";
  latency_ms?: number;
}

interface LiveVehicle {
  vehicle_no: string;
  route_name: string | null;
  next_stop_name: string | null;
  halted: boolean;
  age_seconds: number;
  latitude: number;
  longitude: number;
}

interface LiveResponse {
  routeId: string;
  count: number;
  vehicles: LiveVehicle[];
  fetched_at: string;
}

interface EndpointDef {
  method: "GET";
  path: string;
  sample: string;
  description: string;
}

const ENDPOINTS: { title: string; items: EndpointDef[] }[] = [
  {
    title: "Real-time & Search",
    items: [
      {
        method: "GET",
        path: "/api/bmtc/live",
        sample: "/api/bmtc/live?routeId=KIA-8",
        description: "Live bus positions, bearing, next stop, and freshness for any route.",
      },
      {
        method: "GET",
        path: "/api/bmtc/eta",
        sample: "/api/bmtc/eta?stopId=ZL5yEBlN&routeId=V-335E",
        description: "Live arrival ETAs (seconds and distance) for a stop and route.",
      },
      {
        method: "GET",
        path: "/api/bmtc/search",
        sample: "/api/bmtc/search?q=500&limit=5",
        description: "Indexed prefix search across routes and stops with Kannada names.",
      },
      {
        method: "GET",
        path: "/api/bmtc/nearby",
        sample: "/api/bmtc/nearby?lat=12.9716&lng=77.5946&radius=600&limit=5",
        description: "Nearest stops sorted by spherical distance in meters.",
      },
    ],
  },
  {
    title: "GeoJSON Datasets",
    items: [
      {
        method: "GET",
        path: "/api/bmtc/routes",
        sample: "/api/bmtc/routes?routeId=500-D&simplify=0.0005",
        description: "Road-snapped route LineStrings with service category and RDP simplification.",
      },
      {
        method: "GET",
        path: "/api/bmtc/stops",
        sample: "/api/bmtc/stops?routeId=KIA-8",
        description: "Individual stop platforms with route lists and Kannada translations.",
      },
      {
        method: "GET",
        path: "/api/bmtc/aggregated",
        sample: "/api/bmtc/aggregated?routeId=258-C",
        description: "Stops grouped by name with merged route lists and centroid points.",
      },
    ],
  },
  {
    title: "System",
    items: [
      {
        method: "GET",
        path: "/api/meta",
        sample: "/api/meta",
        description: "Dataset counts, upstream source, sync timestamp, and capabilities.",
      },
      {
        method: "GET",
        path: "/api/health",
        sample: "/api/health",
        description: "Database connectivity check and query latency.",
      },
    ],
  },
];

const PARAMS = [
  { name: "routeId", type: "string", desc: "Flexible route match (e.g. 258-C, 500D, KIA-8, V-335E)." },
  { name: "bbox", type: "string", desc: "Bounding box filter: minLng,minLat,maxLng,maxLat." },
  { name: "simplify", type: "number", desc: "Ramer-Douglas-Peucker tolerance for route geometries (e.g. 0.0005)." },
  { name: "service", type: "string", desc: "Filter routes by category: OD, VJ, VVJ, EXP." },
  { name: "includeStops", type: "boolean", desc: "Include ordered stop_list and stop_ids on /routes." },
  { name: "format", type: "string", desc: "Set format=geojson on /live to receive map-ready Features." },
  { name: "maxAge", type: "number", desc: "Exclude live vehicles older than N seconds (default 300)." },
  { name: "limit", type: "number", desc: "Bounded result limit for static and search queries." },
];

function formatRelativeTime(iso: string | null): string {
  if (!iso) return "—";
  const diffSec = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  return `${Math.round(diffHr / 24)}d ago`;
}

function formatAge(sec: number): string {
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

export default function Home() {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [meta, setMeta] = useState<MetaPayload | null>(null);
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [previewStatus, setPreviewStatus] = useState<number | null>(null);
  const [previewMs, setPreviewMs] = useState<number | null>(null);
  const [previewCache, setPreviewCache] = useState<string | null>(null);
  const [previewBody, setPreviewBody] = useState<string>("");
  const [previewLoading, setPreviewLoading] = useState(false);

  const [routeInput, setRouteInput] = useState("KIA-8");
  const [liveData, setLiveData] = useState<LiveResponse | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveMs, setLiveMs] = useState<number | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [showLiveJson, setShowLiveJson] = useState(false);

  useEffect(() => {
    const current = document.documentElement.dataset.theme;
    setTheme(current === "dark" ? "dark" : "light");

    fetch("/api/meta")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => data && setMeta(data))
      .catch(() => {});

    fetch("/api/health")
      .then((r) => r.json())
      .then((data) => setHealth(data))
      .catch(() => setHealth({ status: "down" }));
  }, []);

  const toggleTheme = () => {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("theme", next);
    } catch {}
  };

  const copyUrl = async (sample: string) => {
    const full = `${window.location.origin}${sample}`;
    try {
      await navigator.clipboard.writeText(full);
      setCopiedPath(sample);
      setTimeout(() => setCopiedPath((prev) => (prev === sample ? null : prev)), 1500);
    } catch {}
  };

  const runPreview = async (sample: string) => {
    if (previewPath === sample && !previewLoading) {
      setPreviewPath(null);
      return;
    }
    setPreviewPath(sample);
    setPreviewLoading(true);
    setPreviewBody("");
    setPreviewStatus(null);
    setPreviewMs(null);
    setPreviewCache(null);

    const t0 = performance.now();
    try {
      const res = await fetch(sample);
      const data = await res.json();
      setPreviewMs(Math.round(performance.now() - t0));
      setPreviewStatus(res.status);
      setPreviewCache(res.headers.get("X-Cache"));
      const formatted = JSON.stringify(data, null, 2);
      setPreviewBody(
        formatted.length > 6000
          ? `${formatted.slice(0, 6000)}\n… (truncated preview)`
          : formatted
      );
    } catch (err) {
      setPreviewMs(Math.round(performance.now() - t0));
      setPreviewStatus(0);
      setPreviewBody(err instanceof Error ? err.message : "Request failed");
    } finally {
      setPreviewLoading(false);
    }
  };

  const fetchLive = useCallback(async (route: string) => {
    const clean = route.trim();
    if (!clean) return;
    setLiveLoading(true);
    setLiveError(null);
    const t0 = performance.now();
    try {
      const res = await fetch(`/api/bmtc/live?routeId=${encodeURIComponent(clean)}`);
      const data = await res.json();
      setLiveMs(Math.round(performance.now() - t0));
      if (!res.ok) {
        setLiveError(data.error || "Failed to fetch live buses");
        setLiveData(null);
      } else {
        setLiveData(data as LiveResponse);
      }
    } catch {
      setLiveError("Network error while fetching live vehicles");
      setLiveData(null);
    } finally {
      setLiveLoading(false);
    }
  }, []);

  const handleLiveSubmit = (e: FormEvent) => {
    e.preventDefault();
    void fetchLive(routeInput);
  };

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand">
          <span>Open BMTC API</span>
          <span className="versionTag">{meta?.version ?? "v2"}</span>
        </div>

        <div className="topbarRight">
          <div className="statusPill" title="Database health">
            <span
              className={`statusDot ${
                health?.status === "ok"
                  ? "ok"
                  : health?.status === "down"
                    ? "down"
                    : ""
              }`}
            />
            <span>
              {health?.status === "ok"
                ? `Online · ${health.latency_ms ?? 0}ms`
                : health?.status === "down"
                  ? "Degraded"
                  : "Checking"}
            </span>
          </div>

          <button
            type="button"
            className="iconBtn"
            onClick={toggleTheme}
            aria-label="Toggle color theme"
          >
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </div>
      </header>

      <section className="hero">
        <h1 className="heroTitle">
          Fast, real-time GeoJSON API for Bengaluru buses.
        </h1>
        <p className="heroSub">
          Served directly from BMTC 2.0 upstream with indexed spatial queries,
          Kannada stop names, live vehicle positions, and arrival ETAs.
        </p>
      </section>

      <section className="statsGrid" aria-label="Dataset summary">
        <div className="statCell">
          <div className="statLabel">Routes</div>
          <div className="statValue">
            {meta ? meta.datasets.routes.toLocaleString() : "—"}
          </div>
        </div>
        <div className="statCell">
          <div className="statLabel">Stops</div>
          <div className="statValue">
            {meta ? meta.datasets.stops.toLocaleString() : "—"}
          </div>
        </div>
        <div className="statCell">
          <div className="statLabel">Hubs</div>
          <div className="statValue">
            {meta ? meta.datasets.aggregated.toLocaleString() : "—"}
          </div>
        </div>
        <div className="statCell">
          <div className="statLabel">Synced</div>
          <div className="statValue">
            {meta ? formatRelativeTime(meta.last_synced_at) : "—"}
          </div>
        </div>
      </section>

      <section className="section">
        <div className="sectionHeader">
          <h2 className="sectionTitle">Live tracker</h2>
          <span className="sectionMeta">
            Queries /api/bmtc/live in real time
          </span>
        </div>

        <div className="liveCard">
          <form className="liveForm" onSubmit={handleLiveSubmit}>
            <input
              type="text"
              className="liveInput"
              value={routeInput}
              onChange={(e) => setRouteInput(e.target.value)}
              placeholder="Route number (e.g. KIA-8, 500-D)"
              aria-label="Route number"
            />
            <button type="submit" className="primaryBtn" disabled={liveLoading}>
              {liveLoading ? "Loading…" : "Track"}
            </button>
          </form>

          <div className="chipRow">
            <span className="chipLabel">Try:</span>
            {["KIA-8", "KIA-7A", "500-D", "V-335E"].map((r) => (
              <button
                key={r}
                type="button"
                className="chip"
                onClick={() => {
                  setRouteInput(r);
                  void fetchLive(r);
                }}
              >
                {r}
              </button>
            ))}
          </div>

          <div className="liveBody">
            {liveError ? (
              <div className="emptyState">{liveError}</div>
            ) : !liveData ? (
              <div className="emptyState">
                Enter a route number or pick one above to inspect active buses.
              </div>
            ) : (
              <>
                <div className="liveSummary">
                  <span>
                    {liveData.count} active vehicle
                    {liveData.count === 1 ? "" : "s"} on {liveData.routeId}
                    {liveMs !== null ? ` · ${liveMs}ms` : ""}
                  </span>
                  <button
                    type="button"
                    className="ghostBtn"
                    onClick={() => setShowLiveJson((v) => !v)}
                  >
                    {showLiveJson ? "Table" : "JSON"}
                  </button>
                </div>

                {liveData.count === 0 ? (
                  <div className="emptyState">
                    No active buses reported within the last 5 minutes.
                  </div>
                ) : showLiveJson ? (
                  <pre className="previewPre">
                    {JSON.stringify(liveData, null, 2)}
                  </pre>
                ) : (
                  <table className="vehicleTable">
                    <thead>
                      <tr>
                        <th>Vehicle</th>
                        <th>Route</th>
                        <th>Next stop</th>
                        <th>Updated</th>
                      </tr>
                    </thead>
                    <tbody>
                      {liveData.vehicles.slice(0, 10).map((v) => (
                        <tr key={v.vehicle_no}>
                          <td className="mono">{v.vehicle_no}</td>
                          <td className="mono">{v.route_name ?? "—"}</td>
                          <td>
                            {v.next_stop_name ?? "—"}
                            {v.halted ? " (halted)" : ""}
                          </td>
                          <td>{formatAge(v.age_seconds)} ago</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )}
          </div>
        </div>
      </section>

      <section className="section">
        <div className="sectionHeader">
          <h2 className="sectionTitle">Endpoints</h2>
          <span className="sectionMeta">CORS enabled · JSON / GeoJSON</span>
        </div>

        <div className="endpointList">
          {ENDPOINTS.map((group) => (
            <div key={group.title} className="endpointGroup">
              {group.items.map((ep) => {
                const isOpen = previewPath === ep.sample;
                return (
                  <div key={ep.path} className="endpointRow">
                    <div className="endpointMain">
                      <div className="endpointLeft">
                        <span className="methodBadge">{ep.method}</span>
                        <span className="endpointPath">{ep.path}</span>
                      </div>

                      <div className="endpointActions">
                        <button
                          type="button"
                          className="ghostBtn"
                          onClick={() => void runPreview(ep.sample)}
                        >
                          {isOpen ? <X size={12} /> : <Play size={12} />}
                          <span>{isOpen ? "Close" : "Try"}</span>
                        </button>
                        <button
                          type="button"
                          className="ghostBtn"
                          onClick={() => void copyUrl(ep.sample)}
                          aria-label={`Copy ${ep.path}`}
                        >
                          {copiedPath === ep.sample ? (
                            <Check size={12} />
                          ) : (
                            <Copy size={12} />
                          )}
                        </button>
                        <a
                          href={ep.sample}
                          target="_blank"
                          rel="noreferrer"
                          className="ghostBtn"
                          aria-label={`Open ${ep.path}`}
                        >
                          <ExternalLink size={12} />
                        </a>
                      </div>
                    </div>

                    <p className="endpointDesc">{ep.description}</p>

                    {isOpen && (
                      <div className="previewBox">
                        <div className="previewBar">
                          <div className="previewBarLeft">
                            <span>GET {ep.sample}</span>
                          </div>
                          <span>
                            {previewLoading
                              ? "Loading…"
                              : [
                                  previewStatus ? `${previewStatus}` : null,
                                  previewMs !== null ? `${previewMs}ms` : null,
                                  previewCache ? `cache:${previewCache}` : null,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                          </span>
                        </div>
                        <pre className="previewPre">
                          {previewLoading ? "Fetching…" : previewBody}
                        </pre>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </section>

      <section className="section">
        <div className="sectionHeader">
          <h2 className="sectionTitle">Query parameters</h2>
        </div>

        <div className="tableWrap">
          <table className="paramsTable">
            <thead>
              <tr>
                <th>Parameter</th>
                <th>Type</th>
                <th>Description</th>
              </tr>
            </thead>
            <tbody>
              {PARAMS.map((p) => (
                <tr key={p.name}>
                  <td>
                    <code>{p.name}</code>
                  </td>
                  <td className="mono" style={{ fontSize: 12 }}>
                    {p.type}
                  </td>
                  <td>{p.desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <footer className="footer">
        <span>Open BMTC API · Jagath Sajjan · Official BMTC 2.0 upstream</span>
        <div className="footerLinks">
          <a href="/api/meta" target="_blank" rel="noreferrer">
            meta
          </a>
          <a href="/api/health" target="_blank" rel="noreferrer">
            health
          </a>
          <a
            href="https://github.com/jagath-sajjan/OPENBMTC"
            target="_blank"
            rel="noreferrer"
          >
            OPENBMTC
          </a>
        </div>
      </footer>
    </main>
  );
}
