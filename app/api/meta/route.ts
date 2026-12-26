import { staticCache } from "@/lib/cache";
import {
  STATIC_CACHE_CONTROL,
  errorResponse,
  jsonResponse,
  optionsResponse,
} from "@/lib/http";
import { getDb, type DatasetMetaDoc } from "@/lib/mongo";

export const runtime = "nodejs";

export async function OPTIONS() {
  return optionsResponse();
}

export async function GET() {
  const started = performance.now();

  try {
    const { value, cacheHit } = await staticCache.getOrSet(
      "api:meta",
      async () => {
        const db = await getDb();
        const [metaDoc, stops, routes, aggregated] = await Promise.all([
          db.collection<DatasetMetaDoc>("meta").findOne({ _id: "dataset" }),
          db.collection("stops").estimatedDocumentCount(),
          db.collection("routes").estimatedDocumentCount(),
          db.collection("aggregated").estimatedDocumentCount(),
        ]);

        return {
          name: "Open BMTC API",
          version: "v2",
          source: metaDoc?.source ?? "official_bmtc_2_0",
          last_synced_at: metaDoc?.synced_at ?? null,
          sync_duration_ms: metaDoc?.sync_duration_ms ?? null,
          datasets: {
            routes,
            stops,
            aggregated,
            route_numbers: metaDoc?.counts?.route_numbers ?? null,
          },
          features: {
            bbox: true,
            route_filter: true,
            geospatial: true,
            nearby: true,
            search: true,
            simplification_rdp: true,
            kannada_names: true,
            realtime_vehicles: true,
            realtime_eta: true,
            cors: true,
          },
        };
      },
      60 * 1000
    );

    return jsonResponse(value, {
      cacheControl: STATIC_CACHE_CONTROL,
      cacheStatus: cacheHit ? "HIT" : "MISS",
      durationMs: performance.now() - started,
    });
  } catch (err) {
    console.error("[/api/meta] Error:", err);
    return errorResponse("Failed to load API metadata", 500);
  }
}
