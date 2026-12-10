import "server-only";
import type { Sql } from "@/lib/base";
import * as R from "@/modules/parametrage/reglages";
import type { EtatBrouillon, Executeur } from "@/modules/parametrage/reglages";
import type { Auteur } from "@/modules/referentiels/saisie";
import { controlerParametre, PARAMETRE_EXEMPLE, rubriquesModifiees, schemaParametre, type Parametre } from "@/modules/vigilance/regles";

// Réglages de la vigilance (droit parametrage.vigilance, vérifié par
// l'appelant), versionnés au patron commun : un cas garde la version en
// vigueur à sa réception (délais).

export type EtatParametrage = R.EtatParametrage<Parametre>;

export async function controlerBrouillon(sql: Executeur, brut: unknown): Promise<EtatBrouillon & { parametre: Parametre | null }> {
  const ctl = controlerParametre(brut);
  if (!ctl.ok) return { erreurs: ctl.erreurs, avertissements: [], parametre: null };
  const erreurs: string[] = [];
  const avertissements: string[] = [];
  if (ctl.parametre.comites.length) {
    const l = await sql<{ code: string; sigle: string; actif: boolean }[]>`select code, sigle, actif from instance where code in ${sql(ctl.parametre.comites)}`;
    for (const k of ctl.parametre.comites) {
      const i = l.find((x) => x.code === k);
      if (!i) erreurs.push(`Instances saisies : l'instance « ${k} » n'existe pas (Administration → Instances et mandats).`);
      else if (!i.actif) avertissements.push(`Instances saisies : l'instance ${i.sigle} est inactive ; les évaluateurs ne pourront pas la saisir.`);
    }
  } else {
    avertissements.push("Instances saisies : aucune ; les évaluateurs ne pourront soumettre aucun cas à un comité (CTVPS, comité MAPI).");
  }
  const cats = ctl.parametre.alertes.categories;
  if (cats.length) {
    const l = await sql<{ code: string; actif: boolean }[]>`select code, actif from nomenclature where liste = 'categorie_etablissement' and code in ${sql(cats)}`;
    for (const k of cats) {
      const n = l.find((x) => x.code === k);
      if (!n) erreurs.push(`Alertes : la catégorie d'établissement « ${k} » n'existe pas (Paramétrage → Nomenclatures).`);
      else if (!n.actif) avertissements.push(`Alertes : la catégorie d'établissement « ${k} » est inactive ; elle ne sera pas proposée à la diffusion.`);
    }
  } else {
    avertissements.push("Alertes : aucune catégorie d'établissements cochée d'office ; l'agent les choisira à chaque diffusion.");
  }
  return { erreurs, avertissements, parametre: erreurs.length ? null : ctl.parametre };
}

/** Les catégories d'établissements actives, que les alertes peuvent viser. */
export async function categoriesEtablissement(sql: Executeur): Promise<{ code: string; libelle: string }[]> {
  return sql<{ code: string; libelle: string }[]>`select code, libelle from nomenclature where liste = 'categorie_etablissement' and actif order by ordre, libelle`;
}

/** Les instances actives, que les réglages peuvent désigner pour les avis de vigilance. */
export async function instancesDesignables(sql: Executeur): Promise<{ code: string; sigle: string; libelle: string }[]> {
  return sql<{ code: string; sigle: string; libelle: string }[]>`select code, sigle, libelle from instance where actif order by sigle`;
}

export const REGLAGES_VIGILANCE: R.Reglages<Parametre> = {
  table: "parametre_vigilance",
  entite: "vigilance",
  schema: schemaParametre,
  exemple: PARAMETRE_EXEMPLE,
  controler: controlerBrouillon,
  rubriques: rubriquesModifiees,
};

export const etatParametrage = (sql: Sql) => R.etatParametrage(sql, REGLAGES_VIGILANCE);
export const parametreEnVigueur = (sql: Executeur) => R.parametreEnVigueur(sql, REGLAGES_VIGILANCE);
/** La version d'un cas, ou celle en vigueur, ou l'exemple si aucune n'est publiée. */
export async function parametreDuCas(sql: Executeur, id: string | null): Promise<{ id: string | null; parametre: Parametre }> {
  const v = id ? await R.parametreVersion(sql, REGLAGES_VIGILANCE, id) : await parametreEnVigueur(sql);
  return v ? { id: v.id, parametre: v.parametre } : { id: null, parametre: PARAMETRE_EXEMPLE };
}
export const ouvrirBrouillon = (sql: Sql, qui: Auteur) => R.ouvrirBrouillon(sql, REGLAGES_VIGILANCE, qui);
export const enregistrerBrouillon = (sql: Sql, numeroLu: number, brut: unknown) => R.enregistrerBrouillon(sql, REGLAGES_VIGILANCE, numeroLu, brut);
export const abandonnerBrouillon = (sql: Sql, qui: Auteur, numeroLu: number) => R.abandonnerBrouillon(sql, REGLAGES_VIGILANCE, qui, numeroLu);
export const publierBrouillon = (sql: Sql, qui: Auteur, numeroLu: number) => R.publierBrouillon(sql, REGLAGES_VIGILANCE, qui, numeroLu);
