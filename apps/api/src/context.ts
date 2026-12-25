import { EventEmitter } from "node:events";
import type { OrderStatus } from "@twiggy/core";
import type { Db } from "@twiggy/db";
import type { Catalog } from "./catalog";
import type { Config } from "./config";
import type { ModelClient } from "./agent/model";

export interface OrderStatusEvent {
  orderId: string;
  userId: string;
  status: OrderStatus;
  at: string;
}

/** In-process pub/sub for order status changes (feeds SSE tracking). */
export class EventBus extends EventEmitter {
  constructor() {
    super();
    // One listener per open order stream (a user may have several tabs).
    this.setMaxListeners(0);
  }

  publishOrderStatus(e: OrderStatusEvent) {
    this.emit(`order:${e.userId}`, e);
  }
  onUserOrders(userId: string, fn: (e: OrderStatusEvent) => void): () => void {
    this.on(`order:${userId}`, fn);
    return () => this.off(`order:${userId}`, fn);
  }
}

/** Everything a service needs. Built once per process and passed down explicitly. */
export interface AppContext {
  db: Db;
  catalog: Catalog;
  config: Config;
  bus: EventBus;
  /** Injectable clock, so tests can pin opening hours and expiry. */
  now: () => Date;
  /** Genie's model; tests inject a scripted one. Defaults to Claude. */
  genie?: { model?: ModelClient };
}
