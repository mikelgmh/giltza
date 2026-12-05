import { getDistance, isPointWithinRadius } from "geolib";

/** Geofencing helpers. Server uses geolib; validation stays pure. */

export interface GeoPoint {
  lat: number;
  lng: number;
}

export function isValidGeo(lat: unknown, lng: unknown, radiusM: unknown): boolean {
  return (
    typeof lat === "number" &&
    Number.isFinite(lat) &&
    lat >= -90 &&
    lat <= 90 &&
    typeof lng === "number" &&
    Number.isFinite(lng) &&
    lng >= -180 &&
    lng <= 180 &&
    typeof radiusM === "number" &&
    Number.isFinite(radiusM) &&
    radiusM >= 10 &&
    radiusM <= 5000
  );
}

const toGeolib = (p: GeoPoint) => ({ latitude: p.lat, longitude: p.lng });

/** Distance in meters (geolib haversine). */
export function haversineM(a: GeoPoint, b: GeoPoint): number {
  return getDistance(toGeolib(a), toGeolib(b));
}

export function isWithinGeo(center: GeoPoint, point: GeoPoint, radiusM: number): boolean {
  return isPointWithinRadius(toGeolib(point), toGeolib(center), radiusM);
}

/**
 * Reject absurdly imprecise fixes (mock locations / dead GPS), not ordinary
 * indoor drift: a fix is only rejected when its claimed accuracy is far worse
 * than the allowed radius (`max(1000m, 5×radius)`). Lenient on purpose —
 * geofencing still does not stop a determined spoofer (see README), this just
 * filters garbage fixes instead of actuating on them.
 */
export function isAccuracySufficient(radiusM: number, accuracy: number | null | undefined): boolean {
  if (accuracy === null || accuracy === undefined) return true; // no claim → nothing to judge
  if (!Number.isFinite(accuracy) || accuracy < 0) return true; // garbage → ignore, don't hard-fail
  return accuracy <= Math.max(1000, radiusM * 5);
}
