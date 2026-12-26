import { NextRequest } from "next/server";
import { staticCache } from "@/lib/cache";
import { parseLimit } from "@/lib/geo";
import {
  STATIC_CACHE_CONTROL,
  errorResponse,
  jsonResponse,
  optionsResponse,
} from "@/lib/http";
import { getDb, type AggregatedStopDoc, type RouteDoc, type StopDoc } from "@/lib/mongo";
import { escapeRegex } from "@/lib/normalize";

export const runtime = "nodejs";

export async function OPTIONS() {
  return optionsResponse();
}

interface ResolvedStop {
  name: string;
  name_kn: string | null;
  stop_ids: string[];
  route_list: string[];
}

interface RouteLeg {
  route: string;
  id: string;
  chalo_route_id: string;
  service_type: string;
  service_category: string;
  is_airport: boolean;
  from_stop: string;
  from_stop_id: string;
  to_stop: string;
  to_stop_id: string;
  stops_between: number;
  direction: string;
  first_stop: string;
  last_stop: string;
}

const MAJOR_TRANSFER_HUBS = [
  "kempegowda bus station(majestic/kbs)",
  "central silk board",
  "hebbala",
  "shivajinagara bus station",
  "banashankari bus station",
  "kr market",
  "tin factory",
  "marathahalli bridge",
  "yeswanthapura bus station",
  "kengeri bus station",
  "shanthinagara bus station",
];

async function resolveStop(raw: string): Promise<ResolvedStop | null> {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const db = await getDb();
  const lower = trimmed.toLowerCase();

  // Exact name match in aggregated first
  const exactAgg = await db.collection<AggregatedStopDoc>("aggregated").findOne(
    { name_lower: lower },
    { projection: { _id: 0, name: 1, name_kn: 1, stop_ids: 1, route_list: 1 } }
  );
  if (exactAgg) {
    return {
      name: exactAgg.name,
      name_kn: exactAgg.name_kn ?? null,
      stop_ids: exactAgg.stop_ids ?? [],
      route_list: exactAgg.route_list ?? [],
    };
  }

  // Try matching by Chalo stop_id / short_id
  const byId = await db.collection<StopDoc>("stops").findOne(
    { $or: [{ chalo_stop_id: trimmed }, { id: trimmed }] },
    { projection: { _id: 0, name: 1, name_lower: 1, name_kn: 1, chalo_stop_id: 1, route_list: 1 } }
  );
  if (byId) {
    const aggParent = await db.collection<AggregatedStopDoc>("aggregated").findOne(
      { name_lower: byId.name_lower },
      { projection: { _id: 0, name: 1, name_kn: 1, stop_ids: 1, route_list: 1 } }
    );
    if (aggParent) {
      return {
        name: aggParent.name,
        name_kn: aggParent.name_kn ?? null,
        stop_ids: aggParent.stop_ids ?? [],
        route_list: aggParent.route_list ?? [],
      };
    }
    return {
      name: byId.name,
      name_kn: byId.name_kn ?? null,
      stop_ids: [byId.chalo_stop_id],
      route_list: byId.route_list ?? [],
    };
  }

  // Prefix fallback in aggregated (highest route_count)
  const prefix = await db
    .collection<AggregatedStopDoc>("aggregated")
    .find(
      { name_lower: { $regex: `^${escapeRegex(lower)}` } },
      { projection: { _id: 0, name: 1, name_kn: 1, stop_ids: 1, route_list: 1 } }
    )
    .sort({ route_count: -1 })
    .limit(1)
    .toArray();
  if (prefix[0]) {
    return {
      name: prefix[0].name,
      name_kn: prefix[0].name_kn ?? null,
      stop_ids: prefix[0].stop_ids ?? [],
      route_list: prefix[0].route_list ?? [],
    };
  }

  // Substring fallback
  const sub = await db
    .collection<AggregatedStopDoc>("aggregated")
    .find(
      { name_lower: { $regex: escapeRegex(lower) } },
      { projection: { _id: 0, name: 1, name_kn: 1, stop_ids: 1, route_list: 1 } }
    )
    .sort({ route_count: -1 })
    .limit(1)
    .toArray();
  if (sub[0]) {
    return {
      name: sub[0].name,
      name_kn: sub[0].name_kn ?? null,
      stop_ids: sub[0].stop_ids ?? [],
      route_list: sub[0].route_list ?? [],
    };
  }

  return null;
}

