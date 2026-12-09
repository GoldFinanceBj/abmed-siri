import "server-only";
import { peut, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";

// Les dossiers qu'un agent peut ouvrir : la même règle que peutLireDossier
// (lib/autorisation.ts), écrite en SQL pour lister sans tout charger. Un test
// vérifie que les deux disent la même chose.

export type LigneDossier = {
  id: string;
  numero: string;
  objet: string;
  fonction: string;
  statut: "en_cours" | "clos" | "abandonne";
  etapeLibelle: string;
  acteur: "agence" | "demandeur" | "systeme" | null;
  roleCode: string | null;
  attribueA: string | null;
  attribueNom: string | null;
  echeance: string | null;
  dateDepot: string;
};

export type FiltreDossiers = "en_cours" | "termines";

export async function dossiersVisibles(sql: Sql, c: Compte, filtre: FiltreDossiers, limite = 300): Promise<LigneDossier[]> {
  if (c.espace !== "agents") return [];
  const tous = peut(c, "dossiers.lire_tous");
  const roles = c.roles.length ? c.roles : ["\u0000"];
  const qui = [c.id, ...c.supplee];
  const l = await sql<{
    id: string; numero: string; objet: string; fonction: string; statut: LigneDossier["statut"]; libelle: string | null;
    etape_code: string; acteur: LigneDossier["acteur"]; role_code: string | null; attribue_a: string | null;
    at_nom: string | null; at_prenom: string | null; echeance: string | null; date_depot: string;
  }[]>`
    select d.id, d.numero, d.objet, d.fonction, d.statut, d.etape_code, d.date_depot,
           (select x->>'libelle' from jsonb_array_elements(cv.definition->'etapes') x where x->>'code' = d.etape_code) as libelle,
           e.acteur, e.role_code, e.attribue_a, e.echeance, at.nom as at_nom, at.prenom as at_prenom
    from dossier d
    join circuit_version cv on cv.id = d.circuit_version_id
    left join etape_dossier e on e.dossier_id = d.id and e.sortie_le is null
    left join compte at on at.id = e.attribue_a
    where ${filtre === "en_cours" ? sql`d.statut = 'en_cours'` : sql`d.statut <> 'en_cours'`}
      and (${tous}
        or exists (select 1 from jsonb_array_elements(cv.definition->'etapes') x
                   where x->>'role' in ${sql(roles)} or x->'escalade'->>'role' in ${sql(roles)})
        or exists (select 1 from etape_dossier e2 where e2.dossier_id = d.id
                   and (e2.par_compte_id in ${sql(qui)} or e2.attribue_a in ${sql(qui)})))
    order by e.echeance nulls last, d.ouvert_le desc
    limit ${limite}`;
  return l.map((x) => ({
    id: x.id,
    numero: x.numero,
    objet: x.objet,
    fonction: x.fonction,
    statut: x.statut,
    etapeLibelle: x.libelle ?? x.etape_code,
    acteur: x.acteur,
    roleCode: x.role_code,
    attribueA: x.attribue_a,
    attribueNom: x.at_nom ? [x.at_prenom, x.at_nom].filter(Boolean).join(" ") : null,
    echeance: x.echeance,
    dateDepot: x.date_depot,
  }));
}
