import type { Restaurant } from "./types";

/** India has no DST, so IST is a fixed UTC+05:30 offset. */
const IST_OFFSET_MINUTES = 5 * 60 + 30;

export function istMinutesOfDay(now: Date): number {
  const utc = now.getUTCHours() * 60 + now.getUTCMinutes();
  return (utc + IST_OFFSET_MINUTES) % (24 * 60);
}

export interface OpenHours {
  openMinute: number;
  closeMinute: number;
}

/** Parse "HH:MM-HH:MM". Close may be before open, meaning the window crosses midnight. */
export function parseOpenHours(spec: string): OpenHours {
  const m = /^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$/.exec(spec);
  if (!m) throw new Error(`Invalid open_hours: ${JSON.stringify(spec)}`);
  const [, oh, om, ch, cm] = m.map(Number) as [number, number, number, number, number];
  if (oh > 24 || ch > 24 || om > 59 || cm > 59) throw new Error(`Invalid open_hours: ${JSON.stringify(spec)}`);
  return { openMinute: (oh * 60 + om) % 1440, closeMinute: (ch * 60 + cm) % 1440 };
}

export function isWithinHours(spec: string, now: Date): boolean {
  const { openMinute, closeMinute } = parseOpenHours(spec);
  const t = istMinutesOfDay(now);
  if (openMinute === closeMinute) return true; // open around the clock
  if (openMinute < closeMinute) return t >= openMinute && t < closeMinute;
  return t >= openMinute || t < closeMinute; // e.g. 18:00-02:00
}

export type OpenStatus = { open: true } | { open: false; reason: "MARKED_CLOSED" | "OUTSIDE_HOURS"; message: string };

/**
 * `is_open: false` always wins (the restaurant switched itself off).
 * `open_hours` is enforced too unless disabled by config.
 */
export function restaurantOpenStatus(
  r: Pick<Restaurant, "name" | "isOpen" | "openHours">,
  now: Date,
  opts: { enforceHours: boolean },
): OpenStatus {
  if (!r.isOpen) {
    return { open: false, reason: "MARKED_CLOSED", message: `${r.name} is closed right now and is not taking orders.` };
  }
  if (opts.enforceHours && !isWithinHours(r.openHours, now)) {
    return {
      open: false,
      reason: "OUTSIDE_HOURS",
      message: `${r.name} only takes orders between ${r.openHours.replace("-", " and ")} IST.`,
    };
  }
  return { open: true };
}
