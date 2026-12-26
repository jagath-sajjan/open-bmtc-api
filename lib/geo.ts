export type LngLat = [number, number];

export interface BBox {
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
  raw: string;
}

export function isValidLngLat(lng: number, lat: number): boolean {
  return (
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    lng >= -180 &&
    lng <= 180 &&
    lat >= -90 &&
    lat <= 90 &&
    !(lng === 0 && lat === 0)
  );
}

/**
 * Decodes a Google encoded polyline (precision 1e5) into GeoJSON [lng, lat] pairs.
 */
export function decodePolyline(encoded: string): LngLat[] {
  const coords: LngLat[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  const len = encoded.length;

  while (index < len) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      if (index >= len) return coords;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      if (index >= len) return coords;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;

    const decodedLng = Math.round(lng) / 1e5;
    const decodedLat = Math.round(lat) / 1e5;
    if (isValidLngLat(decodedLng, decodedLat)) {
      coords.push([decodedLng, decodedLat]);
    }
  }

  return coords;
}

function perpendicularDistanceSq(
  point: LngLat,
  lineStart: LngLat,
  lineEnd: LngLat
): number {
  const dx = lineEnd[0] - lineStart[0];
  const dy = lineEnd[1] - lineStart[1];
  if (dx === 0 && dy === 0) {
    const px = point[0] - lineStart[0];
    const py = point[1] - lineStart[1];
    return px * px + py * py;
  }
  const t = ((point[0] - lineStart[0]) * dx + (point[1] - lineStart[1]) * dy) / (dx * dx + dy * dy);
  const clamped = Math.max(0, Math.min(1, t));
  const projX = lineStart[0] + clamped * dx;
  const projY = lineStart[1] + clamped * dy;
  const ex = point[0] - projX;
  const ey = point[1] - projY;
  return ex * ex + ey * ey;
}

/**
 * Iterative Ramer-Douglas-Peucker simplification (safe for large LineStrings).
 */
export function simplifyLineString(
  coords: LngLat[],
  tolerance: number
): LngLat[] {
  if (coords.length <= 2 || !Number.isFinite(tolerance) || tolerance <= 0) {
    return coords;
  }

  const clampedTolerance = Math.min(tolerance, 0.1);
  const tolSq = clampedTolerance * clampedTolerance;
  const keep = new Uint8Array(coords.length);
  keep[0] = 1;
  keep[coords.length - 1] = 1;

  const stack: [number, number][] = [[0, coords.length - 1]];

  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    let maxDistSq = -1;
    let index = -1;

    for (let i = start + 1; i < end; i++) {
      const distSq = perpendicularDistanceSq(coords[i], coords[start], coords[end]);
      if (distSq > maxDistSq) {
        maxDistSq = distSq;
        index = i;
      }
    }

    if (maxDistSq > tolSq && index !== -1) {
      keep[index] = 1;
      if (index - start > 1) stack.push([start, index]);
      if (end - index > 1) stack.push([index, end]);
    }
  }

  const result: LngLat[] = [];
  for (let i = 0; i < coords.length; i++) {
    if (keep[i]) result.push(coords[i]);
  }
  return result;
}

export function parseBbox(raw: string | null): BBox | { error: string } | null {
  if (!raw) return null;
  const parts = raw.split(",").map((p) => Number(p.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    return { error: "Invalid bbox. Expected minLng,minLat,maxLng,maxLat" };
  }
  const [minLng, minLat, maxLng, maxLat] = parts;
  if (
    minLng < -180 ||
    maxLng > 180 ||
    minLat < -90 ||
    maxLat > 90 ||
    minLng >= maxLng ||
    minLat >= maxLat
  ) {
    return { error: "Invalid bbox bounds. Ensure minLng < maxLng and minLat < maxLat" };
  }
  return { minLng, minLat, maxLng, maxLat, raw };
}

export function parseLimit(
  raw: string | null,
  defaultVal: number,
  maxVal: number
): number {
  if (!raw) return defaultVal;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return defaultVal;
  return Math.min(parsed, maxVal);
}

export function parseTolerance(raw: string | null): number | null {
  if (!raw) return null;
  const val = Number(raw);
  if (!Number.isFinite(val) || val <= 0) return null;
  return Math.min(val, 0.1);
}
