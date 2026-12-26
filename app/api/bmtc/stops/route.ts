import { NextRequest } from "next/server";
import { staticCache } from "@/lib/cache";
import { parseBbox, parseLimit } from "@/lib/geo";
import {
  STATIC_CACHE_CONTROL,
  errorResponse,
  jsonResponse,
  optionsResponse,
} from "@/lib/http";
import { getDb, type StopDoc } from "@/lib/mongo";
import { escapeRegex, getRouteCandidates } from "@/lib/normalize";

export const runtime = "nodejs";

export async function OPTIONS() {
  return optionsResponse();
}

export async function GET(req: NextRequest) {
  const started = performance.now();
  const sp = req.nextUrl.searchParams;

  const routeIdRaw = sp.get("routeId");
  const qRaw = sp.get("q")?.trim().toLowerCase() || null;
  const bboxParsed = parseBbox(sp.get("bbox"));
  if (bboxParsed && "error" in bboxParsed) {
    return errorResponse(bboxParsed.error, 400);
  }

  const limit = parseLimit(sp.get("limit"), 500, 12000);
  const cacheKey = `stops:${routeIdRaw ?? ""}:${qRaw ?? ""}:${bboxParsed?.raw ?? ""}:${limit}`;

  try {
    const { value, cacheHit } = await staticCache.getOrSet(cacheKey, async () => {
      const db = await getDb();
      const collection = db.collection<StopDoc>("stops");
      const query: Record<string, unknown> = {};

      if (routeIdRaw) {
        query.route_list = { $in: getRouteCandidates(routeIdRaw) };
      }

      if (qRaw) {
        query.name_lower = { $regex: `^${escapeRegex(qRaw)}` };
      }

      if (bboxParsed) {
        query.location = {
          $geoWithin: {
            $box: [
              [bboxParsed.minLng, bboxParsed.minLat],
              [bboxParsed.maxLng, bboxParsed.maxLat],
            ],
          },
        };
      }

      const docs = await collection
        .find(query, {
          projection: {
            _id: 0,
            id: 1,
            chalo_stop_id: 1,
            name: 1,
            name_kn: 1,
            rms_stage_id: 1,
            trip_count: 1,
            variant_count: 1,
            route_count: 1,
            route_list: 1,
            geometry: 1,
          },
        })
        .limit(limit)
        .toArray();

      const features = docs.map((doc) => ({
        type: "Feature" as const,
        geometry: doc.geometry,
        properties: {
          id: doc.id,
          chalo_stop_id: doc.chalo_stop_id,
          name: doc.name,
          name_kn: doc.name_kn ?? null,
          rms_stage_id: doc.rms_stage_id ?? null,
          trip_count: doc.trip_count ?? 0,
          variant_count: doc.variant_count ?? 0,
          route_count: doc.route_count ?? 0,
          route_list: doc.route_list ?? [],
        },
      }));

      return {
        type: "FeatureCollection" as const,
        features,
        meta: {
          count: features.length,
          routeId: routeIdRaw ? getRouteCandidates(routeIdRaw).at(-1) ?? routeIdRaw : null,
          bbox: bboxParsed?.raw ?? null,
          query: qRaw,
          limit,
        },
      };
    });

    return jsonResponse(value, {
      cacheControl: STATIC_CACHE_CONTROL,
      cacheStatus: cacheHit ? "HIT" : "MISS",
      durationMs: performance.now() - started,
    });
  } catch (err) {
    console.error("[/api/bmtc/stops] Error:", err);
    return errorResponse("Failed to fetch stops", 500);
  }
}
