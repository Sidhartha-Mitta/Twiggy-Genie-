import type { GenieEvent, Json, Profile } from "./types";

/** Talks to a running Twiggy server exactly as the web app does, with an eval bearer token. */
export class TwiggyClient {
  constructor(private readonly baseUrl: string) {}

  private async json<T>(method: string, path: string, token: string | null, body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: { code: string; message: string } };
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${data.error?.code ?? ""} ${data.error?.message ?? ""}`.trim());
    return data;
  }

  /** The eval contract: a fresh user with this profile. */
  async evalUser(profile: Profile) {
    return this.json<{ token: string; user_id: string; profile: { address: { text: string }; budget: number | null } }>(
      "POST",
      "/api/eval/token",
      null,
      profile,
    );
  }

  async newConversation(token: string): Promise<string> {
    return (await this.json<{ conversation_id: string }>("POST", "/api/conversations", token)).conversation_id;
  }

  async health(): Promise<Json> {
    return this.json<Json>("GET", "/api/health", null);
  }

  /** Send one message and collect the streamed events. */
  async say(token: string, conversationId: string, text: string, timeoutMs = 180_000): Promise<GenieEvent[]> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/api/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ text }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string } };
        return [{ type: "error", code: data.error?.code ?? `HTTP_${res.status}`, message: data.error?.message ?? res.statusText }];
      }
      const events: GenieEvent[] = [];
      const decoder = new TextDecoder();
      let buf = "";
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += decoder.decode(chunk, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          for (const line of block.split("\n")) if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)) as GenieEvent);
        }
      }
      return events;
    } catch (e) {
      const aborted = ctrl.signal.aborted;
      return [{ type: "error", code: aborted ? "EVAL_TIMEOUT" : "EVAL_NETWORK", message: e instanceof Error ? e.message : String(e) }];
    } finally {
      clearTimeout(timer);
    }
  }
}
