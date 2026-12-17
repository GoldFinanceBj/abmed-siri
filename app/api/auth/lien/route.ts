import { NextResponse, type NextRequest } from "next/server";
import { base } from "@/lib/base";
import { expediteurDuPays } from "@/lib/courriel";
import { suiteSure } from "@/lib/flux-connexion";
import { demanderLien } from "@/lib/lien-connexion";
import { configPays, PAYS } from "@/lib/pays";
import { adresseIp, memeOrigine } from "@/lib/requete";
import { paysDeLaRequete } from "@/lib/requete-pays";

// Demande d'un lien de connexion (instance sans Keycloak) : formulaire de la
// page de connexion. La réponse ne dit pas si l'adresse a un compte.
export async function POST(requete: NextRequest) {
  const p = paysDeLaRequete(requete);
  if (!p || configPays(p.pays).oidc) return new NextResponse(null, { status: 404 });
  if (!memeOrigine(requete)) return NextResponse.redirect(`${p.origine}/connexion`, 303);
  const f = await requete.formData();
  const espace = f.get("espace") === "usagers" ? "usagers" : "agents";
  const suite = suiteSure(f.get("suite"));
  const issue = await demanderLien(base(p.pays), expediteurDuPays(p.pays), {
    espace,
    courriel: f.get("courriel"),
    suite,
    adresseIp: adresseIp(requete.headers),
    origine: p.origine,
    agence: PAYS[p.pays].agence,
  });
  const vers = new URL("/connexion", p.origine);
  if (issue === "envoye") vers.searchParams.set("envoye", espace);
  else vers.searchParams.set("erreur", issue);
  if (suite !== "/") vers.searchParams.set("suite", suite);
  return NextResponse.redirect(vers, 303);
}
