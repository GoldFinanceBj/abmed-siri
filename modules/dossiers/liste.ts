import "server-only";
import { peut, peutVoirFonction, rolesOuverts, type Compte } from "@/lib/autorisation";
import { FONCTIONS_DEMARCHES } from "@/modules/demarches/regles";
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

/** La règle de peutLireDossier pour un agent, en SQL (alias d : dossier, cv : circuit_version). */
function visibles(sql: Sql, c: Compte) {
  const qui = [c.id, ...c.supplee];
  // Sans rôle actif, seule l'intervention compte (une liste vide ne s'écrit pas en SQL).
  // Un rôle tenu sur désignation (expert) n'ouvre que les dossiers où l'on est désigné.
  const roles = rolesOuverts(c);
  const parRole = roles.length
    ? sql`exists (select 1 from jsonb_array_elements(cv.definition->'etapes') x
                  where x->>'role' in ${sql(roles)} or x->'escalade'->>'role' in ${sql(roles)})`
    : sql`false`;
  // Les démarches d'une fonction (lot 6) : à qui en tient le droit de lecture ou d'ouverture.
  const fonctions = FONCTIONS_DEMARCHES.filter((f) => peutVoirFonction(c, f));
  const parFonction = fonctions.length ? sql`d.fonction in ${sql(fonctions)}` : sql`false`;
  return sql`(${peut(c, "dossiers.lire_tous")}
        or ${parRole}
        or ${parFonction}
        or d.cree_par in ${sql(qui)}
        or exists (select 1 from etape_dossier e2 where e2.dossier_id = d.id
                   and (e2.par_compte_id in ${sql(qui)} or e2.attribue_a in ${sql(qui)}))
        or exists (select 1 from designation_dossier dd where dd.dossier_id = d.id and dd.compte_id in ${sql(qui)}))`;
}

export async function dossiersVisibles(sql: Sql, c: Compte, filtre: FiltreDossiers, limite = 300, fonction?: string): Promise<LigneDossier[]> {
  if (c.espace !== "agents") return [];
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
      and ${fonction ? sql`d.fonction = ${fonction}` : sql`true`}
      and ${visibles(sql, c)}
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

export type DossierLie = { numero: string; objet: string; statut: LigneDossier["statut"]; date_depot: string };

/**
 * Les dossiers rattachés à un produit, un établissement ou une organisation,
 * restreints à ceux que l'agent peut ouvrir : une fiche de référentiel ne
 * révèle pas un dossier que la liste des dossiers tairait.
 */
export async function dossiersLies(
  sql: Sql,
  c: Compte,
  cible: { produit: string } | { etablissement: string } | { organisation: string },
  limite = 50,
): Promise<DossierLie[]> {
  if (c.espace !== "agents") return [];
  const lien =
    "produit" in cible
      ? sql`d.produit_id = ${cible.produit}`
      : "etablissement" in cible
        ? sql`d.etablissement_id = ${cible.etablissement}`
        : sql`d.organisation_id = ${cible.organisation}`;
  return sql<DossierLie[]>`
    select d.numero, d.objet, d.statut, d.date_depot
    from dossier d join circuit_version cv on cv.id = d.circuit_version_id
    where ${lien} and ${visibles(sql, c)}
    order by d.ouvert_le desc
    limit ${limite}`;
}

export type DossierTrouve = DossierLie & { fonction: string; titulaire: string | null; produit: string | null };

/**
 * Recherche globale : dossiers que l'agent peut ouvrir dont le numéro, l'objet,
 * l'organisation, le produit ou l'établissement contient le motif (motif()
 * des référentiels, comparé sans accents). Un numéro exact passe en tête.
 */
export async function chercherDossiers(sql: Sql, c: Compte, m: string, exact: string, limite = 20): Promise<DossierTrouve[]> {
  if (c.espace !== "agents") return [];
  return sql<DossierTrouve[]>`
    select d.numero, d.objet, d.statut, d.date_depot, d.fonction, o.raison_sociale as titulaire, p.nom as produit
    from dossier d
    join circuit_version cv on cv.id = d.circuit_version_id
    left join organisation o on o.id = d.organisation_id
    left join produit p on p.id = d.produit_id
    left join etablissement e on e.id = d.etablissement_id
    where (contient(d.numero, ${m}) or contient(d.objet, ${m}) or contient(o.raison_sociale, ${m})
           or contient(o.sigle, ${m}) or contient(p.nom, ${m}) or contient(e.nom, ${m}))
      and ${visibles(sql, c)}
    order by (upper(d.numero) = upper(${exact})) desc, (d.statut = 'en_cours') desc, d.ouvert_le desc
    limit ${limite}`;
}
