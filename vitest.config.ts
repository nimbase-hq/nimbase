import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    testTimeout: 30000,
    projects: [
      { extends: true, test: { name: "node", include: ["tests/*.test.ts"] } },
      {
        extends: true,
        test: {
          name: "web",
          environment: "jsdom",
          include: ["tests/web/*.test.tsx"],
        },
      },
    ],
  },
});
