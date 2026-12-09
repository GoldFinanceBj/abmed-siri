import "server-only";
import type { Sql } from "@/lib/base";
import { schemaDefinition } from "@/modules/circuits/definition";
import { circuitPretAuDepot } from "@/modules/homologation/depot-regles";
import { PARAMETRE_EXEMPLE } from "@/modules/homologation/exemple";
import { controlerParametre, rubriquesModifiees, schemaParametre, type Parametre } from "@/modules/homologation/regles";
import * as R from "@/modules/parametrage/reglages";
import type { EtatBrouillon, Executeur } from "@/modules/parametrage/reglages";
import type { Auteur } from "@/modules/referentiels/saisie";

// Réglages de l'homologation (droit parametrage.homologation, vérifié par
// l'appelant), versionnés au patron commun (modules/parametrage/reglages.ts) :
// une demande garde la version sous laquelle elle a été déposée.

export type EtatParametrage = R.EtatParametrage<Parametre>;

/** Contrôle complet d'un brouillon : règles internes, puis renvois vers la base (circuits, listes). */
export async function controlerBrouillon(sql: Executeur, brut: unknown): Promise<EtatBrouillon & { parametre: Parametre | null }> {
  const ctl = controlerParametre(brut);
  if (!ctl.ok) return { erreurs: ctl.erreurs, avertissements: [], parametre: null };
  const p = ctl.parametre;
  const erreurs: string[] = [];
  const avertissements: string[] = [];
  const codes = [...new Set(p.types.flatMap((t) => (t.circuit ? [t.circuit] : [])))];
  const circuits = codes.length
    ? await sql<{ code: string; fonction: string; publie: boolean; definition: unknown }[]>`
        select c.code, c.fonction, v.id is not null as publie, v.definition
        from circuit c left join circuit_version v on v.circuit_id = c.id and v.statut = 'publiee'
        where c.code in ${sql(codes)}`
    : [];
  const listes = new Set(
    (await sql<{ liste: string }[]>`select distinct liste from nomenclature where actif`).map((x) => x.liste),
  );
  for (const t of p.types) {
    const quoi = `Type « ${t.libelle} »`;
    if (t.circuit === null) {
      avertissements.push(`${quoi} : aucun circuit ; ces demandes ne pourront pas être déposées.`);
    } else {
      const c = circuits.find((x) => x.code === t.circuit);
      if (!c) erreurs.push(`${quoi} : circuit « ${t.circuit} » inconnu (Paramétrage → Circuits).`);
      else if (c.fonction !== "rs") erreurs.push(`${quoi} : le circuit « ${t.circuit} » n'est pas un circuit de l'homologation.`);
      else if (!c.publie) avertissements.push(`${quoi} : circuit « ${t.circuit} » pas encore publié ; les dépôts attendront sa publication.`);
      else {
        // L'étape initiale est celle du demandeur, et le dépôt la fait franchir (déclencheur « Demande déposée »).
        const raison = circuitPretAuDepot(schemaDefinition.parse(c.definition), c.fonction);
        if (raison) avertissements.push(`${quoi} : ${raison} ; ces demandes ne pourront pas être déposées.`);
      }
    }
    for (const c of t.champs) {
      if (c.liste && !listes.has(c.liste)) erreurs.push(`${quoi}, champ « ${c.libelle} » : liste « ${c.liste} » vide ou inconnue (Paramétrage → Nomenclatures).`);
    }
    if (!t.en_ligne && t.sessions) avertissements.push(`${quoi} : les sessions de dépôt ne concernent que le dépôt en ligne.`);
    if (t.sessions && !p.sessions_depot.length) avertissements.push(`${quoi} : dépôt limité aux sessions, mais aucune session n'est réglée.`);
  }
  if (!(await sql`select 1 from nomenclature where liste = 'autorite_reference' and actif limit 1`).length && p.voies.some((v) => v.reference)) {
    avertissements.push("Voies à décision de référence : la liste de reconnaissance (Autorités de référence) est vide.");
  }
  return { erreurs, avertissements, parametre: p };
}

export const REGLAGES_HOMOLOGATION: R.Reglages<Parametre> = {
  table: "parametre_homologation",
  entite: "homologation",
  schema: schemaParametre,
  exemple: PARAMETRE_EXEMPLE,
  controler: controlerBrouillon,
  rubriques: rubriquesModifiees,
};

export const etatParametrage = (sql: Sql) => R.etatParametrage(sql, REGLAGES_HOMOLOGATION);
/** La version en vigueur, celle que prend une demande à son dépôt. */
export const parametreEnVigueur = (sql: Executeur) => R.parametreEnVigueur(sql, REGLAGES_HOMOLOGATION);
/** La version d'une demande déjà déposée. */
export const parametreVersion = (sql: Executeur, id: string) => R.parametreVersion(sql, REGLAGES_HOMOLOGATION, id);
export const ouvrirBrouillon = (sql: Sql, qui: Auteur) => R.ouvrirBrouillon(sql, REGLAGES_HOMOLOGATION, qui);
export const enregistrerBrouillon = (sql: Sql, numeroLu: number, brut: unknown) => R.enregistrerBrouillon(sql, REGLAGES_HOMOLOGATION, numeroLu, brut);
export const abandonnerBrouillon = (sql: Sql, qui: Auteur, numeroLu: number) => R.abandonnerBrouillon(sql, REGLAGES_HOMOLOGATION, qui, numeroLu);
export const publierBrouillon = (sql: Sql, qui: Auteur, numeroLu: number) => R.publierBrouillon(sql, REGLAGES_HOMOLOGATION, qui, numeroLu);
