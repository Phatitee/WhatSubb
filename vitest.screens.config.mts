import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["tests/screens/*.test.ts"], testTimeout: 240000, hookTimeout: 180000 } });
