import { NextResponse } from "next/server";
import { contexteApi, enReponse, reponse } from "@/lib/api";
import { rechercher } from "@/modules/recherche/recherche";

// Recherche globale de la barre du haut (agents) : quelques résultats par
// groupe, filtrés par les droits du compte, relus à chaque requête.

export async function GET(requete: Request) {
  const c = await contexteApi(requete, false);
  if (c instanceof NextResponse) return c;
  if (c.compte.espace !== "agents") return reponse(404, "Introuvable.");
  const q = new URL(requete.url).searchParams.get("q") ?? "";
  try {
    const groupes = await rechercher(c.sql, c.compte, q, c.jour, 5);
    return NextResponse.json({ q, groupes }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return enReponse(e);
  }
}
