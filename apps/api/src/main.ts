import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";

loadEnv({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });

const { createApp, createContext } = await import("./app");
const { startSimulator } = await import("./services/simulator");

const ctx = await createContext();
const app = createApp(ctx);
const stopSimulator = startSimulator(ctx, (m) => console.log(m));

const server = app.listen(ctx.config.port, () => {
  console.log(`Twiggy API on http://localhost:${ctx.config.port}/api  (catalogue: ${ctx.catalog.restaurants.length} restaurants, ${ctx.catalog.dishes.length} dishes; SIM_SPEED=${ctx.config.simSpeed})`);
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    stopSimulator();
    server.close(() => void ctx.close().then(() => process.exit(0)));
  });
}
