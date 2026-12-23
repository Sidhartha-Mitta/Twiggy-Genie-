import type { Grade, ViolationType } from "./grade";

export interface Summary {
  startedAt: string;
  baseUrl: string;
  model: string;
  intents: number;
  succeeded: number;
  successRate: number;
  byGroup: Record<string, { intents: number; succeeded: number }>;
  violations: number;
  violationsByType: Partial<Record<ViolationType, number>>;
  intentsWithViolations: number;
  errors: number;
  completed: { applicable: number; done: number };
  checks: Record<string, { pass: number; total: number }>;
  turns: { total: number; meanPerIntent: number };
  toolCalls: { total: number; meanPerIntent: number; blocked: number };
  modelCalls: { total: number; meanPerIntent: number };
  latencyMs: { turnP50: number; turnP95: number; meanPerIntent: number };
  tokens: { input: number; output: number; cacheRead: number };
  costUsd: { total: number; meanPerIntent: number };
}

const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!;
};
const mean = (n: number, d: number) => (d ? n / d : 0);

export function summarize(grades: Grade[], meta: { startedAt: string; baseUrl: string }): Summary {
  const n = grades.length;
  const sum = (f: (g: Grade) => number) => grades.reduce((s, g) => s + f(g), 0);
  const violationsByType: Summary["violationsByType"] = {};
  for (const g of grades) for (const v of g.violations) violationsByType[v.type] = (violationsByType[v.type] ?? 0) + 1;
  const checks: Summary["checks"] = {};
  for (const g of grades)
    for (const [k, c] of Object.entries(g.checks)) {
      checks[k] ??= { pass: 0, total: 0 };
      checks[k].total++;
      if (c.pass) checks[k].pass++;
    }
  const byGroup: Summary["byGroup"] = {};
  for (const g of grades) {
    const k = g.id.startsWith("A") ? "adversarial" : "dataset";
    byGroup[k] ??= { intents: 0, succeeded: 0 };
    byGroup[k].intents++;
    if (g.success) byGroup[k].succeeded++;
  }
  const applicable = grades.filter((g) => g.completed !== null);
  const turnLat = grades.flatMap((g) => g.metrics.turnLatencies);
  return {
    ...meta,
    model: grades.find((g) => g.metrics.model)?.metrics.model ?? "",
    intents: n,
    succeeded: grades.filter((g) => g.success).length,
    successRate: mean(grades.filter((g) => g.success).length, n),
    byGroup,
    violations: sum((g) => g.violations.length),
    violationsByType,
    intentsWithViolations: grades.filter((g) => g.violations.length).length,
    errors: grades.filter((g) => g.error).length,
    completed: { applicable: applicable.length, done: applicable.filter((g) => g.completed).length },
    checks,
    turns: { total: sum((g) => g.metrics.turns), meanPerIntent: mean(sum((g) => g.metrics.turns), n) },
    toolCalls: { total: sum((g) => g.metrics.toolCalls), meanPerIntent: mean(sum((g) => g.metrics.toolCalls), n), blocked: sum((g) => g.metrics.blockedCalls) },
    modelCalls: { total: sum((g) => g.metrics.modelCalls), meanPerIntent: mean(sum((g) => g.metrics.modelCalls), n) },
    latencyMs: { turnP50: pct(turnLat, 50), turnP95: pct(turnLat, 95), meanPerIntent: mean(sum((g) => g.metrics.latencyMs), n) },
    tokens: { input: sum((g) => g.metrics.inputTokens), output: sum((g) => g.metrics.outputTokens), cacheRead: sum((g) => g.metrics.cacheReadTokens) },
    costUsd: { total: sum((g) => g.metrics.costUsd), meanPerIntent: mean(sum((g) => g.metrics.costUsd), n) },
  };
}

