// Fait tourner les scripts (pnpm echeancier, pnpm journal:verifier) sur le
// code de l'application, sans outil de compilation : Node lit le TypeScript
// tel quel ; ce chargeur résout les chemins « @/… » comme Next et les tests,
// les entrées de Next sans extension, et rend « server-only » inoffensif (un
// script est du côté serveur).

import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const racine = new URL("../", import.meta.url);

registerHooks({
  resolve(specifier, context, suivant) {
    if (specifier === "server-only") return { url: new URL("tests/vide.ts", racine).href, shortCircuit: true };
    // Les entrées de Next sans extension (« next/navigation », « next/headers »), que Node ne résout pas seul.
    if (/^next\/[a-z-]+$/.test(specifier)) return suivant(`${specifier}.js`, context);
    if (specifier.startsWith("@/")) {
      const chemin = fileURLToPath(new URL(specifier.slice(2), racine));
      for (const fin of ["", ".ts", ".tsx", "/index.ts"]) {
        if (existsSync(chemin + fin) && !chemin.endsWith("/")) {
          const cible = chemin + fin;
          if (fin || /\.(ts|tsx|mjs|js|json)$/.test(cible)) return { url: pathToFileURL(cible).href, shortCircuit: true };
        }
      }
    }
    return suivant(specifier, context);
  },
});