async function findDirectLegs(
  fromStop: ResolvedStop,
  toStop: ResolvedStop,
  limit: number
): Promise<RouteLeg[]> {
  const fromSet = new Set(fromStop.stop_ids);
  const toSet = new Set(toStop.stop_ids);
  const fromRoutes = new Set(fromStop.route_list);
  const sharedRouteNames = toStop.route_list.filter((r) => fromRoutes.has(r));

  if (sharedRouteNames.length === 0) return [];

  const db = await getDb();
  const docs = await db
    .collection<RouteDoc>("routes")
    .find(
      {
        name: { $in: sharedRouteNames.slice(0, 250) },
      },
      {
        projection: {
          _id: 0,
          id: 1,
          name: 1,
          chalo_route_id: 1,
          service_type: 1,
          service_category: 1,
          is_airport: 1,
          direction: 1,
          first_stop: 1,
          last_stop: 1,
          stop_ids: 1,
          stop_list: 1,
        },
      }
    )
    .limit(400)
    .toArray();

  const bestByRoute = new Map<string, RouteLeg>();

  for (const doc of docs) {
    const ids = doc.stop_ids ?? [];
    const names = doc.stop_list ?? [];
    let fromIdx = -1;
    let toIdx = -1;

    for (let i = 0; i < ids.length; i++) {
      if (fromIdx === -1 && fromSet.has(ids[i])) {
        fromIdx = i;
      } else if (fromIdx !== -1 && toSet.has(ids[i])) {
        toIdx = i;
        break;
      }
    }

    if (fromIdx === -1 || toIdx === -1 || toIdx <= fromIdx) continue;

    const stopsBetween = toIdx - fromIdx;
    const leg: RouteLeg = {
      route: doc.name,
      id: doc.id,
      chalo_route_id: doc.chalo_route_id,
      service_type: doc.service_type || "Ordinary",
      service_category: doc.service_category || "OD",
      is_airport: Boolean(doc.is_airport),
      from_stop: names[fromIdx] || fromStop.name,
      from_stop_id: ids[fromIdx],
      to_stop: names[toIdx] || toStop.name,
      to_stop_id: ids[toIdx],
      stops_between: stopsBetween,
      direction: doc.direction || "UP",
      first_stop: doc.first_stop || "",
      last_stop: doc.last_stop || "",
    };

    const existing = bestByRoute.get(doc.name);
    if (!existing || leg.stops_between < existing.stops_between) {
      bestByRoute.set(doc.name, leg);
    }
  }

  return Array.from(bestByRoute.values())
    .sort((a, b) => a.stops_between - b.stops_between || a.route.localeCompare(b.route))
    .slice(0, limit);
}

