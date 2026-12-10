import { NextResponse } from "next/server";
import { contexteApi, enReponse, reponse } from "@/lib/api";
import { peutReprendreDonnees } from "@/lib/autorisation";
import { disposition } from "@/lib/stockage";
import { analyser, rapportApercu, reprendre, TAILLE_MAX } from "@/modules/reprise/reprise";
import type { Nature } from "@/modules/reprise/regles";

// Reprise des données (REF-08). Formulaire multipart : nature (amm |
// etablissements), fichier ; « rapport=1 » rend le rapport de l'analyse en
// CSV ; « appliquer=1 » reprend le fichier ; sinon, aperçu sans rien écrire.

const TROP_LOURD = "Fichier trop lourd : 4 Mo au plus ; découpez le stock en plusieurs fichiers.";

export async function POST(requete: Request) {
  const c = await contexteApi(requete, true);
  if (c instanceof NextResponse) return c;
  if (!peutReprendreDonnees(c.compte)) return reponse(404, "Introuvable.");
  if (Number(requete.headers.get("content-length") ?? 0) > TAILLE_MAX + 64 * 1024) return reponse(413, TROP_LOURD);
  let form: FormData;
  try {
    form = await requete.formData();
  } catch {
    return reponse(400, "Envoi illisible : choisissez à nouveau le fichier.");
  }
  const n = form.get("nature");
  if (n !== "amm" && n !== "etablissements") return reponse(400, "Choisissez ce que contient le fichier : AMM ou établissements.");
  const nature: Nature = n;
  const fichier = form.get("fichier");
  if (!(fichier instanceof File)) return reponse(400, "Choisissez le fichier CSV du stock à reprendre.");
  if (fichier.size > TAILLE_MAX) return reponse(413, TROP_LOURD);
  const octets = new Uint8Array(await fichier.arrayBuffer());
  try {
    if (form.get("rapport") === "1") {
      const contenu = await rapportApercu(c.sql, c.compte, c.jour, nature, fichier.name, octets);
      return new NextResponse(contenu, {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": disposition(`analyse-reprise-${nature}-${c.jour}.csv`),
          "cache-control": "no-store",
        },
      });
    }
    const corps =
      form.get("appliquer") === "1"
        ? await reprendre(c.sql, c.stockage, { compte: c.compte, adresseIp: c.adresseIp ?? null }, c.jour, nature, fichier.name, octets)
        : await analyser(c.sql, c.compte, c.jour, nature, fichier.name, octets);
    return NextResponse.json(corps, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return enReponse(e);
  }
}
