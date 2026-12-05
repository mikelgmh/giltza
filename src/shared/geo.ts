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
