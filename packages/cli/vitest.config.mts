import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 60000,
    // Tests match plain CLI output. `lerna run test` (Nx) sets FORCE_COLOR,
    // which would otherwise wrap that output in ANSI codes.
    // MEGH_NO_UPDATE_CHECK keeps `megh doctor` from asking npm for new versions.
    env: { NO_COLOR: "1", MEGH_NO_UPDATE_CHECK: "1" },
  },
});
