import { describe, expect, it } from "vitest";
import { CITY_CENTROIDS, cartPrepMinutes, deliveryEta, haversineKm, normalizeCity, travelMinutes } from "../src/geo";
import { isWithinHours, parseOpenHours, restaurantOpenStatus } from "../src/hours";
import { restaurant, restaurants } from "./fixtures";

/** Build a Date for a given IST wall-clock time. */
const ist = (hh: number, mm = 0) => new Date(Date.UTC(2026, 11, 23, hh, mm) - (5 * 60 + 30) * 60_000);

describe("ETA", () => {
  it("computes haversine distance", () => {
    // MG Road to Koramangala, Bengaluru, about 4.3 km
    expect(haversineKm({ lat: 12.9756, lng: 77.6066 }, { lat: 12.9352, lng: 77.6245 })).toBeCloseTo(4.9, 0);
  });

  it("ETA = prep + travel", () => {
    const eta = deliveryEta({ lat: 12.9716, lng: 77.5946 }, { lat: 12.9716, lng: 77.5946 }, 12);
    expect(eta.travelMinutes).toBe(travelMinutes(0));
    expect(eta.etaMinutes).toBe(12 + eta.travelMinutes);
  });

  it("travel time grows with distance", () => {
    expect(travelMinutes(10)).toBeGreaterThan(travelMinutes(2));
  });

  it("every dataset restaurant is deliverable to its city centre in under an hour of travel", () => {
    for (const r of restaurants) {
      const c = CITY_CENTROIDS[normalizeCity(r.city)!];
      expect(travelMinutes(haversineKm(r, c))).toBeLessThan(60);
    }
  });

  it("cart prep time is the slowest dish", () => {
    expect(cartPrepMinutes([{ prepMinutes: 10 }, { prepMinutes: 25 }, { prepMinutes: 15 }])).toBe(25);
  });

  it("normalises city names", () => {
    expect(normalizeCity("bangalore")).toBe("Bengaluru");
    expect(normalizeCity(" Bombay ")).toBe("Mumbai");
    expect(normalizeCity("Paris")).toBeNull();
  });
});

describe("opening hours (IST)", () => {
  it("parses hours", () => {
    expect(parseOpenHours("18:00-02:00")).toEqual({ openMinute: 1080, closeMinute: 120 });
    expect(() => parseOpenHours("late")).toThrow();
  });

  it("handles a same-day window", () => {
    expect(isWithinHours("10:00-23:00", ist(9, 59))).toBe(false);
    expect(isWithinHours("10:00-23:00", ist(10, 0))).toBe(true);
    expect(isWithinHours("10:00-23:00", ist(22, 59))).toBe(true);
    expect(isWithinHours("10:00-23:00", ist(23, 0))).toBe(false);
  });

  it("handles a window that crosses midnight", () => {
    expect(isWithinHours("18:00-02:00", ist(17, 59))).toBe(false);
    expect(isWithinHours("18:00-02:00", ist(18, 0))).toBe(true);
    expect(isWithinHours("18:00-02:00", ist(1, 30))).toBe(true);
    expect(isWithinHours("18:00-02:00", ist(2, 0))).toBe(false);
    expect(isWithinHours("18:00-02:00", ist(12, 0))).toBe(false);
  });

  it("is_open=false always wins", () => {
    const s = restaurantOpenStatus(restaurant({ isOpen: false }), ist(12), { enforceHours: false });
    expect(s).toMatchObject({ open: false, reason: "MARKED_CLOSED" });
  });

  it("enforces hours only when configured", () => {
    const r = restaurant({ openHours: "18:00-02:00" });
    expect(restaurantOpenStatus(r, ist(12), { enforceHours: true })).toMatchObject({ open: false, reason: "OUTSIDE_HOURS" });
    expect(restaurantOpenStatus(r, ist(12), { enforceHours: false })).toEqual({ open: true });
  });

  it("knows the 9 closed restaurants in the dataset", () => {
    const closed = restaurants.filter((r) => !restaurantOpenStatus(r, ist(20), { enforceHours: false }).open).map((r) => r.id);
    expect(closed).toEqual(["R013", "R026", "R039", "R052", "R065", "R078", "R091", "R104", "R117"]);
  });
});
