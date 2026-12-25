import { describe, expect, it } from "vitest";
import { turnContext } from "../../src/agent/prompt";

const now = new Date("2026-12-25T13:30:00Z"); // 19:00 IST

describe("turnContext", () => {
  it("gives the local time and says when the cart is empty", () => {
    const c = turnContext(now, { restaurant: null, items: [], total: 0 });
    expect(c).toMatch(/^<context>Local time \(IST\): .*19:00/);
    expect(c).toContain("Cart: empty.");
    expect(c.endsWith("</context>")).toBe(true);
  });

  it("lists what is in the cart, so Genie knows about items from earlier chats or panel edits", () => {
    const c = turnContext(now, {
      restaurant: { restaurant_id: "R031", name: "Chaat Hub 1" },
      items: [
        { dish_id: "D0769", name: "Masala Dosa (Combo)", quantity: 2, line_total: 686 },
        { dish_id: "D0770", name: "Filter Coffee", quantity: 1, line_total: 60 },
      ],
      total: 746,
    });
    expect(c).toContain("Cart (Chaat Hub 1, R031): Masala Dosa (Combo) [D0769] × 2 = ₹686; Filter Coffee [D0770] × 1 = ₹60. Total ₹746.");
  });

  it("leaves the cart out when none is given", () => {
    expect(turnContext(now)).not.toContain("Cart");
  });
});
