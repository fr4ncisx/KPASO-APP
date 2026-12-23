import type { LngLatLike, MercatorCoordinate } from 'maplibre-gl';

export type MapViewport = { bbox: string; zoom: number };

export function viewportFromBounds(bounds: readonly number[], zoom: number): MapViewport {
  const west = Math.max(-180, Math.min(179.999, bounds[0]!));
  const south = Math.max(-85, Math.min(84.999, bounds[1]!));
  return { bbox: [west, south, Math.max(west + 0.001, Math.min(180, bounds[2]!)), Math.max(south + 0.001, Math.min(85, bounds[3]!))].join(','), zoom };
}

export function viewportForCamera(camera: { center: LngLatLike; zoom: number }, width: number, height: number, Coordinate: typeof MercatorCoordinate): MapViewport {
  const center = Coordinate.fromLngLat(camera.center);
  const worldSize = 512 * 2 ** camera.zoom;
  const southwest = new Coordinate(center.x - width / worldSize / 2, center.y + height / worldSize / 2).toLngLat();
  const northeast = new Coordinate(center.x + width / worldSize / 2, center.y - height / worldSize / 2).toLngLat();
  return viewportFromBounds([southwest.lng, southwest.lat, northeast.lng, northeast.lat], camera.zoom);
}

export function sameViewport(left: MapViewport, right: MapViewport) {
  const bounds = right.bbox.split(',').map(Number);
  return left.zoom.toFixed(4) === right.zoom.toFixed(4)
    && left.bbox.split(',').every((value, index) => Math.abs(Number(value) - bounds[index]!) < 1e-7);
}