export async function GET(req: NextRequest) {
  const started = performance.now();
  const sp = req.nextUrl.searchParams;
  const fromRaw = sp.get("from")?.trim() || "";
  const toRaw = sp.get("to")?.trim() || "";
  const limit = parseLimit(sp.get("limit"), 20, 50);

  if (!fromRaw || !toRaw) {
    return errorResponse("Provide both from and to stop parameters", 400);
  }

  const cacheKey = `between:${fromRaw.toLowerCase()}:${toRaw.toLowerCase()}:${limit}`;

  try {
    const { value, cacheHit } = await staticCache.getOrSet(cacheKey, async () => {
      const [fromStop, toStop] = await Promise.all([
        resolveStop(fromRaw),
        resolveStop(toRaw),
      ]);

      if (!fromStop) {
        return { error: `Origin stop not found: ${fromRaw}`, status: 404 };
      }
      if (!toStop) {
        return { error: `Destination stop not found: ${toRaw}`, status: 404 };
      }
      if (fromStop.name.toLowerCase() === toStop.name.toLowerCase()) {
        return {
          from: { name: fromStop.name, name_kn: fromStop.name_kn, stop_ids: fromStop.stop_ids },
          to: { name: toStop.name, name_kn: toStop.name_kn, stop_ids: toStop.stop_ids },
          direct_count: 0,
          direct: [],
          transfers: [],
        };
      }

      const direct = await findDirectLegs(fromStop, toStop, limit);

      const transfers: Array<{
        via_stop: string;
        via_stop_kn: string | null;
        total_stops: number;
        leg1: RouteLeg;
        leg2: RouteLeg;
      }> = [];

      // Compute 1-transfer options via major hubs when fewer than 5 direct routes exist
      if (direct.length < 5) {
        const db = await getDb();
        const fromSet = new Set(fromStop.route_list);
        const toSet = new Set(toStop.route_list);
        const hubDocs = await db
          .collection<AggregatedStopDoc>("aggregated")
          .find(
            { name_lower: { $in: MAJOR_TRANSFER_HUBS } },
            { projection: { _id: 0, name: 1, name_lower: 1, name_kn: 1, stop_ids: 1, route_list: 1 } }
          )
          .toArray();

        const candidateHubs = hubDocs.filter((h) => {
          if (
            h.name_lower === fromStop.name.toLowerCase() ||
            h.name_lower === toStop.name.toLowerCase()
          ) {
            return false;
          }
          const hasLeg1 = (h.route_list ?? []).some((r) => fromSet.has(r));
          const hasLeg2 = (h.route_list ?? []).some((r) => toSet.has(r));
          return hasLeg1 && hasLeg2;
        });

        const hubResults = await Promise.all(
          candidateHubs.slice(0, 6).map(async (hub) => {
            const hubResolved: ResolvedStop = {
              name: hub.name,
              name_kn: hub.name_kn ?? null,
              stop_ids: hub.stop_ids ?? [],
              route_list: hub.route_list ?? [],
            };
            const [legs1, legs2] = await Promise.all([
              findDirectLegs(fromStop, hubResolved, 2),
              findDirectLegs(hubResolved, toStop, 2),
            ]);
            if (legs1.length === 0 || legs2.length === 0) return null;
            return {
              via_stop: hub.name,
              via_stop_kn: hub.name_kn ?? null,
              total_stops: legs1[0].stops_between + legs2[0].stops_between,
              leg1: legs1[0],
              leg2: legs2[0],
            };
          })
        );

        hubResults.forEach((entry) => {
          if (entry && entry.leg1.route !== entry.leg2.route) {
            transfers.push(entry);
          }
        });
        transfers.sort((a, b) => a.total_stops - b.total_stops);
      }

      return {
        from: { name: fromStop.name, name_kn: fromStop.name_kn, stop_ids: fromStop.stop_ids },
        to: { name: toStop.name, name_kn: toStop.name_kn, stop_ids: toStop.stop_ids },
        direct_count: direct.length,
        direct,
        transfers: transfers.slice(0, 6),
      };
    });

    if (value && typeof value === "object" && "error" in value) {
      const errObj = value as { error: string; status: number };
      return errorResponse(errObj.error, errObj.status);
    }

    return jsonResponse(value, {
      cacheControl: STATIC_CACHE_CONTROL,
      cacheStatus: cacheHit ? "HIT" : "MISS",
      durationMs: performance.now() - started,
    });
  } catch (err) {
    console.error("[/api/bmtc/between] Error:", err);
    return errorResponse("Failed to find routes between stops", 500);
  }
}
