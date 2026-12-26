import { NextRequest } from "next/server";
import { staticCache } from "@/lib/cache";
import { parseLimit } from "@/lib/geo";
import {
  STATIC_CACHE_CONTROL,
  errorResponse,
  jsonResponse,
  optionsResponse,
} from "@/lib/http";
import { getDb, type AggregatedStopDoc, type RouteDoc } from "@/lib/mongo";
import { escapeRegex, normalizeRouteId } from "@/lib/normalize";

export const runtime = "nodejs";

export async function OPTIONS() {
  return optionsResponse();
}

export async function GET(req: NextRequest) {
  const started = performance.now();
  const sp = req.nextUrl.searchParams;
  const rawQuery = sp.get("q")?.trim() ?? "";

  if (!rawQuery) {
    return errorResponse("Provide q query parameter", 400);
  }

  const limit = parseLimit(sp.get("limit"), 10, 50);
  const qLower = rawQuery.toLowerCase();
  const normalizedLower = normalizeRouteId(rawQuery).toLowerCase();
  const cacheKey = `search:${qLower}:${limit}`;

  try {
    const { value, cacheHit } = await staticCache.getOrSet(cacheKey, async () => {
      const db = await getDb();

      const routePrefixPattern = `^${escapeRegex(normalizedLower)}`;
      const stopPrefixPattern = `^${escapeRegex(qLower)}`;
      const stopSubstringPattern = escapeRegex(qLower);

      const [routes, prefixStops] = await Promise.all([
        db
          .collection<RouteDoc>("routes")
          .aggregate([
            {
              $match: {
                $or: [
                  { name_lower: { $regex: `^${escapeRegex(qLower)}` } },
                  { name_lower: { $regex: routePrefixPattern } },
                ],
              },
            },
            {
              $group: {
                _id: "$name",
                variant_count: { $sum: 1 },
                service_types: { $addToSet: "$service_type" },
                chalo_route_ids: { $addToSet: "$chalo_route_id" },
                sample_full_name: { $first: "$full_name" },
                is_airport: { $max: "$is_airport" },
              },
            },
            { $sort: { _id: 1 } },
            { $limit: limit },
            {
              $project: {
                _id: 0,
                route: "$_id",
                variant_count: 1,
                service_types: 1,
                chalo_route_ids: { $slice: ["$chalo_route_ids", 6] },
                sample_full_name: 1,
                is_airport: 1,
              },
            },
          ])
          .toArray(),
        db
          .collection<AggregatedStopDoc>("aggregated")
          .find(
            { name_lower: { $regex: stopPrefixPattern } },
            {
              projection: {
                _id: 0,
                name: 1,
                name_kn: 1,
                stop_ids: 1,
                route_count: 1,
                geometry: 1,
              },
            }
          )
          .sort({ route_count: -1 })
          .limit(limit)
          .toArray(),
      ]);

      let stops = prefixStops;
      if (stops.length < limit) {
        const seenNames = new Set(stops.map((s) => s.name));
        const fallbackStops = await db
          .collection<AggregatedStopDoc>("aggregated")
          .find(
            {
              name_lower: { $regex: stopSubstringPattern },
              name: { $nin: Array.from(seenNames) },
            },
            {
              projection: {
                _id: 0,
                name: 1,
                name_kn: 1,
                stop_ids: 1,
                route_count: 1,
                geometry: 1,
              },
            }
          )
          .sort({ route_count: -1 })
          .limit(limit - stops.length)
          .toArray();
        stops = [...stops, ...fallbackStops];
      }

      return {
        query: rawQuery,
        routes,
        stops: stops.map((s) => ({
          name: s.name,
          name_kn: s.name_kn ?? null,
          stop_ids: s.stop_ids ?? [],
          route_count: s.route_count ?? 0,
          coordinates: s.geometry.coordinates,
        })),
      };
    });

    return jsonResponse(value, {
      cacheControl: STATIC_CACHE_CONTROL,
      cacheStatus: cacheHit ? "HIT" : "MISS",
      durationMs: performance.now() - started,
    });
  } catch (err) {
    console.error("[/api/bmtc/search] Error:", err);
    return errorResponse("Failed to execute search", 500);
  }
}
