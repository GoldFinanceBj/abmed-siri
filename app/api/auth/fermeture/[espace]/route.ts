import { NextResponse, type NextRequest } from "next/server";
import { base } from "@/lib/base";
import { journaliser } from "@/lib/journal";
import { decouvrir, verifierFermeture } from "@/lib/oidc";
import { configPays, type Espace } from "@/lib/pays";
import { paysDeLaRequete } from "@/lib/requete-pays";

// Fermeture décidée dans Keycloak (OpenID Connect Back-Channel Logout) : un
// administrateur ferme une session ou désactive un compte, la personne se
// déconnecte d'une autre application… Keycloak appelle cette adresse avec un
// jeton signé ; la session SIRI correspondante est refusée dès la requête
// suivante. Appel de serveur à serveur : ni cookie, ni contrôle d'origine,
// le jeton fait foi.

const ESPACES: readonly Espace[] = ["agents", "usagers"];
const ENTETES = { "cache-control": "no-store" };

export async function POST(requete: NextRequest, { params }: { params: Promise<{ espace: string }> }) {
  const p = paysDeLaRequete(requete);
  const { espace } = await params;
  if (!p || !ESPACES.includes(espace as Espace)) return new NextResponse(null, { status: 404 });
  const client = configPays(p.pays).oidc?.[espace as Espace];
  if (!client) return new NextResponse(null, { status: 404 });

  let fermeture: { sub: string | null; sid: string | null };
  try {
    const jeton = (await requete.formData()).get("logout_token");
    if (typeof jeton !== "string" || !jeton) throw new Error("logout_token absent");
    fermeture = await verifierFermeture(await decouvrir(client.emetteur), client, jeton);
  } catch (e) {
    console.error("[fermeture]", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "invalid_request" }, { status: 400, headers: ENTETES });
  }

  // Sans « sub », la session ne se rattache à aucun compte : Keycloak l'envoie
  // toujours (option « session requise » côté client), le reste est ignoré.
  if (fermeture.sub) {
    const sql = base(p.pays);
    const [compte] = await sql<{ id: string }[]>`
      select id from compte where espace = ${espace} and oidc_sub = ${fermeture.sub}`;
    if (compte) {
      // Une déconnexion faite dans SIRI revient ici par Keycloak : déjà inscrite, rien à refaire.
      await sql.begin(async (tx) => {
        const inscrite = await tx`
          insert into fermeture_session (compte_id, sid, origine)
          select ${compte.id}, ${fermeture.sid}, 'fournisseur'
          where ${fermeture.sid}::text is null or not exists (
            select 1 from fermeture_session where compte_id = ${compte.id} and sid = ${fermeture.sid})
          returning id`;
        if (inscrite.length) await journaliser(tx, { action: "deconnexion", compteId: compte.id, details: { origine: "fournisseur" } });
      });
    }
  }
  return new NextResponse(null, { status: 200, headers: ENTETES });
}
