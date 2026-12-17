import { NextResponse, type NextRequest } from "next/server";
import { base } from "@/lib/base";
import { lireJeton, NOM_COOKIE, NOM_COOKIE_IDT, optionsCookieIdt } from "@/lib/jeton";
import { journaliser } from "@/lib/journal";
import { decouvrir, urlFinDeSession } from "@/lib/oidc";
import { configPays } from "@/lib/pays";
import { adresseIp, memeOrigine } from "@/lib/requete";
import { paysDeLaRequete } from "@/lib/requete-pays";

// Formulaire HTML (POST) : ferme la session SIRI (inscrite en base : le jeton,
// même copié, ne vaut plus), puis celle de Keycloak, désignée par le jeton
// d'identité (id_token_hint) : sans lui, Keycloak demande une confirmation et
// garde la session ouverte, et la connexion suivante se passe du code.
export async function POST(requete: NextRequest) {
  const p = paysDeLaRequete(requete);
  if (!p) return new NextResponse(null, { status: 404 });
  if (!memeOrigine(requete)) return NextResponse.redirect(`${p.origine}/connexion`, 303);
  const config = configPays(p.pays);
  const jeton = requete.cookies.get(NOM_COOKIE)?.value;
  const session = await lireJeton(jeton, config.sessionSecret, p.pays);
  let destination = `${p.origine}/connexion?erreur=deconnecte`;
  if (session) {
    try {
      await base(p.pays).begin(async (tx) => {
        await tx`insert into fermeture_session (compte_id, sid, origine) values (${session.compteId}, ${session.sid}, 'siri')`;
        await journaliser(tx, { action: "deconnexion", compteId: session.compteId, adresseIp: adresseIp(requete.headers) });
      });
      // Sans Keycloak (connexion par lien), il n'y a que la session SIRI à fermer.
      const client = config.oidc?.[session.espace];
      const fin = client
        ? urlFinDeSession(await decouvrir(client.emetteur), client, {
            idToken: requete.cookies.get(NOM_COOKIE_IDT)?.value,
            retour: `${p.origine}/connexion`,
          })
        : null;
      if (fin) destination = fin;
    } catch (e) {
      // La session SIRI est close quoi qu'il arrive.
      console.error("[deconnexion]", e);
    }
  }
  // Page de passage plutôt qu'une redirection : la CSP (form-action 'self')
  // interdit à un formulaire d'aboutir sur une autre origine, Keycloak compris.
  const echappee = destination.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const r = new NextResponse(
    `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${echappee}"><title>Déconnexion</title><p style="font:16px system-ui;padding:40px">Déconnexion… <a href="${echappee}">Continuer</a></p>`,
    { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
  r.cookies.delete(NOM_COOKIE);
  r.cookies.set(NOM_COOKIE_IDT, "", { ...optionsCookieIdt, maxAge: 0 });
  return r;
}
