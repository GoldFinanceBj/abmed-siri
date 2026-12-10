import { NextResponse } from "next/server";
import { contexteApi, enReponse, reponse } from "@/lib/api";
import { importerParametrage, sectionsPermises, TAILLE_MAX } from "@/modules/parametrage/transfert";

// Import du paramétrage. « appliquer » absent : aperçu (rejoué puis annulé,
// rien d'écrit) ; présent : import des sections cochées, journalisé.
// Formulaire multipart : fichier, section (répétée), appliquer.

export async function POST(requete: Request) {
  const c = await contexteApi(requete, true);
  if (c instanceof NextResponse) return c;
  if (!sectionsPermises(c.compte).length) return reponse(404, "Introuvable.");
  const longueur = Number(requete.headers.get("content-length") ?? 0);
  if (longueur > TAILLE_MAX + 64 * 1024) return reponse(413, "Fichier trop lourd : 5 Mo au plus pour un paramétrage.");
  let form: FormData;
  try {
    form = await requete.formData();
  } catch {
    return reponse(400, "Envoi illisible : choisissez à nouveau le fichier.");
  }
  const fichier = form.get("fichier");
  if (!(fichier instanceof File)) return reponse(400, "Choisissez le fichier du paramétrage à importer.");
  if (fichier.size > TAILLE_MAX) return reponse(413, "Fichier trop lourd : 5 Mo au plus pour un paramétrage.");
  const choix = form.has("choix") ? form.getAll("section").map(String) : null;
  try {
    const bilan = await importerParametrage(
      c.sql,
      c.compte,
      { compteId: c.compte.id, adresseIp: c.adresseIp ?? null },
      c.jour,
      await fichier.text(),
      choix,
      form.get("appliquer") === "1",
    );
    return NextResponse.json(bilan, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return enReponse(e);
  }
}
