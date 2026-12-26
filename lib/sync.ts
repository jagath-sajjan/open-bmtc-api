import { staticCache } from "./cache";
import { decodePolyline, isValidLngLat } from "./geo";
import {
  getDb,
  type AggregatedStopDoc,
  type DatasetMetaDoc,
  type RouteDoc,
  type StopDoc,
} from "./mongo";
import { extractBaseRouteName } from "./normalize";

const UPSTREAM_BASE = (
  process.env.BMTC_UPSTREAM_BASE || "https://production.zophop.com"
).replace(/\/+$/, "");

const UPSTREAM_HEADERS: Record<string, string> = {
  source: "0",
  appVer: "1001",
  deviceId: "open-bmtc-sync",
  accept: "application/json",
  "user-agent": "Ktor client",
};

const TEST_ROUTE_PATTERN = /\b(test|dummy|demo|sample|afcs)\b/i;

interface UpstreamStop {
  stop_id?: string;
  short_id?: number | string;
  stop_name?: string;
  stop_lat?: number;
  stop_lon?: number;
  rmsStageId?: string;
  localeMap?: {
    kn?: {
      stop_name?: string;
    };
  };
}

interface UpstreamRoute {
  route_id?: string;
  route_name?: string;
  internalName?: string;
  agency_name?: string;
  transport_type?: string;
  direction?: string;
  reverse_routeId?: string;
  serviceCategory?: string;
  spf?: string[];
  isAirportRoute?: boolean;
  isPremiumBusRoute?: boolean;
  polyline?: string;
  first_stop?: UpstreamStop;
  last_stop?: UpstreamStop;
  stopSequenceWithDetails?: UpstreamStop[];
}

export interface SyncResult {
  source: string;
  synced_at: string;
  duration_ms: number;
  counts: {
    routes: number;
    stops: number;
    aggregated: number;
    route_numbers: number;
  };
}

async function fetchJson<T>(url: string, timeoutMs: number): Promise<T> {
  const res = await fetch(url, {
    headers: UPSTREAM_HEADERS,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`Upstream fetch failed (${res.status}) for ${url}`);
  }
  return (await res.json()) as T;
}

async function insertInBatches<T extends object>(
  collectionName: string,
  docs: T[],
  batchSize = 1000
): Promise<void> {
  const db = await getDb();
  const collection = db.collection(collectionName);
  for (let i = 0; i < docs.length; i += batchSize) {
    await collection.insertMany(docs.slice(i, i + batchSize), {
      ordered: false,
    });
  }
}

