export function nowUtcIso(): string {
  return new Date().toISOString();
}

export function normalizeUtcString(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? '' : raw.toISOString();
  }
  let s = String(raw).trim();
  if (!s) return '';

  // Handle SQLite datetime('now') format: "YYYY-MM-DD HH:MM:SS" or with fractional seconds
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)) {
    s = s.replace(' ', 'T') + 'Z';
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)) {
    // ISO datetime without explicit offset -> treat as UTC
    s = s + 'Z';
  }
  return s;
}

export function parseUtcMs(raw: unknown): number {
  const normalized = normalizeUtcString(raw);
  if (!normalized) return Number.NaN;
  return new Date(normalized).getTime();
}

export function toCanonicalUtcIso(raw: unknown): string {
  const ms = parseUtcMs(raw);
  if (Number.isNaN(ms)) return '';
  return new Date(ms).toISOString();
}
