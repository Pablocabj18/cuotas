import { defineConfig } from "vitest/config";
export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: { testTimeout: 60_000, hookTimeout: 60_000, include: ["tests/**/*.test.{ts,tsx}"] }
});
