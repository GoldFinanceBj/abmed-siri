import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { chromium } from "@/modules/documents/chromium";

// PDF par Chromium dans la fonction (préproduction sur Vercel, sans
// Gotenberg) : A4 et marges du CSS, pied de page, et rien d'extérieur — ni
// feuille de style, ni image, ni script. SIRI_CHROMIUM désigne un Chromium
// installé (poste de développement, CI) ; sans lui, ces tests sont sautés.

const CHROMIUM = process.env.SIRI_CHROMIUM;

describe.skipIf(!CHROMIUM)("PDF par Chromium", () => {
  it("produit un PDF A4 avec son pied de page, sans rien charger d'extérieur ni exécuter de script", async () => {
    let appels = 0;
    const serveur = createServer((_, res) => {
      appels++;
      res.end("x");
    });
    await new Promise<void>((r) => serveur.listen(0, "127.0.0.1", r));
    const { port } = serveur.address() as AddressInfo;
    const ailleurs = `http://127.0.0.1:${port}`;
    try {
      const html =
        `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Décision d'essai</title>` +
        `<style>@page { size: A4; margin: 20mm 15mm 25mm } body { font: 11pt "Liberation Serif", serif }</style>` +
        `<link rel="stylesheet" href="${ailleurs}/style.css"></head><body><h1>Décision</h1>` +
        `<img src="${ailleurs}/image.png" alt=""><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="">` +
        `<script>fetch("${ailleurs}/script")</script><p>Texte de la décision.</p></body></html>`;
      const pied = `<div style="font-size:8pt;width:100%;text-align:center">Page <span class="pageNumber"></span> sur <span class="totalPages"></span></div>`;
      const pdf = await chromium({ executable: CHROMIUM })({ html, pied, titre: "Décision d'essai", auteur: "SIRI" });
      const texte = Buffer.from(pdf).toString("latin1");
      expect(texte.startsWith("%PDF-")).toBe(true);
      expect(texte).toMatch(/\/MediaBox \[0 0 59[45](?:\.\d+)? 84[12](?:\.\d+)?\]/);
      expect(appels).toBe(0);
    } finally {
      serveur.close();
    }
  }, 60_000);
});
