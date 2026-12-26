const DEFAULT_SOCKET_BASE = "https://crtslb.chalo.com/products/live/partitions/0/";
const UPSTREAM_BASE = (
  process.env.BMTC_UPSTREAM_BASE || "https://production.zophop.com"
).replace(/\/+$/, "");

const CHALO_HEADERS: Record<string, string> = {
  source: "0",
  appVer: "1001",
  deviceId: "open-bmtc-api",
  accept: "application/json",
  "user-agent": "Ktor client",
};

interface SocketConfigCache {
  endpoint: string;
  expiresAt: number;
}

let socketConfigCache: SocketConfigCache | null = null;

async function getSocketEndpoint(): Promise<string> {
  if (socketConfigCache && Date.now() < socketConfigCache.expiresAt) {
    return socketConfigCache.endpoint;
  }

  try {
    const res = await fetch(
      `${UPSTREAM_BASE}/configuration/crts/live/v2/cities/BENGALURU`,
      {
        headers: CHALO_HEADERS,
        signal: AbortSignal.timeout(4000),
      }
    );
    if (res.ok) {
      const data = (await res.json()) as {
        connection?: { baseUrl?: string; path?: string };
      };
      const baseUrl = data.connection?.baseUrl?.replace(/\/+$/, "");
      const path = data.connection?.path?.replace(/\/+$/, "");
      if (baseUrl && path) {
        const endpoint = `${baseUrl}${path}/`;
        socketConfigCache = {
          endpoint,
          expiresAt: Date.now() + 60 * 60 * 1000,
        };
        return endpoint;
      }
    }
  } catch {
    // Fall back to default socket endpoint
  }

  return DEFAULT_SOCKET_BASE;
}

function encodeEioPackets(packets: string[]): string {
  return packets.map((p) => `${p.length}:${p}`).join("");
}

function decodeEioPackets(body: string): string[] {
  const packets: string[] = [];
  let i = 0;
  while (i < body.length) {
    const colonIdx = body.indexOf(":", i);
    if (colonIdx === -1) break;
    const lenStr = body.slice(i, colonIdx);
    const len = Number.parseInt(lenStr, 10);
    if (!Number.isFinite(len) || len < 0) break;
    const start = colonIdx + 1;
    const end = start + len;
    packets.push(body.slice(start, end));
    i = end;
  }
  return packets;
}

function extractCookies(res: Response): string {
  const rawList =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : (() => {
          const single = res.headers.get("set-cookie");
          return single ? [single] : [];
        })();
  return rawList.map((c) => c.split(";", 1)[0]).filter(Boolean).join("; ");
}

function parseJsonMaybeString(val: unknown): Record<string, unknown> | null {
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val);
      return parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  if (val && typeof val === "object") {
    return val as Record<string, unknown>;
  }
  return null;
}

export interface LiveVehicle {
  vehicle_no: string;
  route_id: string;
  latitude: number;
  longitude: number;
  bearing: number | null;
  halted: boolean;
  next_stop_id: string | null;
  prev_stop_id: string | null;
  last_stop_id: string | null;
  eta_seconds: number | null;
  timestamp_ms: number;
  age_seconds: number;
}

export interface LiveEta {
  vehicle_no: string;
  route_id: string;
  route_name: string | null;
  destination: string | null;
  stop_id: string;
  eta_seconds: number;
  distance_meters: number | null;
  halted: boolean;
  timestamp_ms: number;
  age_seconds: number;
}

/**
 * Queries Chalo's official BMTC 2.0 Socket.IO v2 endpoint over Engine.IO v3 HTTP polling.
 * Works reliably across Node.js and serverless runtimes without persistent WebSockets.
 */
async function querySocketRefs(
  refs: string[],
  timeoutMs: number = 3500
): Promise<Map<string, Record<string, unknown>>> {
  const results = new Map<string, Record<string, unknown>>();
  if (refs.length === 0) return results;

  const uniqueRefs = Array.from(new Set(refs));
  const endpoint = await getSocketEndpoint();
  const deadline = Date.now() + timeoutMs;

  const handshakeRes = await fetch(
    `${endpoint}?EIO=3&transport=polling&t=${Date.now()}`,
    {
      headers: { "user-agent": "okhttp/4.12.0" },
      signal: AbortSignal.timeout(Math.min(2500, timeoutMs)),
    }
  );
  if (!handshakeRes.ok) {
    throw new Error(`Live stream handshake failed (${handshakeRes.status})`);
  }

  const cookies = extractCookies(handshakeRes);
  const handshakeBody = await handshakeRes.text();
  const sidMatch = /"sid":"([^"]+)"/.exec(handshakeBody);
  if (!sidMatch) {
    throw new Error("Live stream handshake missing session id");
  }
  const sid = sidMatch[1];

  const baseHeaders: Record<string, string> = {
    "user-agent": "okhttp/4.12.0",
    ...(cookies ? { cookie: cookies } : {}),
  };

  const subscribePackets = uniqueRefs.map(
    (ref) => `42["subscribe",${JSON.stringify(JSON.stringify({ ref }))}]`
  );

  const subRes = await fetch(
    `${endpoint}?EIO=3&transport=polling&sid=${encodeURIComponent(sid)}`,
    {
      method: "POST",
      headers: {
        ...baseHeaders,
        "content-type": "text/plain;charset=UTF-8",
      },
      body: encodeEioPackets(subscribePackets),
      signal: AbortSignal.timeout(Math.max(800, deadline - Date.now())),
    }
  );
  if (!subRes.ok) {
    throw new Error(`Live stream subscribe failed (${subRes.status})`);
  }
  await subRes.text();

  const expected = new Set(uniqueRefs);
  let emptyPolls = 0;

  while (Date.now() < deadline && results.size < expected.size && emptyPolls < 3) {
    const remaining = deadline - Date.now();
    if (remaining <= 200) break;

    let pollBody = "";
    try {
      const pollRes = await fetch(
        `${endpoint}?EIO=3&transport=polling&sid=${encodeURIComponent(sid)}&t=${Date.now()}`,
        {
          headers: baseHeaders,
          signal: AbortSignal.timeout(Math.min(1800, remaining)),
        }
      );
      if (!pollRes.ok) break;
      pollBody = await pollRes.text();
    } catch {
      break;
    }

    const packets = decodeEioPackets(pollBody);
    let sawMessage = false;

    for (const pkt of packets) {
      if (!pkt.startsWith("42")) continue;
      sawMessage = true;
      try {
        const arr = JSON.parse(pkt.slice(2)) as unknown[];
        if (arr[0] !== "message") continue;
        const msg = parseJsonMaybeString(arr[1]);
        if (!msg) continue;
        const ref = typeof msg.ref === "string" ? msg.ref : "";
        const resObj = parseJsonMaybeString(msg.res);
        if (ref && resObj) {
          const prev = results.get(ref) ?? {};
          results.set(ref, { ...prev, ...resObj });
        }
      } catch {
        // Ignore malformed packet
      }
    }

    if (!sawMessage) {
      emptyPolls++;
    } else if (results.size >= expected.size) {
      break;
    }
  }

  return results;
}