export async function syncFromOfficialUpstream(
  onLog: (msg: string) => void = () => {}
): Promise<SyncResult> {
  const startedAt = Date.now();
  const db = await getDb();

  onLog(`Fetching routes & stops from ${UPSTREAM_BASE}...`);
  const [rawRoutes, rawStops] = await Promise.all([
    fetchJson<UpstreamRoute[]>(
      `${UPSTREAM_BASE}/scheduler_v4/v4/BENGALURU/routes`,
      60_000
    ),
    fetchJson<UpstreamStop[]>(
      `${UPSTREAM_BASE}/scheduler_v4/v4/bengaluru/stops?mode=bus`,
      30_000
    ),
  ]);

  onLog(
    `Fetched ${rawRoutes.length} raw routes and ${rawStops.length} raw stops (${Date.now() - startedAt}ms)`
  );

  const stopLookup = new Map<string, UpstreamStop>();
  for (const s of rawStops) {
    if (s.stop_id) stopLookup.set(s.stop_id, s);
  }

  // Track direction pairing deterministically for UP/DOWN variants
  const seenBaseDirs = new Map<string, Set<string>>();
  const routeDocs: RouteDoc[] = [];
  const routeNumbersSet = new Set<string>();
  const stopRoutes = new Map<string, Set<string>>();
  const stopVariants = new Map<string, number>();

  for (const r of rawRoutes) {
    if (r.agency_name !== "BMTC" || r.transport_type !== "bus") continue;
    if (!r.route_id || !r.route_name) continue;
    if (TEST_ROUTE_PATTERN.test(r.route_name)) continue;

    const rawStopSeq = r.stopSequenceWithDetails ?? [];
    if (rawStopSeq.length < 2) continue;

    const coordinates = r.polyline
      ? decodePolyline(r.polyline)
      : rawStopSeq
          .filter(
            (s) =>
              typeof s.stop_lon === "number" &&
              typeof s.stop_lat === "number" &&
              isValidLngLat(s.stop_lon, s.stop_lat)
          )
          .map((s): [number, number] => [s.stop_lon!, s.stop_lat!]);

    if (coordinates.length < 2) continue;

    const stopList: string[] = [];
    const stopIds: string[] = [];
    const baseRoute = extractBaseRouteName(r.route_name);
    routeNumbersSet.add(baseRoute);

    for (const s of rawStopSeq) {
      if (!s.stop_id || !s.stop_name) continue;
      if (!stopLookup.has(s.stop_id)) stopLookup.set(s.stop_id, s);
      const cleanName = s.stop_name.trim();
      stopList.push(cleanName);
      stopIds.push(s.stop_id);

      let routesForStop = stopRoutes.get(s.stop_id);
      if (!routesForStop) {
        routesForStop = new Set<string>();
        stopRoutes.set(s.stop_id, routesForStop);
      }
      routesForStop.add(baseRoute);
      stopVariants.set(s.stop_id, (stopVariants.get(s.stop_id) ?? 0) + 1);
    }

    if (stopList.length < 2) continue;

    const firstStop = r.first_stop?.stop_name?.trim() || stopList[0];
    const lastStop =
      r.last_stop?.stop_name?.trim() || stopList[stopList.length - 1];

    // Upstream marks nearly all routes as direction "UP"; assign direction_id 0/1 based on endpoints
    const endpointKey = `${firstStop}→${lastStop}`;
    const reverseKey = `${lastStop}→${firstStop}`;
    let directionId: 0 | 1 = r.direction === "DOWN" ? 1 : 0;
    let dirSet = seenBaseDirs.get(baseRoute);
    if (!dirSet) {
      dirSet = new Set<string>();
      seenBaseDirs.set(baseRoute, dirSet);
    }
    if (dirSet.has(reverseKey) && !dirSet.has(endpointKey)) {
      directionId = 1;
    }
    dirSet.add(endpointKey);

    routeDocs.push({
      id: r.route_name.trim(),
      chalo_route_id: r.route_id,
      name: baseRoute,
      name_lower: baseRoute.toLowerCase(),
      full_name: `${firstStop} → ${lastStop}`,
      first_stop: firstStop,
      last_stop: lastStop,
      internal_name: r.internalName?.trim() || "",
      direction: directionId === 1 ? "DOWN" : "UP",
      direction_id: directionId,
      service_type: r.spf?.[0] || "Ordinary",
      service_category: r.serviceCategory || "OD",
      is_airport: Boolean(r.isAirportRoute),
      is_premium: Boolean(r.isPremiumBusRoute),
      stop_count: stopList.length,
      stop_list: stopList,
      stop_ids: stopIds,
      trip_count: 0,
      geometry: {
        type: "LineString",
        coordinates,
      },
    });
  }

  // Build stops collection from stops referenced by BMTC routes
  const stopDocs: StopDoc[] = [];
  const aggBuckets = new Map<
    string,
    {
      name: string;
      name_kn: string | null;
      lngSum: number;
      latSum: number;
      count: number;
      stop_ids: string[];
      routes: Set<string>;
      variantCount: number;
    }
  >();

  for (const [stopId, routeSet] of stopRoutes.entries()) {
    const raw = stopLookup.get(stopId);
    if (!raw || typeof raw.stop_lon !== "number" || typeof raw.stop_lat !== "number") {
      continue;
    }
    if (!isValidLngLat(raw.stop_lon, raw.stop_lat)) continue;

    const cleanName = (raw.stop_name || "").trim();
    if (!cleanName) continue;
    const nameLower = cleanName.toLowerCase();
    const nameKn = raw.localeMap?.kn?.stop_name?.trim() || null;
    const routeList = Array.from(routeSet).sort();
    const variantCount = stopVariants.get(stopId) ?? 0;
    const point: [number, number] = [raw.stop_lon, raw.stop_lat];

    stopDocs.push({
      id: raw.short_id !== undefined && raw.short_id !== null ? String(raw.short_id) : stopId,
      chalo_stop_id: stopId,
      name: cleanName,
      name_lower: nameLower,
      name_kn: nameKn,
      rms_stage_id: raw.rmsStageId || null,
      route_count: routeList.length,
      route_list: routeList,
      variant_count: variantCount,
      trip_count: 0,
      geometry: { type: "Point", coordinates: point },
      location: { type: "Point", coordinates: point },
    });

    let bucket = aggBuckets.get(nameLower);
    if (!bucket) {
      bucket = {
        name: cleanName,
        name_kn: nameKn,
        lngSum: 0,
        latSum: 0,
        count: 0,
        stop_ids: [],
        routes: new Set<string>(),
        variantCount: 0,
      };
      aggBuckets.set(nameLower, bucket);
    }
    if (!bucket.name_kn && nameKn) bucket.name_kn = nameKn;
    bucket.lngSum += raw.stop_lon;
    bucket.latSum += raw.stop_lat;
    bucket.count += 1;
    bucket.stop_ids.push(stopId);
    bucket.variantCount += variantCount;
    for (const rn of routeSet) bucket.routes.add(rn);
  }

  const aggDocs: AggregatedStopDoc[] = [];
  for (const [nameLower, b] of aggBuckets.entries()) {
    const routeList = Array.from(b.routes).sort();
    const centroid: [number, number] = [
      Math.round((b.lngSum / b.count) * 1e5) / 1e5,
      Math.round((b.latSum / b.count) * 1e5) / 1e5,
    ];
    aggDocs.push({
      name: b.name,
      name_lower: nameLower,
      name_kn: b.name_kn,
      stop_ids: b.stop_ids,
      route_count: routeList.length,
      route_list: routeList,
      variant_count: b.variantCount,
      trip_count: 0,
      geometry: { type: "Point", coordinates: centroid },
    });
  }

  if (routeDocs.length < 1000 || stopDocs.length < 1000 || aggDocs.length < 500) {
    throw new Error(
      `Upstream sanity check failed (routes=${routeDocs.length}, stops=${stopDocs.length}, aggregated=${aggDocs.length}). Aborting swap.`
    );
  }

  onLog(
    `Prepared ${routeDocs.length} routes, ${stopDocs.length} stops, ${aggDocs.length} aggregated hubs (${routeNumbersSet.size} unique route numbers)`
  );

  // Zero-downtime atomic staging swap
  const stagingRoutes = "routes_staging";
  const stagingStops = "stops_staging";
  const stagingAgg = "aggregated_staging";

  const cleanupStaging = async () => {
    for (const name of [stagingRoutes, stagingStops, stagingAgg]) {
      await db.collection(name).drop().catch(() => {});
    }
  };

  await cleanupStaging();

  try {
    onLog("Inserting staging collections...");
    await insertInBatches(stagingRoutes, routeDocs, 500);
    await insertInBatches(stagingStops, stopDocs, 1000);
    await insertInBatches(stagingAgg, aggDocs, 1000);

    onLog("Building indexes on staging collections...");
    await Promise.all([
      db.collection(stagingRoutes).createIndexes([
        { key: { geometry: "2dsphere" } },
        { key: { chalo_route_id: 1 }, unique: true },
        { key: { name: 1 } },
        { key: { name_lower: 1 } },
        { key: { id: 1 } },
        { key: { service_category: 1 } },
      ]),
      db.collection(stagingStops).createIndexes([
        { key: { location: "2dsphere" } },
        { key: { chalo_stop_id: 1 }, unique: true },
        { key: { id: 1 } },
        { key: { route_list: 1 } },
        { key: { name_lower: 1 } },
      ]),
      db.collection(stagingAgg).createIndexes([
        { key: { geometry: "2dsphere" } },
        { key: { route_list: 1 } },
        { key: { name_lower: 1 } },
      ]),
    ]);

    onLog("Atomically swapping collections...");
    await db.collection(stagingRoutes).rename("routes", { dropTarget: true });
    await db.collection(stagingStops).rename("stops", { dropTarget: true });
    await db.collection(stagingAgg).rename("aggregated", { dropTarget: true });
  } catch (err) {
    await cleanupStaging();
    throw err;
  }

  const syncedAt = new Date().toISOString();
  const durationMs = Date.now() - startedAt;
  const counts = {
    routes: routeDocs.length,
    stops: stopDocs.length,
    aggregated: aggDocs.length,
    route_numbers: routeNumbersSet.size,
  };

  const metaDoc: DatasetMetaDoc = {
    _id: "dataset",
    source: "official_bmtc_2_0",
    source_url: UPSTREAM_BASE,
    synced_at: syncedAt,
    sync_duration_ms: durationMs,
    counts,
  };

  await db
    .collection<DatasetMetaDoc>("meta")
    .replaceOne({ _id: "dataset" }, metaDoc, { upsert: true });

  staticCache.clear();

  onLog(`Sync complete in ${(durationMs / 1000).toFixed(2)}s`);

  return {
    source: metaDoc.source,
    synced_at: syncedAt,
    duration_ms: durationMs,
    counts,
  };
}
