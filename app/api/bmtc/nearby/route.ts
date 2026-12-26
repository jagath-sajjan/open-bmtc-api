import { NextRequest } from "next/server";
import { staticCache } from "@/lib/cache";
import { isValidLngLat, parseLimit } from "@/lib/geo";
import {
  STATIC_CACHE_CONTROL,
  errorResponse,
  jsonResponse,
  optionsResponse,
} from "@/lib/http";
import { getDb } from "@/lib/mongo";

export const runtime = "nodejs";

export async function OPTIONS() {
  return optionsResponse();
}

export async function GET(req: NextRequest) {
  const started = performance.now();
  const sp = req.nextUrl.searchParams;

  const lat = Number(sp.get("lat"));
  const lng = Number(sp.get("lng"));
  if (!isValidLngLat(lng, lat)) {
    return errorResponse("Provide valid lat and lng query parameters", 400);
  }

  const radiusParsed = Number.parseInt(sp.get("radius") ?? "1000", 10);
  const maxDistance = Number.isFinite(radiusParsed)
    ? Math.min(Math.max(radiusParsed, 50), 10000)
    : 1000;
  const limit = parseLimit(sp.get("limit"), 20, 100);
  const aggregated = sp.get("aggregated") === "true" || sp.get("aggregated") === "1";

  // Round coordinates to ~11m grid for high cache hit rate
  const cacheKey = `nearby:${lat.toFixed(4)}:${lng.toFixed(4)}:${maxDistance}:${limit}:${aggregated ? 1 : 0}`;

  try {
    const { value, cacheHit } = await staticCache.getOrSet(cacheKey, async () => {
      const db = await getDb();
      const collectionName = aggregated ? "aggregated" : "stops";
      const distanceKey = aggregated ? "geometry" : "location";

      const docs = await db
        .collection(collectionName)
        .aggregate([
          {
            $geoNear: {
              near: { type: "Point", coordinates: [lng, lat] },
              distanceField: "distance_meters",
              maxDistance,
              spherical: true,
              key: distanceKey,
            },
          },
          { $limit: limit },
          {
            $project: {
              _id: 0,
              id: 1,
              chalo_stop_id: 1,
              stop_ids: 1,
              name: 1,
              name_kn: 1,
              route_count: 1,
              route_list: 1,
              variant_count: 1,
              geometry: 1,
              distance_meters: { $round: ["$distance_meters", 0] },
            },
          },
        ])
        .toArray();

      const features = docs.map((doc) => ({
        type: "Feature" as const,
        geometry: doc.geometry,
        properties: {
          id: doc.id ?? null,
          chalo_stop_id: doc.chalo_stop_id ?? null,
          stop_ids: doc.stop_ids ?? undefined,
          name: doc.name,
          name_kn: doc.name_kn ?? null,
          route_count: doc.route_count ?? 0,
          variant_count: doc.variant_count ?? 0,
          route_list: doc.route_list ?? [],
          distance_meters: doc.distance_meters,
        },
      }));

      return {
        type: "FeatureCollection" as const,
        features,
        meta: {
          count: features.length,
          center: { lat, lng },
          radius_meters: maxDistance,
          aggregated,
        },
      };
    });

    return jsonResponse(value, {
      cacheControl: STATIC_CACHE_CONTROL,
      cacheStatus: cacheHit ? "HIT" : "MISS",
      durationMs: performance.now() - started,
    });
  } catch (err) {
    console.error("[/api/bmtc/nearby] Error:", err);
    return errorResponse("Failed to find nearby stops", 500);
  }
}
