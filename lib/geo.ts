/** Average speed of a delivery rider in city traffic. */
const RIDER_KMH = 25;

interface Point { lat: number | null; lng: number | null }

export function distanceKm(a: Point, b: Point): number | null {
  if (a.lat == null || a.lng == null || b.lat == null || b.lng == null) return null;
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export const travelMinutes = (km: number | null) => (km === null ? null : Math.ceil((km / RIDER_KMH) * 60));
export const etaMinutes = (prep: number, travel: number | null) => (travel === null ? null : prep + travel);
