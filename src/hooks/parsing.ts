export function parseTimeValue(value: unknown) {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  const normalized = trimmed.toLowerCase();
  const timestampMatch = normalized.match(/-?\d+(?::\d+)+(?:\.\d+)?/);
  if (timestampMatch) {
    const parts = timestampMatch[0].split(':');
    let total = 0;
    for (const part of parts) {
      const numeric = Number(part);
      if (!Number.isFinite(numeric)) {
        return null;
      }
      total = total * 60 + numeric;
    }

    return total;
  }

  let total = 0;
  let foundUnit = false;
  const unitPattern = /(-?\d+(?:\.\d+)?)\s*([hms])/g;
  for (const match of normalized.matchAll(unitPattern)) {
    const numeric = Number(match[1]);
    if (!Number.isFinite(numeric)) {
      return null;
    }

    foundUnit = true;
    const unit = match[2];
    if (unit === 'h') {
      total += numeric * 3600;
    } else if (unit === 'm') {
      total += numeric * 60;
    } else {
      total += numeric;
    }
  }

  if (foundUnit) {
    return total;
  }

  const numericMatch = normalized.match(/-?\d+(?:\.\d+)?/);
  if (!numericMatch) {
    return null;
  }

  const numeric = Number(numericMatch[0]);
  return Number.isFinite(numeric) ? numeric : null;
}

/**
 * `MM:SS.ss` for a time in seconds. Rounds once on the whole value so a value
 * just below a minute carries into the minutes (59.999 → `01:00.00`, not `00:60.00`).
 */
export function formatTimeLabel(seconds: number, fractionDigits = 2) {
  if (!Number.isFinite(seconds)) return '';
  const scale = 10 ** fractionDigits;
  const units = Math.round(seconds * scale);
  const minutes = Math.floor(units / (60 * scale));
  const rest = (units - minutes * 60 * scale) / scale;
  return `${String(minutes).padStart(2, '0')}:${rest.toFixed(fractionDigits).padStart(fractionDigits + 3, '0')}`;
}
