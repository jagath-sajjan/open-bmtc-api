export function normalizeRouteId(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, "");
  // Match common BMTC route formats: 258C -> 258-C, 500CA -> 500-CA, KIA8 -> KIA-8, V335E -> V-335E
  if (/^\d+[A-Z]{1,3}$/.test(cleaned)) {
    return cleaned.replace(/^(\d+)([A-Z]+)$/, "$1-$2");
  }
  if (/^(KIA|MBS|SBS|BIAS|MF|K|G|V)(\d+[A-Z]*)$/.test(cleaned)) {
    return cleaned.replace(/^(KIA|MBS|SBS|BIAS|MF|K|G|V)(\d+[A-Z]*)$/, "$1-$2");
  }
  return cleaned;
}

export function getRouteCandidates(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const upper = trimmed.toUpperCase().replace(/\s+/g, " ");
  const compact = trimmed.toUpperCase().replace(/\s+/g, "");
  const normalized = normalizeRouteId(trimmed);
  return Array.from(new Set([trimmed, upper, compact, normalized]));
}

export function extractBaseRouteName(routeName: string): string {
  const trimmed = routeName.trim();
  if (!trimmed) return "";
  const spaceIdx = trimmed.indexOf(" ");
  return spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx);
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
