import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { CITY_CENTROIDS, DomainError, type Allergen, type City, type UserProfile } from "@twiggy/core";
import { schema } from "@twiggy/db";
import { DUMMY_PASSWORD_HASH, hashPassword, hashToken, newApiToken, verifyPassword } from "../auth/crypto";
import type { AppContext } from "../context";
import type { ProfileInput, ProfilePatch } from "../schemas";

const { users, profiles, apiTokens } = schema;

export interface AuthedUser {
  id: string;
  email: string;
  name: string;
  isEval: boolean;
  tokenId: string;
}

export interface ProfileView {
  diet: UserProfile["diet"];
  allergens: Allergen[];
  budget: number | null;
  city: string;
  address: { text: string; lat: number; lng: number };
}

type TokenKind = "session" | "personal" | "eval";

function profileRow(userId: string, p: ProfileInput) {
  const centre = CITY_CENTROIDS[p.city as City];
  return {
    userId,
    diet: p.diet,
    allergens: p.allergens,
    budget: p.budget ?? null,
    city: p.city,
    addressText: p.address_text ?? `${p.city} city centre`,
    lat: p.lat ?? centre.lat,
    lng: p.lng ?? centre.lng,
  };
}

export async function issueToken(ctx: AppContext, userId: string, kind: TokenKind, label: string, ttlMs: number | null) {
  const t = newApiToken();
  const expiresAt = ttlMs == null ? null : new Date(ctx.now().getTime() + ttlMs);
  const [row] = await ctx.db
    .insert(apiTokens)
    .values({ userId, tokenHash: t.hash, prefix: t.prefix, kind, label, expiresAt })
    .returning({ id: apiTokens.id });
  return { token: t.token, id: row!.id, prefix: t.prefix, expires_at: expiresAt?.toISOString() ?? null };
}

export async function signup(ctx: AppContext, input: { email: string; password: string; name: string; profile: ProfileInput }) {
  const passwordHash = await hashPassword(input.password);
  const userId = await ctx.db.transaction(async (tx) => {
    const existing = await tx.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${input.email}`);
    if (existing.length) throw new DomainError("EMAIL_TAKEN", "An account with this email already exists.");
    const [u] = await tx.insert(users).values({ email: input.email, name: input.name, passwordHash }).returning({ id: users.id });
    await tx.insert(profiles).values(profileRow(u!.id, input.profile));
    return u!.id;
  });
  const session = await issueToken(ctx, userId, "session", "web session", ctx.config.sessionTtlMs);
  return { user_id: userId, ...session };
}

export async function login(ctx: AppContext, input: { email: string; password: string }) {
  const [u] = await ctx.db
    .select({ id: users.id, passwordHash: users.passwordHash })
    .from(users)
    .where(sql`lower(${users.email}) = ${input.email}`);
  // Always run scrypt, so response time does not reveal whether the email exists.
  const ok = await verifyPassword(input.password, u?.passwordHash ?? DUMMY_PASSWORD_HASH);
  if (!u || !u.passwordHash || !ok) throw new DomainError("INVALID_CREDENTIALS", "Wrong email or password.");
  const session = await issueToken(ctx, u.id, "session", "web session", ctx.config.sessionTtlMs);
  return { user_id: u.id, ...session };
}

/** POST /api/eval/token: a fresh, isolated user with the given profile, and a bearer token for /mcp. */
export async function createEvalUser(
  ctx: AppContext,
  p: { diet: ProfileInput["diet"]; allergens: Allergen[]; city: City; budget?: number | null; address_text?: string; name?: string },
) {
  const id = randomUUID();
  await ctx.db.transaction(async (tx) => {
    await tx.insert(users).values({ id, email: `eval+${id}@twiggy.test`, name: p.name ?? "Eval User", isEval: true });
    await tx.insert(profiles).values(profileRow(id, { diet: p.diet, allergens: p.allergens, city: p.city, budget: p.budget, address_text: p.address_text }));
  });
  const t = await issueToken(ctx, id, "eval", "eval", ctx.config.evalTokenTtlMs);
  return { token: t.token, user_id: id, expires_at: t.expires_at, profile: await getProfile(ctx, id) };
}

/** Resolve a bearer token to its user. Returns null for unknown, revoked or expired tokens. */
export async function authenticate(ctx: AppContext, token: string): Promise<AuthedUser | null> {
  if (!token.startsWith("twg_") || token.length > 200) return null;
  const now = ctx.now();
  const [row] = await ctx.db
    .select({ tokenId: apiTokens.id, id: users.id, email: users.email, name: users.name, isEval: users.isEval, lastUsedAt: apiTokens.lastUsedAt })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(and(eq(apiTokens.tokenHash, hashToken(token)), isNull(apiTokens.revokedAt), or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, now))));
  if (!row) return null;
  // Touch last_used_at at most once a minute to keep auth cheap.
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > 60_000) {
    await ctx.db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, row.tokenId));
  }
  return { id: row.id, email: row.email, name: row.name, isEval: row.isEval, tokenId: row.tokenId };
}

export async function revokeToken(ctx: AppContext, userId: string, tokenId: string): Promise<boolean> {
  const r = await ctx.db
    .update(apiTokens)
    .set({ revokedAt: ctx.now() })
    .where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)))
    .returning({ id: apiTokens.id });
  return r.length > 0;
}

export async function listTokens(ctx: AppContext, userId: string) {
  const rows = await ctx.db
    .select({ id: apiTokens.id, kind: apiTokens.kind, label: apiTokens.label, prefix: apiTokens.prefix, created_at: apiTokens.createdAt, last_used_at: apiTokens.lastUsedAt, expires_at: apiTokens.expiresAt })
    .from(apiTokens)
    .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt), eq(apiTokens.kind, "personal")))
    .orderBy(desc(apiTokens.createdAt));
  return rows;
}

export async function getProfile(ctx: AppContext, userId: string): Promise<ProfileView> {
  const [p] = await ctx.db.select().from(profiles).where(eq(profiles.userId, userId));
  if (!p) throw new DomainError("NOT_FOUND", "Profile not found.");
  return {
    diet: p.diet,
    allergens: p.allergens as Allergen[],
    budget: p.budget,
    city: p.city,
    address: { text: p.addressText, lat: p.lat, lng: p.lng },
  };
}

/** The profile in the shape the safety rules take. */
export async function getSafetyProfile(ctx: AppContext, userId: string): Promise<UserProfile> {
  const p = await getProfile(ctx, userId);
  return { diet: p.diet, allergens: p.allergens, budget: p.budget, city: p.city, address: p.address };
}

export async function updateProfile(ctx: AppContext, userId: string, patch: ProfilePatch): Promise<ProfileView> {
  const current = await getProfile(ctx, userId);
  const cityChanged = patch.city != null && patch.city !== current.city;
  const merged: ProfileInput = {
    diet: patch.diet ?? current.diet,
    allergens: patch.allergens ?? current.allergens,
    budget: patch.budget === undefined ? current.budget : patch.budget,
    city: patch.city ?? (current.city as City),
    // Moving city without a new address resets the address to the new city centre.
    address_text: patch.address_text ?? (cityChanged ? undefined : current.address.text),
    lat: patch.lat ?? (cityChanged ? undefined : current.address.lat),
    lng: patch.lng ?? (cityChanged ? undefined : current.address.lng),
  };
  const { userId: _, ...row } = profileRow(userId, merged);
  await ctx.db.update(profiles).set({ ...row, updatedAt: ctx.now() }).where(eq(profiles.userId, userId));
  return getProfile(ctx, userId);
}
