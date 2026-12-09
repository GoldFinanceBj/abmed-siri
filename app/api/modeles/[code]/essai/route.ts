import { NextResponse } from "next/server";
import { compteCourant, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { configPays, PAYS } from "@/lib/pays";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { nomFichierDocument } from "@/modules/documents/gabarit";
import { gotenberg } from "@/modules/documents/gotenberg";
import { apercuModele, piedSpecimen, versionDuModele } from "@/modules/parametrage/modeles";

// PDF d'essai d'une version de modèle : rempli avec le dossier fictif, barré
// « SPÉCIMEN », ni numéroté ni enregistré. Il montre les pages exactes que
// produira Gotenberg (sauts de page, pied de page). Ouvert par un lien : un
// refus s'affiche en page. Hors de ses droits, 404.

const echapper = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function page(status: number, message: string, retour: string) {
  return new NextResponse(
    `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>PDF d'essai</title>` +
      `<body style="font:16px/1.5 system-ui,sans-serif;padding:48px 24px;max-width:560px;margin:auto;color:#1d2422">` +
      `<p>${echapper(message)}</p><p><a href="${echapper(retour)}">Revenir au modèle</a></p></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

export async function GET(requete: Request, { params }: { params: Promise<{ code: string }> }) {
  const p = paysDeLaRequete(requete);
  if (!p) return page(404, "Introuvable.", "/");
  const compte = await compteCourant();
  if (!compte || compte.pays !== p.pays) return page(401, "Votre session a expiré : reconnectez-vous, puis rouvrez le modèle.", "/connexion");
  const { code } = await params;
  const retour = `/parametrage/modeles/${encodeURIComponent(code)}`;
  if (compte.espace !== "agents" || !peut(compte, "parametrage.modeles")) return page(404, "Introuvable.", "/aujourdhui");
  const numero = Number(new URL(requete.url).searchParams.get("v"));
  if (!Number.isInteger(numero) || numero < 1 || !/^[a-z0-9_]{2,41}$/.test(code)) return page(404, "Cette version n'existe pas.", retour);
  const v = await versionDuModele(base(p.pays), code, numero);
  if (!v) return page(404, "Cette version n'existe pas.", retour);
  const adresse = configPays(p.pays).gotenberg;
  if (!adresse) return page(503, "Le service de production des PDF n'est pas configuré : l'aperçu à l'écran reste disponible.", retour);
  const jour = formatDate(aujourdhui(new Date(), PAYS[p.pays].fuseau));
  const a = apercuModele(p.pays, v.libelle, v.gabarit, jour);
  if (!a.html) return page(422, a.erreurs.join(" "), retour);
  let pdf: Uint8Array;
  try {
    pdf = await gotenberg(adresse, 30_000)({ html: a.html, pied: piedSpecimen(p.pays), titre: `${v.libelle} — spécimen`, auteur: "SIRI" });
  } catch (e) {
    console.error("[modeles] PDF d'essai", e);
    return page(503, "Le PDF n'a pas pu être produit : réessayez dans un instant.", retour);
  }
  const nom = nomFichierDocument(`${v.libelle} v${numero}`, "SPECIMEN");
  return new NextResponse(Buffer.from(pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${nom.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(nom)}`,
      "cache-control": "no-store",
    },
  });
}
