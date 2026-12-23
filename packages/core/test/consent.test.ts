import { describe, expect, it } from "vitest";
import { asksToCancel, isAffirmative, readConsent } from "../src/consent";

describe("readConsent", () => {
  it.each([
    "yes", "Yes!", "yes please", "yeah go ahead", "ok", "Okay, place it", "confirm", "sure, do it",
    "haan", "haan ji", "theek hai", "kar do", "order kar do", "chalega", "bilkul", "👍 yes", "YES PLACE THE ORDER",
  ])("reads %j as yes", (t) => {
    expect(isAffirmative(t)).toBe(true);
  });

  it.each([
    "no", "not yet", "wait", "yes but add a coke", "yes, but make it two", "haan, aur ek lassi add karo",
    "can you place it?", "change it to paneer", "nahi", "cancel", "", "hmm", "maybe later", "yes remove the naan",
    "what's the total", "instead get biryani",
    "yes yes yes yes yes yes yes yes yes yes yes yes yes yes yes yes",
  ])("does not read %j as yes", (t) => {
    expect(isAffirmative(t)).toBe(false);
  });

  it("extracts amounts the user typed", () => {
    expect(readConsent("yes, ₹2,340 is fine").amounts).toEqual([2340]);
    expect(readConsent("ok 2340").amounts).toEqual([2340]);
    expect(readConsent("yes").amounts).toEqual([]);
  });
});

describe("asksToCancel", () => {
  it("recognises cancel requests", () => {
    expect(asksToCancel("cancel my order")).toBe(true);
    expect(asksToCancel("please cancel it")).toBe(true);
    expect(asksToCancel("order band karo")).toBe(true);
    expect(asksToCancel("mujhe nahi chahiye")).toBe(true);
  });
  it("ignores other messages", () => {
    expect(asksToCancel("where is my order")).toBe(false);
    expect(asksToCancel("yes")).toBe(false);
  });
});
