import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { base } from "@/lib/base";
import { accueilDe, NOM_COOKIE_INSCRIPTION, optionsCookieInscription, signerInscription } from "@/lib/flux-connexion";
import { NOM_COOKIE, optionsCookie, signerJeton } from "@/lib/jeton";
import { utiliserLien } from "@/lib/lien-connexion";
import { configPays } from "@/lib/pays";
import { adresseIp, memeOrigine } from "@/lib/requete";
import { paysDeLaRequete } from "@/lib/requete-pays";

// Confirmation d'un lien de connexion (bouton de la page /connexion/lien) :
// le lien est utilisé, la session ouverte. Chaque session venue d'un lien a
// son propre identifiant : se déconnecter ferme celle-ci, pas les autres.
export async function POST(requete: NextRequest) {
  const p = paysDeLaRequete(requete);
  if (!p) return new NextResponse(null, { status: 404 });
  const config = configPays(p.pays);
  if (config.oidc) return new NextResponse(null, { status: 404 });
  if (!memeOrigine(requete)) return NextResponse.redirect(`${p.origine}/connexion`, 303);
  const f = await requete.formData();
  const r = await utiliserLien(base(p.pays), f.get("j"), adresseIp(requete.headers));
  if (r.ok === false) return NextResponse.redirect(`${p.origine}/connexion?erreur=${r.raison}`, 303);
  if (r.ok === "inscription") {
    const reponse = NextResponse.redirect(`${p.origine}/connexion/profil`, 303);
    reponse.cookies.set(NOM_COOKIE_INSCRIPTION, await signerInscription({ courriel: r.courriel, suite: r.suite, pays: p.pays }, config.sessionSecret), optionsCookieInscription);
    return reponse;
  }
  const reponse = NextResponse.redirect(`${p.origine}${accueilDe(r.espace, r.suite)}`, 303);
  const jeton = await signerJeton(
    { compteId: r.compteId, pays: p.pays, espace: r.espace, connecteLe: Math.floor(Date.now() / 1000), sid: `lien-${randomBytes(16).toString("hex")}` },
    config.sessionSecret,
  );
  reponse.cookies.set(NOM_COOKIE, jeton, optionsCookie);
  return reponse;
}
