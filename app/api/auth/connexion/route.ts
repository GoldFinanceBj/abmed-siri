import { NextResponse, type NextRequest } from "next/server";
import { aleatoire, decouvrir, urlAutorisation } from "@/lib/oidc";
import { configPays } from "@/lib/pays";
import { NOM_COOKIE_FLUX, optionsCookieFlux, signerFlux, suiteSure } from "@/lib/flux-connexion";
import { paysDeLaRequete } from "@/lib/requete-pays";

// Départ vers le Keycloak du pays : espace « agents » ou « usagers ».
export async function GET(requete: NextRequest) {
  const p = paysDeLaRequete(requete);
  if (!p) return new NextResponse(null, { status: 404 });
  const params = new URL(requete.url).searchParams;
  const espace = params.get("espace") === "usagers" ? "usagers" : "agents";
  const config = configPays(p.pays);
  // Instance sans Keycloak : la connexion se fait par un lien envoyé par courriel.
  if (!config.oidc) return NextResponse.redirect(`${p.origine}/connexion`, 303);
  const client = config.oidc[espace];
  try {
    const d = await decouvrir(client.emetteur);
    const flux = { etat: aleatoire(), nonce: aleatoire(), verificateur: aleatoire(48), espace, suite: suiteSure(params.get("suite")), pays: p.pays } as const;
    const reponse = NextResponse.redirect(urlAutorisation(d, client, { retour: `${p.origine}/api/auth/retour`, ...flux }), 303);
    reponse.cookies.set(NOM_COOKIE_FLUX, await signerFlux(flux, config.sessionSecret), optionsCookieFlux);
    return reponse;
  } catch (e) {
    console.error("[connexion]", e);
    return NextResponse.redirect(`${p.origine}/connexion?erreur=indisponible`, 303);
  }
}
