import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the API runs on :4000; proxying keeps the web app same-origin, so the
// session cookie just works. In production the API serves the built app itself.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 3001,
    proxy: { "/api": { target: process.env.API_URL ?? "http://localhost:4000", changeOrigin: false } },
  },
  build: { outDir: "dist", sourcemap: true },
});
