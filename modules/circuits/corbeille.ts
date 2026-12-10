import "server-only";
import { FONCTIONS_A_TITULAIRE, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { joursOuvresEntre } from "@/modules/circuits/jours-ouvres";

// Ce qui attend une personne : les étapes ouvertes de l'agence dont elle a le
// rôle (ou qu'elle supplée), attribuées à elle ou à personne. Et, pour un
// usager, ses dossiers.

export type Niveau = "crit" | "warn" | "cours" | "neutre" | "fait" | "reserve";

export type Tache = {
  etapeId: string;
  dossierId: string;
  numero: string;
  objet: string;
  fonction: string;
  etapeCode: string;
  etapeLibelle: string;
  echeance: string | null;
  dateEntree: string;
  niveau: Niveau;
  reste: string;
};

/** Niveau et libellé d'une échéance : en retard, sous deux jours ouvrés, en cours. */
export function situation(echeance: string | null, jour: string, feries: ReadonlySet<string>): { niveau: Niveau; reste: string } {
  if (!echeance) return { niveau: "neutre", reste: "sans délai fixé" };
  const n = joursOuvresEntre(jour, echeance, feries);
  if (n < 0) return { niveau: "crit", reste: `en retard de ${-n} j ouvré${n < -1 ? "s" : ""}` };
  if (n === 0) return { niveau: "warn", reste: "échéance aujourd'hui" };
  if (n <= 2) return { niveau: "warn", reste: `${n} j ouvré${n > 1 ? "s" : ""} restant${n > 1 ? "s" : ""}` };
  return { niveau: "cours", reste: `${n} j ouvrés restants` };
}

/** Jours fériés du pays (calendrier paramétré). */
export async function feriesDuPays(sql: Sql): Promise<Set<string>> {
  return new Set((await sql<{ jour: string }[]>`select jour::text as jour from calendrier_ferie`).map((x) => x.jour));
}

export async function corbeille(sql: Sql, c: Compte, jour: string): Promise<Tache[]> {
  if (c.espace !== "agents" || c.roles.length === 0) return [];
  const qui = [c.id, ...c.supplee];
  const lignes = await sql<{
    etape_id: string; dossier_id: string; numero: string; objet: string; fonction: string;
    etape_code: string; libelle: string | null; echeance: string | null; date_entree: string;
  }[]>`
    select e.id as etape_id, d.id as dossier_id, d.numero, d.objet, d.fonction, e.etape_code,
           (select x->>'libelle' from jsonb_array_elements(cv.definition->'etapes') x where x->>'code' = e.etape_code) as libelle,
           e.echeance, e.date_entree
    from etape_dossier e
    join dossier d on d.id = e.dossier_id
    join circuit_version cv on cv.id = d.circuit_version_id
    where e.sortie_le is null and e.acteur = 'agence' and d.statut = 'en_cours'
      and e.role_code in ${sql(c.roles)}
      and (e.attribue_a is null or e.attribue_a in ${sql(qui)})
      and (e.role_code not in ${sql([...(c.restreints ?? []), ""])}
           or exists (select 1 from designation_dossier dd where dd.dossier_id = d.id and dd.compte_id in ${sql(qui)}))
    order by e.echeance nulls last, e.date_entree`;
  const f = await feriesDuPays(sql);
  return lignes.map((l) => ({
    etapeId: l.etape_id,
    dossierId: l.dossier_id,
    numero: l.numero,
    objet: l.objet,
    fonction: l.fonction,
    etapeCode: l.etape_code,
    etapeLibelle: l.libelle ?? l.etape_code,
    echeance: l.echeance,
    dateEntree: l.date_entree,
    ...situation(l.echeance, jour, f),
  }));
}

export type DossierUsager = {
  id: string;
  numero: string;
  objet: string;
  statut: string;
  etapeLibelle: string;
  chezMoi: boolean;
  dateDepot: string;
  /** Avancement : rang de l'étape ouverte parmi les étapes non finales du circuit (terminé : total). */
  rang: number;
  total: number;
  /** Demande ou démarche pas encore déposée : elle se complète avant son dépôt. */
  aDeposer: boolean;
  /** Fonction GBT : une demande d'homologation se prépare sur sa page, une démarche sur la page du dossier. */
  fonction: string;
};

export async function dossiersDuDemandeur(sql: Sql, c: Compte): Promise<DossierUsager[]> {
  if (c.espace !== "usagers") return [];
  const l = await sql<{
    id: string; numero: string; objet: string; statut: string; libelle: string | null; etape_code: string; acteur: string | null; date_depot: string;
    etapes: { code: string; finale?: boolean }[]; a_deposer: boolean; fonction: string;
  }[]>`
    select d.id, d.numero, d.objet, d.statut, d.fonction, d.etape_code, d.date_depot, cv.definition->'etapes' as etapes,
           (select x->>'libelle' from jsonb_array_elements(cv.definition->'etapes') x where x->>'code' = d.etape_code) as libelle,
           (select e.acteur from etape_dossier e where e.dossier_id = d.id and e.sortie_le is null) as acteur,
           (exists (select 1 from demande_homologation h where h.dossier_id = d.id and h.depose_le is null)
            or exists (select 1 from demarche m where m.dossier_id = d.id and m.deposee_le is null)) as a_deposer
    from dossier d join circuit_version cv on cv.id = d.circuit_version_id
    where case
      -- Demande d'un titulaire (homologation) : sous une représentation en cours,
      -- dans son périmètre ou ouverte par lui (même règle que representantsDe).
      when d.fonction in ${sql([...FONCTIONS_A_TITULAIRE])} and d.organisation_id is not null
           and (exists (select 1 from demande_homologation h where h.dossier_id = d.id)
                or exists (select 1 from demarche m where m.dossier_id = d.id)) then exists (
             select 1 from representation r
             where r.compte_id = ${c.id} and r.organisation_id = d.organisation_id
               and r.debut <= now() and (r.fin is null or r.fin > now())
               and (r.produits is null or d.produit_id = any (r.produits) or d.demandeur_id = ${c.id}))
      else d.demandeur_id = ${c.id}
    end
    order by d.ouvert_le desc`;
  return l.map((x) => {
    const parcours = x.etapes.filter((e) => !e.finale).map((e) => e.code);
    const i = parcours.indexOf(x.etape_code);
    return {
      id: x.id,
      numero: x.numero,
      objet: x.objet,
      statut: x.statut,
      etapeLibelle: x.libelle ?? x.etape_code,
      chezMoi: x.acteur === "demandeur",
      dateDepot: x.date_depot,
      rang: x.statut !== "en_cours" || i < 0 ? parcours.length : i,
      total: parcours.length,
      aDeposer: x.statut === "en_cours" && x.a_deposer,
      fonction: x.fonction,
    };
  });
}
