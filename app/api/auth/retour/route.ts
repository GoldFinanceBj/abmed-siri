import { NextResponse, type NextRequest } from "next/server";
import { base } from "@/lib/base";
import { rattacher } from "@/lib/comptes";
import { lireFlux, NOM_COOKIE_FLUX, optionsCookieFlux } from "@/lib/flux-connexion";
import { NOM_COOKIE, NOM_COOKIE_IDT, optionsCookie, optionsCookieIdt, signerJeton } from "@/lib/jeton";
import { decouvrir, echangerCode, egal } from "@/lib/oidc";
import { configPays } from "@/lib/pays";
import { adresseIp } from "@/lib/requete";
import { paysDeLaRequete } from "@/lib/requete-pays";

// Retour de Keycloak : contrôle de l'état, échange du code, vérification du
// jeton d'identité, rattachement au compte SIRI, ouverture de la session.
export async function GET(requete: NextRequest) {
  const p = paysDeLaRequete(requete);
  if (!p) return new NextResponse(null, { status: 404 });
  const config = configPays(p.pays);
  if (!config.oidc) return new NextResponse(null, { status: 404 });
  const oidc = config.oidc;
  const vers = (chemin: string) => {
    const r = NextResponse.redirect(`${p.origine}${chemin}`, 303);
    r.cookies.set(NOM_COOKIE_FLUX, "", { ...optionsCookieFlux, maxAge: 0 });
    return r;
  };
  const params = new URL(requete.url).searchParams;
  const flux = await lireFlux(requete.cookies.get(NOM_COOKIE_FLUX)?.value, config.sessionSecret);
  const etat = params.get("state") ?? "";
  const code = params.get("code");
  if (!flux || flux.pays !== p.pays || !etat || !egal(etat, flux.etat)) return vers("/connexion?erreur=expiree");
  if (params.get("error") || !code) return vers("/connexion?erreur=annulee");

  const ip = adresseIp(requete.headers);
  try {
    const client = oidc[flux.espace];
    const { identite, idToken } = await echangerCode(await decouvrir(client.emetteur), client, {
      code,
      retour: `${p.origine}/api/auth/retour`,
      verificateur: flux.verificateur,
      nonce: flux.nonce,
    });
    const r = await rattacher(base(p.pays), flux.espace, identite, ip);
    if (!r.ok) return vers(`/connexion?erreur=${r.raison}`);
    const accueil = flux.espace === "agents" ? "/aujourdhui" : "/mon-espace";
    const reponse = vers(flux.suite === "/" ? accueil : flux.suite);
    const jeton = await signerJeton(
      { compteId: r.compteId, pays: p.pays, espace: flux.espace, connecteLe: Math.floor(Date.now() / 1000), sid: identite.sid },
      config.sessionSecret,
    );
    reponse.cookies.set(NOM_COOKIE, jeton, optionsCookie);
    // Gardé pour fermer la session Keycloak à la déconnexion, sans page de confirmation.
    reponse.cookies.set(NOM_COOKIE_IDT, idToken, optionsCookieIdt);
    return reponse;
  } catch (e) {
    console.error("[retour]", e);
    return vers("/connexion?erreur=refusee");
  }
}
