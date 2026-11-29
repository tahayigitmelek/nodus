import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    env: {
      NODUS_AGENT: "test-agent",
      NODUS_SESSION: "test-session",
    },
  },
});
