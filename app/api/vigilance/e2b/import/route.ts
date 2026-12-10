import { NextResponse } from "next/server";
import { contexteApi, enReponse, reponse } from "@/lib/api";
import { peutEchangerE2B } from "@/lib/autorisation";
import { importerFichierE2B, lienMessage, TAILLE_MAX_E2B } from "@/modules/vigilance/e2b";

// Import d'un fichier E2B(R3) : un lot de rapports (titulaire, autre centre,
// export de VigiFlow) ou l'accusé de réception d'un lot envoyé, reconnu à sa
// racine. Formulaire multipart : fichier. Rend le message et son adresse.

export async function POST(requete: Request) {
  const c = await contexteApi(requete, true);
  if (c instanceof NextResponse) return c;
  if (!peutEchangerE2B(c.compte)) return reponse(404, "Introuvable.");
  const trop = "Fichier trop lourd : 4 Mo au plus ; demandez à l'expéditeur de scinder le lot.";
  if (Number(requete.headers.get("content-length") ?? 0) > TAILLE_MAX_E2B + 64 * 1024) return reponse(413, trop);
  let form: FormData;
  try {
    form = await requete.formData();
  } catch {
    return reponse(400, "Envoi illisible : choisissez à nouveau le fichier.");
  }
  const fichier = form.get("fichier");
  if (!(fichier instanceof File)) return reponse(400, "Choisissez le fichier E2B à importer.");
  if (fichier.size > TAILLE_MAX_E2B) return reponse(413, trop);
  try {
    const r = await importerFichierE2B(c, fichier.name, await fichier.text());
    return NextResponse.json({ ...r, lien: lienMessage(r.numero) }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return enReponse(e);
  }
}
