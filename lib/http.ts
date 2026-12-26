export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

export const STATIC_CACHE_CONTROL =
  "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";

export const LIVE_CACHE_CONTROL =
  "public, max-age=5, s-maxage=5, stale-while-revalidate=10";

export function jsonResponse(
  body: unknown,
  options: {
    status?: number;
    cacheControl?: string;
    cacheStatus?: "HIT" | "MISS" | "BYPASS";
    durationMs?: number;
    extraHeaders?: Record<string, string>;
  } = {}
): Response {
  const headers: Record<string, string> = {
    ...CORS_HEADERS,
    "Cache-Control": options.cacheControl ?? STATIC_CACHE_CONTROL,
    ...options.extraHeaders,
  };

  if (options.cacheStatus) {
    headers["X-Cache"] = options.cacheStatus;
  }
  if (options.durationMs !== undefined) {
    headers["Server-Timing"] = `app;dur=${options.durationMs.toFixed(1)}`;
  }

  return Response.json(body, {
    status: options.status ?? 200,
    headers,
  });
}

export function errorResponse(message: string, status: number): Response {
  return Response.json(
    { error: message },
    {
      status,
      headers: {
        ...CORS_HEADERS,
        "Cache-Control": "no-store",
      },
    }
  );
}

export function optionsResponse(): Response {
  return new Response(null, {
    status: 204,
    headers: CORS_HEADERS,
  });
}
