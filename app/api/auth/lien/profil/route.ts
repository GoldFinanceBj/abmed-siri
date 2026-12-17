import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { base } from "@/lib/base";
import { accueilDe, lireInscription, NOM_COOKIE_INSCRIPTION, optionsCookieInscription } from "@/lib/flux-connexion";
import { NOM_COOKIE, optionsCookie, signerJeton } from "@/lib/jeton";
import { inscrireUsager } from "@/lib/lien-connexion";
import { configPays } from "@/lib/pays";
import { adresseIp, memeOrigine } from "@/lib/requete";
import { paysDeLaRequete } from "@/lib/requete-pays";

// Premier accès d'un usager venu par un lien : il donne son prénom et son
// nom, son compte naît, sa session s'ouvre.
export async function POST(requete: NextRequest) {
  const p = paysDeLaRequete(requete);
  if (!p) return new NextResponse(null, { status: 404 });
  const config = configPays(p.pays);
  if (config.oidc) return new NextResponse(null, { status: 404 });
  if (!memeOrigine(requete)) return NextResponse.redirect(`${p.origine}/connexion`, 303);
  const inscription = await lireInscription(requete.cookies.get(NOM_COOKIE_INSCRIPTION)?.value, config.sessionSecret, p.pays);
  if (!inscription) return NextResponse.redirect(`${p.origine}/connexion?erreur=expiree`, 303);
  const f = await requete.formData();
  const r = await inscrireUsager(base(p.pays), { courriel: inscription.courriel, prenom: f.get("prenom"), nom: f.get("nom"), adresseIp: adresseIp(requete.headers) });
  if (!r.ok) {
    return NextResponse.redirect(r.raison === "champs" ? `${p.origine}/connexion/profil?erreur=champs` : `${p.origine}/connexion?erreur=inactif`, 303);
  }
  const reponse = NextResponse.redirect(`${p.origine}${accueilDe("usagers", inscription.suite)}`, 303);
  reponse.cookies.set(NOM_COOKIE_INSCRIPTION, "", { ...optionsCookieInscription, maxAge: 0 });
  const jeton = await signerJeton(
    { compteId: r.compteId, pays: p.pays, espace: "usagers", connecteLe: Math.floor(Date.now() / 1000), sid: `lien-${randomBytes(16).toString("hex")}` },
    config.sessionSecret,
  );
  reponse.cookies.set(NOM_COOKIE, jeton, optionsCookie);
  return reponse;
}
