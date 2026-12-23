export function parseZone(value: string) {
  if (!/^\d+:-?\d+:-?\d+$/.test(value)) return null;
  const [size, x, y] = value.split(':').map(Number) as [number, number, number];
  const level = Math.log2(size / 250);
  if (!Number.isInteger(level) || level < 0 || level > 12 || !Number.isSafeInteger(x) || !Number.isSafeInteger(y) || Math.abs(x) > 1_000_000 || Math.abs(y) > 1_000_000) return null;
  return { size, x, y };
}

export function heatmapResolution(zoom: number | undefined, width: number, height: number) {
  const metersPerPixel = zoom === undefined ? 0 : 156543.03392 * Math.cos(31.6 * Math.PI / 180) / 2 ** zoom;
  let size = 250 * 2 ** Math.min(12, Math.max(0, Math.ceil(Math.log2(Math.max(250, metersPerPixel * 16) / 250))));
  while ((Math.ceil(width / size) + 2) * (Math.ceil(height / size) + 2) > 5000 && size < 1_024_000) size *= 2;
  return size;
}
