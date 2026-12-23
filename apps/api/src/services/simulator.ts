import { and, eq, isNotNull, lte } from "drizzle-orm";
import { nextStatus, nextTransitionAt, type OrderStatus } from "@twiggy/core";
import { schema } from "@twiggy/db";
import type { AppContext, OrderStatusEvent } from "../context";

const { orders, orderEvents } = schema;

/**
 * Advance every order whose next transition is due. Catches up correctly after downtime:
 * each step is timestamped when it was due, not when the ticker noticed.
 * Rows are claimed with SKIP LOCKED, so several API instances can run the ticker safely.
 */
export async function advanceDueOrders(ctx: AppContext, opts: { orderId?: string } = {}): Promise<number> {
  const now = ctx.now();
  const published: OrderStatusEvent[] = [];

  await ctx.db.transaction(async (tx) => {
    const due = await tx
      .select()
      .from(orders)
      .where(and(isNotNull(orders.nextTransitionAt), lte(orders.nextTransitionAt, now), opts.orderId ? eq(orders.id, opts.orderId) : undefined))
      .orderBy(orders.nextTransitionAt)
      .limit(200)
      .for("update", { skipLocked: true });

    for (const o of due) {
      let status: OrderStatus = o.status;
      let enteredAt = o.statusChangedAt;
      let dueAt: Date | null = o.nextTransitionAt;
      while (dueAt && dueAt <= now) {
        const next = nextStatus(status);
        if (!next) {
          dueAt = null;
          break;
        }
        status = next;
        enteredAt = dueAt;
        await tx.insert(orderEvents).values({ orderId: o.id, status, at: enteredAt });
        published.push({ orderId: o.id, userId: o.userId, status, at: enteredAt.toISOString() });
        dueAt = nextTransitionAt(status, enteredAt, o, ctx.config.simSpeed);
      }
      await tx.update(orders).set({ status, statusChangedAt: enteredAt, nextTransitionAt: dueAt }).where(eq(orders.id, o.id));
    }
  });

  for (const e of published) ctx.bus.publishOrderStatus(e);
  return published.length;
}

/** Start the background ticker. Returns a stop function. */
export function startSimulator(ctx: AppContext, log: (msg: string) => void = () => {}): () => void {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const n = await advanceDueOrders(ctx);
      if (n) log(`simulator: ${n} status change(s)`);
    } catch (e) {
      log(`simulator error: ${(e as Error).message}`);
    } finally {
      running = false;
    }
  }, ctx.config.simTickMs);
  timer.unref();
  return () => clearInterval(timer);
}
