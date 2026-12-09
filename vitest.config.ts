import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Les tests d'intégration lisent la même configuration que l'application.
for (const f of [".env.test.local", ".env.local"]) {
  if (existsSync(f)) {
    process.loadEnvFile(f);
    break;
  }
}

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
      // Hors de Next, « server-only » n'a pas de sens : les tests sont côté serveur.
      "server-only": fileURLToPath(new URL("./tests/vide.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
