/** Mean Earth radius in meters. Edge weights are haversine lengths of road segments. */
const R = 6_371_000;

export function haversine(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const p = Math.PI / 180;
  const dLat = (lat2 - lat1) * p;
  const dLng = (lng2 - lng1) * p;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * p) * Math.cos(lat2 * p) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}
