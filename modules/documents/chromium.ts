import { copyFile, mkdir, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Convertisseur } from "@/modules/documents/gotenberg";

// Conversion HTML → PDF par un Chromium lancé dans la fonction elle-même :
// l'instance sans Gotenberg (préproduction sur Vercel). Mêmes réglages que
// Gotenberg (A4, marges et format du CSS, fonds imprimés, pied de page), sans
// le PDF/A : le document est un PDF ordinaire. Comme dans Gotenberg, le
// navigateur ne charge rien d'extérieur (seules les données incorporées
// passent) et n'exécute aucun script. Sans dépendance à Next.
//
// Le Chromium vient de @sparticuz/chromium (fait pour les fonctions sans
// serveur), ou de SIRI_CHROMIUM (chemin d'un Chromium installé : poste de
// développement, CI). Les polices des gabarits (Liberation, licence OFL,
// modules/documents/polices) sont ajoutées à celles du Chromium sans serveur,
// qui n'a qu'Open Sans.

const POLICES = join(process.cwd(), "modules", "documents", "polices");

/** Copie les polices des gabarits là où le Chromium sans serveur les cherche (/tmp/fonts). */
async function installerPolices(): Promise<void> {
  const cible = join(tmpdir(), "fonts", "siri");
  try {
    await stat(join(cible, "LiberationSerif-Regular.ttf"));
    return;
  } catch {
    // pas encore installées sur cette instance
  }
  await mkdir(cible, { recursive: true });
  for (const f of await readdir(POLICES)) {
    if (f.endsWith(".ttf")) await copyFile(join(POLICES, f), join(cible, f));
  }
}

async function lancer(executable: string | undefined, delaiMs: number) {
  const { default: puppeteer } = await import("puppeteer-core");
  if (executable) {
    return puppeteer.launch({ executablePath: executable, headless: true, args: ["--no-sandbox", "--disable-gpu"], timeout: delaiMs });
  }
  const { default: chromium } = await import("@sparticuz/chromium");
  chromium.setGraphicsMode = false;
  const executablePath = await chromium.executablePath();
  await installerPolices();
  return puppeteer.launch({ executablePath, headless: "shell", args: chromium.args, timeout: delaiMs });
}

export function chromium(o: { executable?: string; delaiMs?: number } = {}): Convertisseur {
  const delaiMs = o.delaiMs ?? 60_000;
  const executable = o.executable ?? (process.env.SIRI_CHROMIUM || undefined);
  return async (c) => {
    const navigateur = await lancer(executable, delaiMs);
    try {
      const page = await navigateur.newPage();
      await page.setJavaScriptEnabled(false);
      await page.setRequestInterception(true);
      page.on("request", (r) => {
        const u = r.url();
        if (u.startsWith("data:") || u === "about:blank") void r.continue();
        else void r.abort("blockedbyclient");
      });
      await page.setContent(c.html, { waitUntil: "load", timeout: delaiMs });
      const pdf = await page.pdf({
        width: "8.27in",
        height: "11.7in",
        margin: { top: "0", bottom: "0", left: "0", right: "0" },
        preferCSSPageSize: true,
        printBackground: true,
        displayHeaderFooter: true,
        headerTemplate: "<span></span>",
        footerTemplate: c.pied,
        timeout: delaiMs,
      });
      if (pdf.length < 5 || new TextDecoder().decode(pdf.subarray(0, 5)) !== "%PDF-") throw new Error("Chromium n'a pas rendu de PDF.");
      return new Uint8Array(pdf);
    } finally {
      await navigateur.close().catch(() => {});
    }
  };
}
