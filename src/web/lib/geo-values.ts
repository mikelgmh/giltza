/**
 * Geofencing del formulario de invitado: parseo puro de lat/lng/radio.
 *
 * Claves (revisión UX, P0): un campo vacío NO es el número 0 —
 * `Number("") === 0` creaba accesos geo en (0,0) al activar
 * «Limitar por ubicación» sin fijar punto. Aquí vacío (o solo espacios)
 * tras `String(value ?? "").trim()` es inválido; un 0 tecleado
 * explícitamente (`"0"`/`0`) sí es válido. La coerción con String()
 * tolera number|string porque el v-model de inputs number puede
 * dejar numbers en el ref (mismo patrón que los límites por puerta):
 * sin ella, `.trim()` lanzaba «trim is not a function».
 */
export interface GeoValues {
  lat: number;
  lng: number;
  r: number;
}

export function parseGeoValues(
  latRaw: unknown,
  lngRaw: unknown,
  radiusRaw: unknown,
): GeoValues | null {
  const latText = String(latRaw ?? "").trim();
  const lngText = String(lngRaw ?? "").trim();
  const radiusText = String(radiusRaw ?? "").trim();
  if (latText === "" || lngText === "" || radiusText === "") return null;
  const lat = Number(latText);
  const lng = Number(lngText);
  const r = Number(radiusText);
  if (
    !Number.isFinite(lat) || lat < -90 || lat > 90 ||
    !Number.isFinite(lng) || lng < -180 || lng > 180 ||
    !Number.isFinite(r) || r < 10 || r > 5000
  ) {
    return null;
  }
  return { lat, lng, r };
}

/** Primer campo geo vacío ("lat" | "lng") o null; para asociar el error al campo vacío. */
export function firstEmptyGeoField(latRaw: unknown, lngRaw: unknown): "lat" | "lng" | null {
  if (String(latRaw ?? "").trim() === "") return "lat";
  if (String(lngRaw ?? "").trim() === "") return "lng";
  return null;
}
