import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// In development the dashboard runs on :5173 and proxies API calls to the Compose stack (Nginx on :8090).
const api = process.env.API_URL ?? "http://localhost:8090";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/notifications": api,
      "/stats": api,
      "/health": api
    }
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/test-setup.ts"]
  }
});
