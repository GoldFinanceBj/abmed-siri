import "server-only";
import type { Sql } from "@/lib/base";
import { schemaDefinition } from "@/modules/circuits/definition";
import { PARAMETRE_EXEMPLE } from "@/modules/demarches/exemple";
import { circuitPret, controlerParametre, rubriquesModifiees, schemaParametre, type Parametre } from "@/modules/demarches/regles";
import * as R from "@/modules/parametrage/reglages";
import type { EtatBrouillon, Executeur } from "@/modules/parametrage/reglages";
import type { Auteur } from "@/modules/referentiels/saisie";

// Réglages des démarches des six autres fonctions (droit
// parametrage.demarches, vérifié par l'appelant), versionnés au patron commun
// (modules/parametrage/reglages.ts) : une démarche garde la version sous
// laquelle elle a été ouverte.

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
      avertissements.push(`${quoi} : aucun circuit ; ces démarches ne pourront pas être ouvertes.`);
    } else {
      const c = circuits.find((x) => x.code === t.circuit);
      if (!c) erreurs.push(`${quoi} : circuit « ${t.circuit} » inconnu (Paramétrage → Circuits).`);
      else if (c.fonction !== t.fonction) erreurs.push(`${quoi} : le circuit « ${t.circuit} » n'est pas un circuit de cette fonction.`);
      else if (!c.publie) avertissements.push(`${quoi} : circuit « ${t.circuit} » pas encore publié ; les démarches attendront sa publication.`);
      else {
        const raison = circuitPret(schemaDefinition.parse(c.definition), c.fonction, t);
        if (raison) avertissements.push(`${quoi} : ${raison} ; ces démarches ne pourront pas être ouvertes.`);
      }
    }
    for (const c of t.champs) {
      if (c.liste && !listes.has(c.liste)) erreurs.push(`${quoi}, champ « ${c.libelle} » : liste « ${c.liste} » vide ou inconnue (Paramétrage → Nomenclatures).`);
    }
    if (!t.en_ligne && !t.effet && t.organisation === "aucune" && !t.champs.length) {
      avertissements.push(`${quoi} : ni formulaire, ni effet ; la démarche ne portera que son objet.`);
    }
  }
  return { erreurs, avertissements, parametre: p };
}

export const REGLAGES_DEMARCHES: R.Reglages<Parametre> = {
  table: "parametre_demarches",
  entite: "demarches",
  schema: schemaParametre,
  exemple: PARAMETRE_EXEMPLE,
  controler: controlerBrouillon,
  rubriques: rubriquesModifiees,
};

export const etatParametrage = (sql: Sql) => R.etatParametrage(sql, REGLAGES_DEMARCHES);
/** La version en vigueur, celle que prend une démarche à son ouverture. */
export const parametreEnVigueur = (sql: Executeur) => R.parametreEnVigueur(sql, REGLAGES_DEMARCHES);
/** La version d'une démarche déjà ouverte. */
export const parametreVersion = (sql: Executeur, id: string) => R.parametreVersion(sql, REGLAGES_DEMARCHES, id);
export const ouvrirBrouillon = (sql: Sql, qui: Auteur) => R.ouvrirBrouillon(sql, REGLAGES_DEMARCHES, qui);
export const enregistrerBrouillon = (sql: Sql, numeroLu: number, brut: unknown) => R.enregistrerBrouillon(sql, REGLAGES_DEMARCHES, numeroLu, brut);
export const abandonnerBrouillon = (sql: Sql, qui: Auteur, numeroLu: number) => R.abandonnerBrouillon(sql, REGLAGES_DEMARCHES, qui, numeroLu);
export const publierBrouillon = (sql: Sql, qui: Auteur, numeroLu: number) => R.publierBrouillon(sql, REGLAGES_DEMARCHES, qui, numeroLu);