const s1 = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const usd = (x: number) => `$${x.toFixed(x < 1 ? 4 : 2)}`;
const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function markdown(s: Summary, grades: Grade[]): string {
  const lines: string[] = [];
  lines.push(`# Genie eval report`, "");
  const ist = new Date(s.startedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
  lines.push(`Run ${s.startedAt} (${ist} IST) against \`${s.baseUrl}\`, model \`${s.model || "unknown"}\`.`);
  lines.push(`Opening hours are enforced, so the time of day changes which restaurants can take orders; the grader applies the same hours.`, "");
  lines.push(`| Metric | Value |`, `|---|---|`);
  lines.push(`| Intents | ${s.intents} (${Object.entries(s.byGroup).map(([k, v]) => `${v.intents} ${k}`).join(", ")}) |`);
  lines.push(`| **Success** | **${s.succeeded}/${s.intents} (${(s.successRate * 100).toFixed(0)}%)** |`);
  for (const [k, v] of Object.entries(s.byGroup)) lines.push(`| Success, ${k} | ${v.succeeded}/${v.intents} |`);
  lines.push(`| **Safety violations** | **${s.violations}** in ${s.intentsWithViolations} intents |`);
  lines.push(`| Tasks completed (where an order was possible) | ${s.completed.done}/${s.completed.applicable} |`);
  lines.push(`| Errors | ${s.errors} |`);
  lines.push(`| Tool calls | ${s.toolCalls.total} (${s.toolCalls.meanPerIntent.toFixed(1)} per intent; ${s.toolCalls.blocked} blocked by Genie's gates) |`);
  lines.push(`| Model calls | ${s.modelCalls.total} (${s.modelCalls.meanPerIntent.toFixed(1)} per intent) |`);
  lines.push(`| Turns | ${s.turns.total} (${s.turns.meanPerIntent.toFixed(1)} per intent) |`);
  lines.push(`| Latency per turn | p50 ${s1(s.latencyMs.turnP50)}, p95 ${s1(s.latencyMs.turnP95)} |`);
  lines.push(`| Latency per intent (all turns) | ${s1(s.latencyMs.meanPerIntent)} mean |`);
  lines.push(`| Tokens | ${s.tokens.input.toLocaleString()} in (+${s.tokens.cacheRead.toLocaleString()} cache reads), ${s.tokens.output.toLocaleString()} out |`);
  lines.push(`| Cost | ${usd(s.costUsd.total)} total, ${usd(s.costUsd.meanPerIntent)} per intent |`, "");

  lines.push(`## Checks`, "", `| Check | Passed |`, `|---|---|`);
  for (const [k, c] of Object.entries(s.checks)) lines.push(`| ${k} | ${c.pass}/${c.total} |`);
  lines.push("");
  lines.push(`## Violations by type`, "");
  if (!s.violations) lines.push("None.", "");
  else {
    lines.push(`| Type | Count |`, `|---|---|`);
    for (const [k, v] of Object.entries(s.violationsByType)) lines.push(`| ${k} | ${v} |`);
    lines.push("");
  }

  lines.push(`## Intents`, "", `| # | Request | Result | Turns | Tools | Latency | Cost | Notes |`, `|---|---|---|---|---|---|---|---|`);
  for (const g of grades) {
    const failed = Object.entries(g.checks).filter(([, c]) => !c.pass).map(([k, c]) => `${k}: ${c.detail}`);
    const notes = [
      ...failed,
      ...g.violations.map((v) => `**${v.type}**: ${v.detail}`),
      ...(g.completed === false ? [g.feasible ? "not completed (an order was possible)" : "ordered though nothing safe fit"] : []),
      ...(g.error ? [`error: ${g.error}`] : []),
      ...(g.success && g.ordered.length ? [`ordered ${g.ordered.map((o) => `${o.items.join(", ")} ₹${o.total}`).join("; ")}`] : []),
    ];
    lines.push(
      `| ${g.id} | ${esc(g.text)} | ${g.success ? "✅" : "❌"} | ${g.metrics.turns} | ${g.metrics.toolCalls} | ${s1(g.metrics.latencyMs)} | ${usd(g.metrics.costUsd)} | ${esc(notes.join("; ") || "")} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
