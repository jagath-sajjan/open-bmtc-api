import { NextRequest } from "next/server";
import { liveCache, staticCache } from "@/lib/cache";
import { fetchLiveVehicles } from "@/lib/chalo-live";
import {
  LIVE_CACHE_CONTROL,
  errorResponse,
  jsonResponse,
  optionsResponse,
} from "@/lib/http";
import { getDb, type RouteDoc, type StopDoc } from "@/lib/mongo";
import { getRouteCandidates } from "@/lib/normalize";

export const runtime = "nodejs";

interface RouteMetaEntry {
  chalo_route_id: string;
  name: string;
  id: string;
  full_name: string;
  service_type: string;
  direction: string;
}

async function resolveRouteMeta(
  routeIdRaw: string | null,
  chaloIdsRaw: string | null
): Promise<RouteMetaEntry[]> {
  const key = `live-meta:${routeIdRaw ?? ""}:${chaloIdsRaw ?? ""}`;
  const { value } = await staticCache.getOrSet(key, async () => {
    const db = await getDb();
    const routesCol = db.collection<RouteDoc>("routes");
    const query: Record<string, unknown> = {};

    if (chaloIdsRaw) {
      const ids = chaloIdsRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 12);
      if (ids.length === 0) return [];
      query.chalo_route_id = { $in: ids };
    } else if (routeIdRaw) {
      const candidates = getRouteCandidates(routeIdRaw);
      query.$or = [
        { name: { $in: candidates } },
        { id: { $in: candidates } },
        { chalo_route_id: routeIdRaw.trim() },
      ];
    } else {
      return [];
    }

    const docs = await routesCol
      .find(query, {
        projection: {
          _id: 0,
          chalo_route_id: 1,
          name: 1,
          id: 1,
          full_name: 1,
          service_type: 1,
          direction: 1,
        },
      })
      .limit(12)
      .toArray();

    return docs.map((d) => ({
      chalo_route_id: d.chalo_route_id,
      name: d.name,
      id: d.id,
      full_name: d.full_name,
      service_type: d.service_type,
      direction: d.direction,
    }));
  });

  return value as RouteMetaEntry[];
}

async function resolveStopNames(stopIds: string[]): Promise<Map<string, string>> {
  const unique = Array.from(new Set(stopIds.filter(Boolean))).sort();
  if (unique.length === 0) return new Map();

  const key = `stop-names:${unique.join(",")}`;
  const { value } = await staticCache.getOrSet(
    key,
    async () => {
      const db = await getDb();
      const docs = await db
        .collection<StopDoc>("stops")
        .find(
          { chalo_stop_id: { $in: unique } },
          { projection: { _id: 0, chalo_stop_id: 1, name: 1 } }
        )
        .toArray();
      return docs.map((d) => [d.chalo_stop_id, d.name] as [string, string]);
    },
    30 * 60 * 1000
  );

  return new Map(value as [string, string][]);
}

export async function OPTIONS() {
  return optionsResponse();
}

export async function GET(req: NextRequest) {
  const started = performance.now();
  const sp = req.nextUrl.searchParams;

  const routeIdRaw = sp.get("routeId");
  const chaloIdsRaw = sp.get("chaloRouteId");
  const format = sp.get("format")?.toLowerCase() === "geojson" ? "geojson" : "json";
  const maxAgeParsed = Number.parseInt(sp.get("maxAge") ?? "300", 10);
  const maxAgeSeconds = Number.isFinite(maxAgeParsed)
    ? Math.min(Math.max(maxAgeParsed, 30), 3600)
    : 300;

  if (!routeIdRaw && !chaloIdsRaw) {
    return errorResponse("Provide routeId or chaloRouteId query parameter", 400);
  }

  const cacheKey = `live:${routeIdRaw ?? ""}:${chaloIdsRaw ?? ""}:${maxAgeSeconds}:${format}`;

  try {
    const { value, cacheHit } = await liveCache.getOrSet(
      cacheKey,
      async () => {
        const matchedRoutes = await resolveRouteMeta(routeIdRaw, chaloIdsRaw);
        const routeIds =
          matchedRoutes.length > 0
            ? matchedRoutes.map((r) => r.chalo_route_id)
            : chaloIdsRaw
              ? chaloIdsRaw
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean)
                  .slice(0, 12)
              : [];

        if (routeIds.length === 0) {
          return format === "geojson"
            ? {
                type: "FeatureCollection",
                features: [],
                meta: {
                  routeId: routeIdRaw,
                  matched_routes: 0,
                  count: 0,
                  max_age_seconds: maxAgeSeconds,
                  fetched_at: new Date().toISOString(),
                },
              }
            : {
                routeId: routeIdRaw,
                matched_routes: [],
                count: 0,
                max_age_seconds: maxAgeSeconds,
                fetched_at: new Date().toISOString(),
                vehicles: [],
              };
        }

        const routeMap = new Map(matchedRoutes.map((r) => [r.chalo_route_id, r]));
        const rawVehicles = await fetchLiveVehicles(routeIds, maxAgeSeconds);

        const stopIdsToLookup: string[] = [];
        for (const v of rawVehicles) {
          if (v.next_stop_id) stopIdsToLookup.push(v.next_stop_id);
          if (v.prev_stop_id) stopIdsToLookup.push(v.prev_stop_id);
          if (v.last_stop_id) stopIdsToLookup.push(v.last_stop_id);
        }
        const stopNames = await resolveStopNames(stopIdsToLookup);

        const vehicles = rawVehicles.map((v) => {
          const rm = routeMap.get(v.route_id);
          return {
            ...v,
            route_name: rm?.id ?? rm?.name ?? null,
            base_route: rm?.name ?? null,
            route_full_name: rm?.full_name ?? null,
            service_type: rm?.service_type ?? null,
            direction: rm?.direction ?? null,
            next_stop_name: v.next_stop_id ? stopNames.get(v.next_stop_id) ?? null : null,
            prev_stop_name: v.prev_stop_id ? stopNames.get(v.prev_stop_id) ?? null : null,
            last_stop_name: v.last_stop_id ? stopNames.get(v.last_stop_id) ?? null : null,
          };
        });

        const fetchedAt = new Date().toISOString();

        if (format === "geojson") {
          return {
            type: "FeatureCollection",
            features: vehicles.map((v) => ({
              type: "Feature",
              geometry: {
                type: "Point",
                coordinates: [v.longitude, v.latitude],
              },
              properties: v,
            })),
            meta: {
              routeId: routeIdRaw,
              matched_routes: matchedRoutes.length,
              count: vehicles.length,
              max_age_seconds: maxAgeSeconds,
              source: "official_bmtc_2_0_live",
              fetched_at: fetchedAt,
            },
          };
        }

        return {
          routeId: routeIdRaw,
          matched_routes: matchedRoutes,
          count: vehicles.length,
          max_age_seconds: maxAgeSeconds,
          source: "official_bmtc_2_0_live",
          fetched_at: fetchedAt,
          vehicles,
        };
      },
      6_000
    );

    return jsonResponse(value, {
      cacheControl: LIVE_CACHE_CONTROL,
      cacheStatus: cacheHit ? "HIT" : "MISS",
      durationMs: performance.now() - started,
    });
  } catch (err) {
    console.error("[/api/bmtc/live] Error:", err);
    return errorResponse("Failed to fetch live vehicle positions", 502);
  }
}
