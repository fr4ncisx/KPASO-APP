export function heatmapRangeMeters(resolutionMeters: number) {
  return resolutionMeters <= 250 ? 180 : resolutionMeters * 1.2;
}

export function heatmapRadius(zoom: number, resolutionMeters = 250) {
  const metersPerPixel = 78271.51696 * Math.cos(31.6 * Math.PI / 180) / 2 ** zoom;
  return heatmapRangeMeters(resolutionMeters) / metersPerPixel;
}
