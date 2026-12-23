/**
 * Node 18 does not expose Web Crypto as a global (Node ≥ 19 does); the MCP SDK relies on it.
 * Deploy on Node 22; this keeps local development on Node 18 working.
 */
import { webcrypto } from "node:crypto";

if (!globalThis.crypto) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
}
