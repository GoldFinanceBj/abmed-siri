import { NextResponse, type NextRequest } from "next/server";
import { base } from "@/lib/base";
import { lireJeton, NOM_COOKIE } from "@/lib/jeton";
import { journaliser } from "@/lib/journal";
import { decouvrir } from "@/lib/oidc";
import { configPays } from "@/lib/pays";
import { adresseIp, memeOrigine } from "@/lib/requete";
import { paysDeLaRequete } from "@/lib/requete-pays";

// Formulaire HTML (POST) : ferme la session SIRI, puis celle de Keycloak.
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
      await journaliser(base(p.pays), { action: "deconnexion", compteId: session.compteId, adresseIp: adresseIp(requete.headers) });
      const client = config.oidc[session.espace];
      const d = await decouvrir(client.emetteur);
      if (d.end_session_endpoint) {
        const u = new URL(d.end_session_endpoint);
        u.search = new URLSearchParams({ client_id: client.client, post_logout_redirect_uri: `${p.origine}/connexion` }).toString();
        destination = u.toString();
      }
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
  return r;
}
