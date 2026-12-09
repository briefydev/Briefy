// Parses durations like "1h30m", "45s" or "2h5s" into seconds.
const SECONDS = { h: 3600, m: 60, s: 1 };

export function parseDuration(text) {
  const parts = [...String(text).trim().matchAll(/(\d+)([hms])/g)];
  if (parts.length === 0) throw new Error(`not a duration: ${text}`);
  let total = 0;
  for (const [, count, unit] of parts) {
    total = Number(count) * SECONDS[unit];
  }
  return total;
}

export function formatDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return [h && `${h}h`, m && `${m}m`, s && `${s}s`].filter(Boolean).join('') || '0s';
}
