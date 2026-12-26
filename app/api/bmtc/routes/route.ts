import { NextRequest } from "next/server";
import { staticCache } from "@/lib/cache";
import {
  parseBbox,
  parseLimit,
  parseTolerance,
  simplifyLineString,
  type LngLat,
} from "@/lib/geo";
import {
  STATIC_CACHE_CONTROL,
  errorResponse,
  jsonResponse,
  optionsResponse,
} from "@/lib/http";
import { getDb, type RouteDoc } from "@/lib/mongo";
import { escapeRegex, getRouteCandidates } from "@/lib/normalize";

export const runtime = "nodejs";

export async function OPTIONS() {
  return optionsResponse();
}

export async function GET(req: NextRequest) {
  const started = performance.now();
  const sp = req.nextUrl.searchParams;

  const routeIdRaw = sp.get("routeId");
  const serviceRaw = sp.get("service")?.trim() || null;
  const bboxParsed = parseBbox(sp.get("bbox"));
  if (bboxParsed && "error" in bboxParsed) {
    return errorResponse(bboxParsed.error, 400);
  }

  const simplifyTolerance = parseTolerance(sp.get("simplify"));
  const limit = parseLimit(sp.get("limit"), 200, 1000);
  const includeStops =
    sp.get("includeStops") === "1" || sp.get("includeStops") === "true";

  const cacheKey = `routes:${routeIdRaw ?? ""}:${serviceRaw ?? ""}:${bboxParsed?.raw ?? ""}:${simplifyTolerance ?? ""}:${limit}:${includeStops ? 1 : 0}`;

  try {
    const { value, cacheHit } = await staticCache.getOrSet(cacheKey, async () => {
      const db = await getDb();
      const collection = db.collection<RouteDoc>("routes");
      const query: Record<string, unknown> = {};

      if (routeIdRaw) {
        const candidates = getRouteCandidates(routeIdRaw);
        query.$or = [
          { name: { $in: candidates } },
          { id: { $in: candidates } },
          { chalo_route_id: routeIdRaw.trim() },
        ];
      }

      if (serviceRaw) {
        const upper = serviceRaw.toUpperCase();
        if (["OD", "VJ", "VVJ", "EXP"].includes(upper)) {
          query.service_category = upper;
        } else {
          query.service_type = { $regex: `^${escapeRegex(serviceRaw)}`, $options: "i" };
        }
      }

      if (bboxParsed) {
        query.geometry = {
          $geoWithin: {
            $box: [
              [bboxParsed.minLng, bboxParsed.minLat],
              [bboxParsed.maxLng, bboxParsed.maxLat],
            ],
          },
        };
      }

      const projection: Record<string, 0 | 1> = {
        _id: 0,
        id: 1,
        chalo_route_id: 1,
        name: 1,
        full_name: 1,
        first_stop: 1,
        last_stop: 1,
        direction: 1,
        direction_id: 1,
        service_type: 1,
        service_category: 1,
        is_airport: 1,
        is_premium: 1,
        stop_count: 1,
        trip_count: 1,
        geometry: 1,
      };
      if (includeStops) {
        projection.stop_list = 1;
        projection.stop_ids = 1;
      }

      const docs = await collection
        .find(query, { projection })
        .limit(limit)
        .toArray();

      const features = docs.map((doc) => {
        const coordinates: LngLat[] =
          simplifyTolerance && doc.geometry?.type === "LineString"
            ? simplifyLineString(doc.geometry.coordinates, simplifyTolerance)
            : doc.geometry.coordinates;

        const properties: Record<string, unknown> = {
          id: doc.id,
          chalo_route_id: doc.chalo_route_id,
          name: doc.name,
          full_name: doc.full_name,
          first_stop: doc.first_stop,
          last_stop: doc.last_stop,
          direction: doc.direction,
          direction_id: doc.direction_id,
          service_type: doc.service_type,
          service_category: doc.service_category,
          is_airport: doc.is_airport,
          is_premium: doc.is_premium,
          stop_count: doc.stop_count,
          trip_count: doc.trip_count ?? 0,
        };
        if (includeStops) {
          properties.stop_list = doc.stop_list ?? [];
          properties.stop_ids = doc.stop_ids ?? [];
        }

        return {
          type: "Feature" as const,
          geometry: {
            type: "LineString" as const,
            coordinates,
          },
          properties,
        };
      });

      return {
        type: "FeatureCollection" as const,
        features,
        meta: {
          count: features.length,
          routeId: routeIdRaw ? getRouteCandidates(routeIdRaw).at(-1) ?? routeIdRaw : null,
          bbox: bboxParsed?.raw ?? null,
          service: serviceRaw,
          simplified: simplifyTolerance !== null,
          tolerance: simplifyTolerance,
        },
      };
    });

    return jsonResponse(value, {
      cacheControl: STATIC_CACHE_CONTROL,
      cacheStatus: cacheHit ? "HIT" : "MISS",
      durationMs: performance.now() - started,
    });
  } catch (err) {
    console.error("[/api/bmtc/routes] Error:", err);
    return errorResponse("Failed to fetch routes", 500);
  }
}
