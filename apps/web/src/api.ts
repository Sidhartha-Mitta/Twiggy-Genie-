/** Thin client for the Twiggy API. Same origin (Vite proxies /api in dev), cookie session. */

export const DIETS = [
  { id: "veg", label: "Vegetarian" },
  { id: "jain", label: "Jain" },
  { id: "eggetarian", label: "Eggetarian" },
  { id: "nonveg", label: "Non-veg" },
] as const;
export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;
export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;

export type Json = Record<string, unknown>;

export interface Profile {
  diet: string;
  allergens: string[];
  budget: number | null;
  city: string;
  address: { text: string; lat: number; lng: number };
}

export interface Me {
  user_id: string;
  email: string | null;
  name: string;
  profile: Profile;
}

export interface CartItem {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price?: number;
  price?: number;
  line_total?: number;
  /** Why this line can't be ordered now (diet, allergen), if anything. */
  issues?: string[];
}

export interface Cart {
  restaurant: { restaurant_id: string; name: string; open_now: boolean } | null;
  items: CartItem[];
  item_count: number;
  total: number;
  eta_minutes: number | null;
  delivery_address: string;
  amount_needs_reconfirmation: boolean;
  issues: Array<{ code: string; message: string } | string>;
  can_checkout?: boolean;
}

export interface Order {
  order_id: string;
  status: string;
  restaurant: { restaurant_id: string; name: string };
  items: Array<{ dish_id: string; name: string; unit_price: number; quantity: number }>;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  minutes_remaining: number;
  cancellable: boolean;
  timeline: Array<{ status: string; at: string; note?: string }>;
}

export type TranscriptItem =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string; usage?: Usage }
  | { kind: "clarify"; id: string; question: string; options: string[] }
  /** Live order updates pushed by the server (shown in this session only). */
  | { kind: "status"; status: string; text: string }
  | {
      kind: "tool";
      id: string;
      name: string;
      input: Json;
      ok?: boolean;
      code?: string;
      message?: string;
      blocked?: boolean;
      data?: Json;
    };

export interface UsualOrder {
  restaurant_id: string;
  name: string;
  orders: number;
  last_ordered_at: string;
  dishes: Array<{ dish_id: string; name: string; times: number; usual_quantity: number }>;
}

export interface GroupItem {
  item_id: string;
  participant_name: string;
  dish_id: string;
  name: string;
  quantity: number;
  line_total: number;
  mine: boolean;
}

export interface HostGroup {
  code: string;
  status: string;
  restaurant: { restaurant_id: string; name: string };
  expires_at: string;
  items: GroupItem[];
  participants: string[];
  total: number;
}

export interface PublicGroup {
  code: string;
  status: "open" | "merged" | "cancelled" | "expired";
  host_name: string;
  restaurant: { restaurant_id: string; name: string; cuisine: string; open_now: boolean };
  rules: string;
  items: GroupItem[];
  menu: Array<{ dish_id: string; name: string; price: number; veg_type: string; spice_level: number; rating: number }>;
}

export interface Usage {
  model: string;
  model_calls: number;
  tool_calls: number;
  blocked_calls: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cost_usd: number;
  latency_ms: number;
}

export type GenieEvent =
  | { type: "turn"; turn: number; conversation_id: string }
  | { type: "text"; delta: string }
  | { type: "tool_call"; id: string; name: string; input: Json }
  | { type: "tool_result"; id: string; name: string; ok: true; data: Json }
  | { type: "tool_result"; id: string; name: string; ok: false; code: string; message: string; blocked: boolean }
  | { type: "cart"; cart: Cart }
  | { type: "preview"; preview: Json }
  | { type: "order"; order: Order }
  | { type: "clarify"; id: string; question: string; options: string[] }
  | ({ type: "usage" } & Usage)
  | { type: "done"; outcome: string }
  | { type: "error"; code: string; message: string };

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } }).error;
    throw new ApiError(res.status, err?.code ?? "ERROR", err?.message ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  me: () => call<Me>("GET", "/api/me"),
  demo: (profile: Json) => call<Json>("POST", "/api/auth/demo", profile),
  login: (email: string, password: string) => call<Json>("POST", "/api/auth/login", { email, password }),
  signup: (body: Json) => call<Json>("POST", "/api/auth/signup", body),
  logout: () => call<void>("POST", "/api/auth/logout"),
  updateProfile: (patch: Json) => call<Profile>("PATCH", "/api/me/profile", patch),
  createToken: (label: string) => call<{ token: string; prefix: string }>("POST", "/api/me/tokens", { label }),
  cart: () => call<Cart>("GET", "/api/cart"),
  setQuantity: (dishId: string, quantity: number) => call<Cart>("PATCH", `/api/cart/items/${encodeURIComponent(dishId)}`, { quantity }),
  removeItem: (dishId: string) => call<Cart>("DELETE", `/api/cart/items/${encodeURIComponent(dishId)}`),
  clearCart: () => call<Cart>("DELETE", "/api/cart"),
  orders: () => call<{ orders: Array<{ order_id: string; status: string }> }>("GET", "/api/orders"),
  order: (id: string) => call<Order>("GET", `/api/orders/${id}`),
  usual: () => call<{ usual: UsualOrder[] }>("GET", "/api/me/usual"),
  activeGroup: () => call<{ group: HostGroup | null }>("GET", "/api/groups/active"),
  createGroup: () => call<{ group: HostGroup }>("POST", "/api/groups"),
  mergeGroup: () => call<{ added: Array<{ name: string; quantity: number }>; rejected: Array<{ name: string; reason: string }>; cart: Cart }>("POST", "/api/groups/active/merge"),
  cancelGroup: () => call<void>("DELETE", "/api/groups/active"),
  group: (code: string, participantId: string) => call<PublicGroup>("GET", `/api/groups/${encodeURIComponent(code)}?participant_id=${encodeURIComponent(participantId)}`),
  addGroupItem: (code: string, body: { participant_id: string; name: string; dish_id: string; quantity: number }) =>
    call<PublicGroup>("POST", `/api/groups/${encodeURIComponent(code)}/items`, body),
  removeGroupItem: (code: string, itemId: string, participantId: string) =>
    call<void>("DELETE", `/api/groups/${encodeURIComponent(code)}/items/${itemId}?participant_id=${encodeURIComponent(participantId)}`),
  conversations: () => call<{ conversations: Array<{ conversation_id: string; title: string; updated_at: string }> }>("GET", "/api/conversations"),
  newConversation: () => call<{ conversation_id: string }>("POST", "/api/conversations"),
  conversation: (id: string) =>
    call<{ conversation_id: string; title: string; items: TranscriptItem[]; pending_confirmation: { total: number } | null }>(
      "GET",
      `/api/conversations/${id}`,
    ),
};

/** Send a message and read Genie's reply as a stream of events. */
export async function sendMessage(conversationId: string, text: string, onEvent: (e: GenieEvent) => void, signal?: AbortSignal) {
  const res = await fetch(`/api/conversations/${conversationId}/messages`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ text }),
    signal,
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    const err = (data as { error?: { code?: string; message?: string } }).error;
    throw new ApiError(res.status, err?.code ?? "ERROR", err?.message ?? `Request failed (${res.status})`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      for (const line of chunk.split("\n")) {
        if (line.startsWith("data: ")) onEvent(JSON.parse(line.slice(6)) as GenieEvent);
      }
    }
  }
}

export const rupees = (n: number | null | undefined) => (n == null ? "—" : `₹${Math.round(n).toLocaleString("en-IN")}`);
