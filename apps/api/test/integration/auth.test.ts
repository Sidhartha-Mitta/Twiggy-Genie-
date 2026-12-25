import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupApp } from "./helpers";

let t: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => {
  t = await setupApp();
});
afterAll(() => t.close());

const profile = { diet: "jain", allergens: ["Peanuts"], budget: 400, city: "bangalore", address_text: "12 MG Road, Bengaluru" };

describe("POST /api/eval/token (test contract)", () => {
  it("creates a fresh user with the profile and returns a usable bearer token", async () => {
    const res = await t.api.post("/api/eval/token").send({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    expect(res.status).toBe(201);
    expect(res.body.token).toMatch(/^twg_/);

    const me = await t.api.get("/api/me").set("Authorization", `Bearer ${res.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.profile).toMatchObject({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
  });

  it("gives every call a separate user", async () => {
    const a = await t.newUser();
    const b = await t.newUser();
    expect(a.userId).not.toBe(b.userId);
  });

  it("accepts every diet in the contract, and common spellings", async () => {
    for (const diet of ["veg", "jain", "eggetarian", "nonveg", "non-veg", "Vegetarian"]) {
      const res = await t.api.post("/api/eval/token").send({ diet, allergens: [], city: "Pune" });
      expect(res.status, diet).toBe(201);
    }
  });

  it("rejects bad profiles with a clear message", async () => {
    const res = await t.api.post("/api/eval/token").send({ diet: "carnivore", allergens: ["kiwi"], city: "Paris" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.message).toMatch(/diet/);
    expect(res.body.error.message).toMatch(/kiwi/);
    expect(res.body.error.message).toMatch(/city/);
  });

  it("can be disabled", async () => {
    const off = await setupApp({ evalTokensEnabled: false });
    expect((await off.api.post("/api/eval/token").send({ diet: "veg", allergens: [], city: "Pune" })).status).toBe(404);
    await off.close();
  });
});

describe("signup, login, logout", () => {
  const email = `asha+${Date.now()}@example.com`;

  it("signs up with a profile and sets an httpOnly session cookie", async () => {
    const res = await t.api.post("/api/auth/signup").send({ email, password: "correct horse", name: "Asha", profile });
    expect(res.status).toBe(201);
    expect(res.headers["set-cookie"]?.[0]).toMatch(/twg_session=twg_.*HttpOnly/);

    const me = await t.api.get("/api/me").set("Cookie", res.headers["set-cookie"]!);
    expect(me.body).toMatchObject({
      email,
      name: "Asha",
      profile: { diet: "jain", allergens: ["peanut"], budget: 400, city: "Bengaluru", address: { text: "12 MG Road, Bengaluru" } },
    });
  });

  it("refuses a duplicate email, case-insensitively", async () => {
    const res = await t.api.post("/api/auth/signup").send({ email: email.toUpperCase(), password: "another one", name: "X", profile });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EMAIL_TAKEN");
  });

  it("logs in, and rejects a wrong password without saying which part was wrong", async () => {
    expect((await t.api.post("/api/auth/login").send({ email, password: "correct horse" })).status).toBe(200);
    const bad = await t.api.post("/api/auth/login").send({ email, password: "wrong" });
    const unknown = await t.api.post("/api/auth/login").send({ email: "nobody@example.com", password: "wrong" });
    expect(bad.status).toBe(401);
    expect(unknown.body).toEqual(bad.body);
  });

  it("logout revokes the token", async () => {
    const { body } = await t.api.post("/api/auth/login").send({ email, password: "correct horse" });
    const h = { Authorization: `Bearer ${body.token}` };
    expect((await t.api.post("/api/auth/logout").set(h)).status).toBe(204);
    expect((await t.api.get("/api/me").set(h)).status).toBe(401);
  });

  it("updates the profile; changing city resets the address to the new city", async () => {
    const u = await t.newUser({ diet: "veg", allergens: [], city: "Pune" });
    const res = await u.patch("/api/me/profile", { allergens: ["milk"], city: "Mumbai", budget: null });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ allergens: ["dairy"], city: "Mumbai", budget: null, address: { text: "Mumbai city centre" } });
  });

  it("issues, lists and revokes personal MCP tokens", async () => {
    const u = await t.newUser();
    const created = await u.post("/api/me/tokens", { label: "Claude Desktop" });
    expect(created.status).toBe(201);
    const list = await u.get("/api/me/tokens");
    expect(list.body.tokens).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(created.body.token);
    expect((await t.api.get("/api/cart").set("Authorization", `Bearer ${created.body.token}`)).status).toBe(200);
    expect((await u.del(`/api/me/tokens/${created.body.id}`)).status).toBe(204);
    expect((await t.api.get("/api/cart").set("Authorization", `Bearer ${created.body.token}`)).status).toBe(401);
  });
});

describe("authentication", () => {
  it.each([
    ["no header", undefined],
    ["garbage", "Bearer nope"],
    ["unknown token", "Bearer twg_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"],
    ["wrong scheme", "Basic dXNlcjpwYXNz"],
  ])("rejects %s with 401", async (_label, header) => {
    const req = t.api.get("/api/cart");
    const res = await (header ? req.set("Authorization", header) : req);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
    expect(res.headers["www-authenticate"]).toMatch(/Bearer/);
  });

  it("rejects an expired token", async () => {
    const u = await t.newUser();
    const realNow = t.ctx.now;
    t.ctx.now = () => new Date(Date.now() + t.ctx.config.evalTokenTtlMs + 1000);
    try {
      expect((await u.get("/api/me")).status).toBe(401);
    } finally {
      t.ctx.now = realNow;
    }
  });
});

describe("works over plain HTTP as well as HTTPS", () => {
  // A Secure cookie over HTTP is dropped by the browser (sign-in silently fails), and
  // upgrade-insecure-requests makes the page load blank on any non-localhost http:// address.
  let prod: Awaited<ReturnType<typeof setupApp>>;
  beforeAll(async () => {
    prod = await setupApp({ isProduction: true, trustProxy: true });
  });
  afterAll(() => prod.close());

  it("sets the session cookie Secure only when the request came over HTTPS", async () => {
    const http = await prod.api.post("/api/auth/demo").send({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 });
    expect(http.status).toBe(201);
    expect(http.headers["set-cookie"]?.[0]).not.toMatch(/Secure/);

    const https = await prod.api
      .post("/api/auth/demo")
      .set("X-Forwarded-Proto", "https")
      .send({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 });
    expect(https.headers["set-cookie"]?.[0]).toMatch(/Secure/);
  });

  it("does not tell the browser to upgrade the page's requests to https", async () => {
    const res = await prod.api.get("/api/health");
    expect(res.headers["content-security-policy"]).toBeDefined();
    expect(res.headers["content-security-policy"]).not.toMatch(/upgrade-insecure-requests/);
  });
});