export async function fetchLiveVehicles(
  chaloRouteIds: string[],
  maxAgeSeconds: number = 300
): Promise<LiveVehicle[]> {
  const limitedIds = chaloRouteIds.slice(0, 12);
  if (limitedIds.length === 0) return [];

  const refs = limitedIds.map((id) => `routes:${id}`);
  const snapshots = await querySocketRefs(refs, 3800);
  const now = Date.now();
  const byVehicle = new Map<string, LiveVehicle>();

  for (const [ref, resObj] of snapshots.entries()) {
    const routeId = ref.startsWith("routes:") ? ref.slice(7) : ref;
    for (const rawPayload of Object.values(resObj)) {
      const payload = parseJsonMaybeString(rawPayload);
      if (!payload) continue;

      const lat = Number(payload._latitude);
      const lng = Number(payload._longitude);
      const ts = Number(payload.tS);
      const vNo = typeof payload.vNo === "string" ? payload.vNo.trim() : "";

      if (!vNo || !Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(ts)) {
        continue;
      }

      const ageSeconds = Math.max(0, Math.round((now - ts) / 1000));
      if (ageSeconds > maxAgeSeconds) continue;

      const bearingRaw = Number(payload.bearing);
      const etaRaw = Number(payload.eta);

      const vehicle: LiveVehicle = {
        vehicle_no: vNo,
        route_id: routeId,
        latitude: lat,
        longitude: lng,
        bearing: Number.isFinite(bearingRaw) ? bearingRaw : null,
        halted: Boolean(payload._isHalted),
        next_stop_id: typeof payload.sId === "string" ? payload.sId : null,
        prev_stop_id: typeof payload.psId === "string" ? payload.psId : null,
        last_stop_id: typeof payload.lSId === "string" ? payload.lSId : null,
        eta_seconds: Number.isFinite(etaRaw) && etaRaw >= 0 ? etaRaw : null,
        timestamp_ms: ts,
        age_seconds: ageSeconds,
      };

      const existing = byVehicle.get(vNo);
      if (!existing || vehicle.timestamp_ms > existing.timestamp_ms) {
        byVehicle.set(vNo, vehicle);
      }
    }
  }

  return Array.from(byVehicle.values()).sort((a, b) => a.age_seconds - b.age_seconds);
}

export async function fetchLiveEtas(
  stopRoutePairs: Array<{ stopId: string; routeId: string }>,
  maxAgeSeconds: number = 300
): Promise<LiveEta[]> {
  const limited = stopRoutePairs.slice(0, 12);
  if (limited.length === 0) return [];

  const refs = limited.map((p) => `etas:${p.stopId}:${p.routeId}`);
  const snapshots = await querySocketRefs(refs, 3800);
  const now = Date.now();
  const etas: LiveEta[] = [];

  for (const [ref, resObj] of snapshots.entries()) {
    const parts = ref.split(":");
    const stopId = parts[1] ?? "";
    const routeId = parts[2] ?? "";

    for (const rawPayload of Object.values(resObj)) {
      const payload = parseJsonMaybeString(rawPayload);
      if (!payload) continue;

      const etaSec = Number(payload.eta);
      const ts = Number(payload.tS);
      const vNo = typeof payload.vNo === "string" ? payload.vNo.trim() : "";

      if (!vNo || !Number.isFinite(etaSec) || etaSec < 0 || !Number.isFinite(ts)) {
        continue;
      }

      const ageSeconds = Math.max(0, Math.round((now - ts) / 1000));
      if (ageSeconds > maxAgeSeconds) continue;

      const distRaw = Number(payload.dist);
      etas.push({
        vehicle_no: vNo,
        route_id: routeId,
        route_name: typeof payload.rN === "string" ? payload.rN : null,
        destination: typeof payload.dest === "string" ? payload.dest : null,
        stop_id: stopId,
        eta_seconds: etaSec,
        distance_meters: Number.isFinite(distRaw) && distRaw >= 0 ? Math.round(distRaw) : null,
        halted: Boolean(payload.isHalted),
        timestamp_ms: ts,
        age_seconds: ageSeconds,
      });
    }
  }

  return etas.sort((a, b) => a.eta_seconds - b.eta_seconds);
}
