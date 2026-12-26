import { jsonResponse, optionsResponse } from "@/lib/http";
import { getDb, type DatasetMetaDoc } from "@/lib/mongo";

export const runtime = "nodejs";

export async function OPTIONS() {
  return optionsResponse();
}

export async function GET() {
  const start = performance.now();

  try {
    const db = await getDb();
    await db.command({ ping: 1 });
    const meta = await db
      .collection<DatasetMetaDoc>("meta")
      .findOne({ _id: "dataset" }, { projection: { _id: 0, source: 1, synced_at: 1 } });

    return jsonResponse(
      {
        status: "ok",
        db: "connected",
        latency_ms: Math.round(performance.now() - start),
        source: meta?.source ?? "official_bmtc_2_0",
        last_synced_at: meta?.synced_at ?? null,
        timestamp: new Date().toISOString(),
      },
      {
        cacheControl: "no-store",
        durationMs: performance.now() - start,
      }
    );
  } catch {
    return jsonResponse(
      {
        status: "down",
        db: "disconnected",
        timestamp: new Date().toISOString(),
      },
      {
        status: 500,
        cacheControl: "no-store",
      }
    );
  }
}
