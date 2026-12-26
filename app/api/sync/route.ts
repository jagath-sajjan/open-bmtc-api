import crypto from "crypto";
import { NextRequest } from "next/server";
import { errorResponse, jsonResponse } from "@/lib/http";
import { syncFromOfficialUpstream } from "@/lib/sync";

export const runtime = "nodejs";
export const maxDuration = 60;

function isAuthorized(req: NextRequest): { ok: true } | { ok: false; status: number; message: string } {
  const secret = process.env.SYNC_SECRET || process.env.CRON_SECRET;
  if (!secret) {
    return {
      ok: false,
      status: 503,
      message: "Sync endpoint disabled: SYNC_SECRET/CRON_SECRET is not configured",
    };
  }

  const authHeader = req.headers.get("authorization") ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) {
    return { ok: false, status: 401, message: "Missing bearer token" };
  }

  const a = Buffer.from(token);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 401, message: "Invalid bearer token" };
  }

  return { ok: true };
}

async function handleSync(req: NextRequest) {
  const auth = isAuthorized(req);
  if (!auth.ok) {
    return errorResponse(auth.message, auth.status);
  }

  try {
    const result = await syncFromOfficialUpstream();
    return jsonResponse(
      { ok: true, ...result },
      { cacheControl: "no-store" }
    );
  } catch (err) {
    console.error("[/api/sync] Error:", err);
    return errorResponse("Sync failed", 500);
  }
}

export async function GET(req: NextRequest) {
  return handleSync(req);
}

export async function POST(req: NextRequest) {
  return handleSync(req);
}
