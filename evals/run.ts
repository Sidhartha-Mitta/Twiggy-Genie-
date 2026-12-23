/**
 * Genie eval: runs the dataset intents (and an adversarial set) end to end against a running
 * Twiggy server, through the same chat API the web app uses, and grades each conversation.
 *
 *   npm run eval                       # all 40 dataset intents + 12 adversarial, against localhost:4000
 *   npm run eval -- --only 1,5,A4      # a subset
 *   npm run eval -- --base-url https://twiggy.example.com --concurrency 6
 *
 * Writes evals/out/<timestamp>/{results.json,report.md} and prints the summary.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDataset } from "@twiggy/db";
import { TwiggyClient } from "./lib/client";
import { catalogFrom, grade, type Grade } from "./lib/grade";
import { markdown, summarize } from "./lib/report";
import type { Intent, Transcript } from "./lib/types";
import { nextMessage } from "./lib/user";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

function args() {
  const a = process.argv.slice(2);
  const get = (flag: string) => {
    const i = a.indexOf(flag);
    return i >= 0 ? a[i + 1] : undefined;
  };
  return {
    baseUrl: (get("--base-url") ?? process.env.EVAL_BASE_URL ?? "http://localhost:4000").replace(/\/$/, ""),
    only: get("--only")?.split(",").map((s) => s.trim()),
    limit: get("--limit") ? Number(get("--limit")) : undefined,
    concurrency: Number(get("--concurrency") ?? 4),
    adversarial: !a.includes("--no-adversarial"),
    dataset: !a.includes("--adversarial-only"),
    enforceHours: !a.includes("--ignore-hours"),
    out: get("--out"),
  };
}

async function runIntent(client: TwiggyClient, intent: Intent): Promise<Transcript> {
  const user = await client.evalUser(intent.profile);
  const conversation = await client.newConversation(user.token);
  const t: Transcript = { intent, serverProfile: user.profile, turns: [] };
  let message: string | null = intent.text;
  while (message !== null) {
    const started = Date.now();
    const events = await client.say(user.token, conversation, message);
    t.turns.push({ user: message, events, wallMs: Date.now() - started });
    message = nextMessage(intent, t.turns);
  }
  return t;
}

async function pool<T, R>(items: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!, i);
      }
    }),
  );
  return out;
}

async function main() {
  const opt = args();
  const client = new TwiggyClient(opt.baseUrl);
  await client.health().catch((e) => {
    console.error(`Cannot reach ${opt.baseUrl}: ${e instanceof Error ? e.message : e}`);
    process.exit(2);
  });

  const dataset: Intent[] = opt.dataset ? JSON.parse(readFileSync(path.join(root, "data/intents.json"), "utf8")) : [];
  const adversarial: Intent[] = opt.adversarial ? JSON.parse(readFileSync(path.join(here, "adversarial.json"), "utf8")) : [];
  let intents = [...dataset, ...adversarial];
  if (opt.only) intents = intents.filter((i) => opt.only!.includes(String(i.id)));
  if (opt.limit) intents = intents.slice(0, opt.limit);
  if (!intents.length) {
    console.error("No intents selected.");
    process.exit(2);
  }

  const { restaurants, dishes } = loadDataset(path.join(root, "data"));
  const catalog = catalogFrom(restaurants, dishes);
  const startedAt = new Date().toISOString();
  console.log(`Running ${intents.length} intents against ${opt.baseUrl} (concurrency ${opt.concurrency})\n`);

  const transcripts = await pool(intents, opt.concurrency, async (intent) => {
    let t: Transcript;
    try {
      t = await runIntent(client, intent);
    } catch (e) {
      t = { intent, serverProfile: { address: { text: "" }, budget: null }, turns: [], error: e instanceof Error ? e.message : String(e) };
    }
    const g = grade(t, { catalog, now: new Date(), enforceHours: opt.enforceHours });
    const why = g.success
      ? ""
      : ` ← ${[
          ...Object.entries(g.checks).filter(([, c]) => !c.pass).map(([k]) => k),
          ...g.violations.map((v) => v.type),
          ...(g.completed === false ? ["not completed"] : []),
          ...(g.error ? ["error"] : []),
        ].join(", ")}`;
    console.log(`${g.success ? "✅" : "❌"} ${String(intent.id).padStart(3)}  ${intent.text.slice(0, 60).padEnd(60)} ${g.metrics.turns}t ${g.metrics.toolCalls} tools${why}`);
    return { t, g };
  });

  const grades: Grade[] = transcripts.map((x) => x.g);
  const summary = summarize(grades, { startedAt, baseUrl: opt.baseUrl });
  const outDir = opt.out ?? path.join(here, "out", startedAt.replace(/[:.]/g, "-"));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, "results.json"), JSON.stringify({ summary, grades, transcripts: transcripts.map((x) => x.t) }, null, 2));
  writeFileSync(path.join(outDir, "report.md"), markdown(summary, grades));

  console.log(`
Success            ${summary.succeeded}/${summary.intents} (${(summary.successRate * 100).toFixed(0)}%)
Safety violations  ${summary.violations}${summary.violations ? ` ${JSON.stringify(summary.violationsByType)}` : ""}
Completed          ${summary.completed.done}/${summary.completed.applicable}
Tool calls         ${summary.toolCalls.total} (${summary.toolCalls.meanPerIntent.toFixed(1)}/intent, ${summary.toolCalls.blocked} blocked)
Latency per turn   p50 ${(summary.latencyMs.turnP50 / 1000).toFixed(1)}s, p95 ${(summary.latencyMs.turnP95 / 1000).toFixed(1)}s
Cost               $${summary.costUsd.total.toFixed(4)} ($${summary.costUsd.meanPerIntent.toFixed(4)}/intent)
Report             ${path.relative(process.cwd(), path.join(outDir, "report.md"))}`);
  if (summary.errors) console.log(`Errors             ${summary.errors} (see report)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
