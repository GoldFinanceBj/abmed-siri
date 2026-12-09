import { NextResponse } from "next/server";
import { contexteApi, enReponse, reponse } from "@/lib/api";
import { exporterParametrage, sectionsPermises } from "@/modules/parametrage/transfert";

// Export du paramétrage : un fichier JSON (siri-parametrage/1) des sections
// que le compte peut paramétrer, journalisé. 404 pour qui n'en a aucune.

export async function GET(requete: Request) {
  const c = await contexteApi(requete, false);
  if (c instanceof NextResponse) return c;
  if (!sectionsPermises(c.compte).length) return reponse(404, "Introuvable.");
  try {
    const e = await exporterParametrage(c.sql, c.compte, { compteId: c.compte.id, adresseIp: c.adresseIp ?? null }, c.jour);
    return new NextResponse(e.texte, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="${e.nom}"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    return enReponse(e);
  }
}
