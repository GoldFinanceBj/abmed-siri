import "server-only";
import type { Sql } from "@/lib/base";
import { journaliser } from "@/lib/journal";
import type { Identite } from "@/lib/oidc";
import type { Espace } from "@/lib/pays";

export type Rattachement =
  | { ok: true; compteId: string; nouveau: boolean }
  | { ok: false; raison: "inconnu" | "inactif" | "autre_identite" };

/**
 * Relie l'identité Keycloak à un compte SIRI. Un agent doit avoir été ouvert
 * par l'administration (même adresse) : à sa première connexion, son
 * identifiant Keycloak est inscrit, et seul celui-ci vaudra ensuite. Un usager
 * naît à sa première connexion. Chaque issue est journalisée.
 */
export async function rattacher(sql: Sql, espace: Espace, id: Identite, adresseIp: string | null): Promise<Rattachement> {
  return sql.begin(async (tx) => {
    const refuser = async (raison: "inconnu" | "inactif" | "autre_identite", compteId: string | null = null) => {
      await journaliser(tx, {
        action: "refus_connexion",
        compteId,
        adresseIp,
        details: { espace, raison, courriel: id.courriel },
      });
      return { ok: false as const, raison };
    };
    const [parSub] = await tx<{ id: string; actif: boolean }[]>`
      select id, actif from compte where espace = ${espace} and oidc_sub = ${id.sub} for update`;
    let compteId: string;
    let nouveau = false;
    if (parSub) {
      if (!parSub.actif) return refuser("inactif", parSub.id);
      compteId = parSub.id;
    } else {
      const [parCourriel] = await tx<{ id: string; actif: boolean; oidc_sub: string | null }[]>`
        select id, actif, oidc_sub from compte where espace = ${espace} and courriel = ${id.courriel} for update`;
      if (parCourriel) {
        if (parCourriel.oidc_sub) return refuser("autre_identite", parCourriel.id);
        if (!parCourriel.actif) return refuser("inactif", parCourriel.id);
        await tx`update compte set oidc_sub = ${id.sub} where id = ${parCourriel.id}`;
        compteId = parCourriel.id;
      } else if (espace === "usagers") {
        const nom = [id.prenom, id.nom].filter(Boolean).join(" ") || id.courriel;
        const [c] = await tx<{ id: string }[]>`
          insert into compte (espace, oidc_sub, courriel, nom, prenom)
          values ('usagers', ${id.sub}, ${id.courriel}, ${id.nom ?? nom}, ${id.prenom})
          returning id`;
        compteId = c!.id;
        nouveau = true;
      } else {
        return refuser("inconnu");
      }
    }
    await tx`update compte set derniere_connexion_le = now() where id = ${compteId}`;
    await journaliser(tx, {
      action: "connexion",
      compteId,
      adresseIp,
      details: { espace, ...(nouveau ? { premier_acces: true } : {}), ...(id.acr ? { acr: id.acr } : {}) },
    });
    return { ok: true as const, compteId, nouveau };
  });
}
