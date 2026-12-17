import { NextResponse, type NextRequest } from "next/server";
import { lireJeton, NOM_COOKIE, optionsCookie, signerJeton } from "@/lib/jeton";
import { paysDeLHote } from "@/lib/pays";

// Confort seulement, pas contrôle d'accès (lib/autorisation.ts relit le compte
// en base à chaque page) :
//  1. un hôte qui ne désigne aucun pays ne mène nulle part ;
//  2. sans session valable pour ce pays, renvoi vers la connexion ;
//  3. la session glisse (8 h), dans la limite de 12 h depuis la connexion.

const PUBLIQUES = ["/connexion", "/verifier", "/signaler", "/declarer", "/medicaments", "/etablissements", "/alertes", "/essais", "/textes", "/api/auth", "/api/taches", "/api/documents/produire", "/api/v1", "/api/usages"];

export async function proxy(requete: NextRequest) {
  const p = paysDeLHote(requete.headers.get("host"));
  if (!p) return new NextResponse("Adresse inconnue.", { status: 404 });
  const secret = process.env[`${p.pays.toUpperCase()}_SESSION_SECRET`];
  if (!secret) return new NextResponse("Configuration incomplète.", { status: 500 });

  const { pathname } = requete.nextUrl;
  if (pathname === "/api/auth/deconnexion") return NextResponse.next();
  const publique = PUBLIQUES.some((x) => pathname === x || pathname.startsWith(`${x}/`));
  const session = await lireJeton(requete.cookies.get(NOM_COOKIE)?.value, secret, p.pays);

  if (!session) {
    if (publique) return NextResponse.next();
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ message: "Votre session a expiré. Reconnectez-vous." }, { status: 401 });
    }
    const vers = new URL("/connexion", p.origine);
    if (pathname !== "/") vers.searchParams.set("suite", pathname);
    const r = NextResponse.redirect(vers);
    if (requete.cookies.has(NOM_COOKIE)) r.cookies.delete(NOM_COOKIE);
    return r;
  }
  const r = NextResponse.next();
  r.cookies.set(NOM_COOKIE, await signerJeton(session, secret), optionsCookie);
  return r;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt|polices/|motifs/|icones/|sw.js|manifest.webmanifest).*)"],
};
