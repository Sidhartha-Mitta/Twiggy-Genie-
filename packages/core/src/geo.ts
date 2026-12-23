import type { City, GeoPoint } from "./types";

/** City centres, used as the default delivery address for users who only gave a city. */
export const CITY_CENTROIDS: Record<City, GeoPoint> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

const CITY_ALIASES: Record<string, City> = {
  bengaluru: "Bengaluru", bangalore: "Bengaluru", blr: "Bengaluru",
  mumbai: "Mumbai", bombay: "Mumbai",
  delhi: "Delhi", "new delhi": "Delhi",
  hyderabad: "Hyderabad",
  chennai: "Chennai", madras: "Chennai",
  pune: "Pune", poona: "Pune",
};

export function normalizeCity(input: string): City | null {
  return CITY_ALIASES[input.trim().toLowerCase()] ?? null;
}

/** Average rider speed in city traffic, and a fixed pickup/handover allowance. */
export const RIDER_SPEED_KMPH = 25;
export const HANDOVER_MINUTES = 5;

export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function travelMinutes(distanceKm: number): number {
  return Math.ceil((distanceKm / RIDER_SPEED_KMPH) * 60) + HANDOVER_MINUTES;
}

export interface DeliveryEta {
  distanceKm: number;
  prepMinutes: number;
  travelMinutes: number;
  /** prep + travel, the number shown to users and used by "arrives in N minutes" filters. */
  etaMinutes: number;
}

/** Delivery ETA = prep time + distance-based travel time from restaurant to user. */
export function deliveryEta(restaurant: GeoPoint, user: GeoPoint, prepMinutes: number): DeliveryEta {
  const distanceKm = haversineKm(restaurant, user);
  const travel = travelMinutes(distanceKm);
  return {
    distanceKm: Math.round(distanceKm * 10) / 10,
    prepMinutes,
    travelMinutes: travel,
    etaMinutes: prepMinutes + travel,
  };
}

/** A cart is ready when its slowest dish is ready (kitchens cook in parallel). */
export function cartPrepMinutes(items: ReadonlyArray<{ prepMinutes: number }>): number {
  return items.reduce((m, i) => Math.max(m, i.prepMinutes), 0);
}
