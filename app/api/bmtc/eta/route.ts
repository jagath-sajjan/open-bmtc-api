import { NextRequest } from "next/server";
import { liveCache, staticCache } from "@/lib/cache";
import { fetchLiveEtas } from "@/lib/chalo-live";
import {
  LIVE_CACHE_CONTROL,
  errorResponse,
  jsonResponse,
  optionsResponse,
} from "@/lib/http";
import { getDb, type RouteDoc, type StopDoc } from "@/lib/mongo";
import { getRouteCandidates } from "@/lib/normalize";

export const runtime = "nodejs";

export async function OPTIONS() {
  return optionsResponse();
}

export async function GET(req: NextRequest) {
  const started = performance.now();
  const sp = req.nextUrl.searchParams;

  const stopIdRaw = sp.get("stopId")?.trim() || null;
  const routeIdRaw = sp.get("routeId")?.trim() || null;
  const maxAgeParsed = Number.parseInt(sp.get("maxAge") ?? "300", 10);
  const maxAgeSeconds = Number.isFinite(maxAgeParsed)
    ? Math.min(Math.max(maxAgeParsed, 30), 3600)
    : 300;

  if (!stopIdRaw || !routeIdRaw) {
    return errorResponse("Provide both stopId and routeId query parameters", 400);
  }

  const cacheKey = `eta:${stopIdRaw}:${routeIdRaw}:${maxAgeSeconds}`;

  try {
    const { value, cacheHit } = await liveCache.getOrSet(
      cacheKey,
      async () => {
        const lookupKey = `eta-resolve:${stopIdRaw}:${routeIdRaw}`;
        const { value: resolved } = await staticCache.getOrSet(lookupKey, async () => {
          const db = await getDb();
          const stopDoc = await db.collection<StopDoc>("stops").findOne(
            { $or: [{ chalo_stop_id: stopIdRaw }, { id: stopIdRaw }] },
            { projection: { _id: 0, id: 1, chalo_stop_id: 1, name: 1, name_kn: 1 } }
          );

          const chaloStopId = stopDoc?.chalo_stop_id ?? stopIdRaw;
          const candidates = getRouteCandidates(routeIdRaw);

          const routeDocs = await db
            .collection<RouteDoc>("routes")
            .find(
              {
                $or: [
                  { name: { $in: candidates } },
                  { id: { $in: candidates } },
                  { chalo_route_id: routeIdRaw },
                ],
                stop_ids: chaloStopId,
              },
              { projection: { _id: 0, chalo_route_id: 1, id: 1, name: 1 } }
            )
            .limit(8)
            .toArray();

          const pairs =
            routeDocs.length > 0
              ? routeDocs.map((r) => ({ stopId: chaloStopId, routeId: r.chalo_route_id }))
              : [{ stopId: chaloStopId, routeId: routeIdRaw }];

          return {
            stop: stopDoc ?? { id: stopIdRaw, chalo_stop_id: chaloStopId, name: null, name_kn: null },
            pairs,
          };
        });

        const { stop, pairs } = resolved as {
          stop: { id: string; chalo_stop_id: string; name: string | null; name_kn: string | null };
          pairs: Array<{ stopId: string; routeId: string }>;
        };

        const rawEtas = await fetchLiveEtas(pairs, maxAgeSeconds);
        const arrivals = rawEtas.map((eta) => ({
          ...eta,
          eta_minutes: Math.max(0, Math.round(eta.eta_seconds / 60)),
        }));

        return {
          stop,
          routeId: routeIdRaw,
          count: arrivals.length,
          max_age_seconds: maxAgeSeconds,
          source: "official_bmtc_2_0_live",
          fetched_at: new Date().toISOString(),
          arrivals,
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
    console.error("[/api/bmtc/eta] Error:", err);
    return errorResponse("Failed to fetch live ETAs", 502);
  }
}
