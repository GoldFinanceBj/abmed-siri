import "server-only";
import type { Sql } from "@/lib/base";
import { PARAMETRE_EXEMPLE } from "@/modules/inspection/exemple";
import { controlerParametre, rubriquesModifiees, schemaParametre, type Parametre } from "@/modules/inspection/regles";
import * as R from "@/modules/parametrage/reglages";
import type { EtatBrouillon, Executeur } from "@/modules/parametrage/reglages";
import type { Auteur } from "@/modules/referentiels/saisie";

// Réglages de l'inspection (droit parametrage.inspection, vérifié par
// l'appelant), versionnés au patron commun (modules/parametrage/reglages.ts) :
// on travaille sur un brouillon (copie de la version en vigueur, ou de
// l'exemple s'il n'y en a pas) ; sa publication remplace la version en
// vigueur, les missions déjà programmées gardent la leur.

export type { EtatBrouillon, VersionParametre } from "@/modules/parametrage/reglages";
export type EtatParametrage = R.EtatParametrage<Parametre>;

/** Contrôle complet d'un brouillon : règles internes, puis renvois vers la base (catégories, types, circuit). */
export async function controlerBrouillon(sql: Executeur, brut: unknown): Promise<EtatBrouillon & { parametre: Parametre | null }> {
  const ctl = controlerParametre(brut);
  if (!ctl.ok) return { erreurs: ctl.erreurs, avertissements: [], parametre: null };
  const p = ctl.parametre;
  const erreurs: string[] = [];
  const avertissements: string[] = [];
  const listes = await sql<{ liste: string; code: string; actif: boolean }[]>`
    select liste, code, actif from nomenclature where liste in ('categorie_etablissement', 'type_inspection')`;
  const de = (liste: string) => new Map(listes.filter((x) => x.liste === liste).map((x) => [x.code, x.actif]));
  const categories = de("categorie_etablissement");
  const types = de("type_inspection");
  for (const c of Object.keys(p.grilles)) {
    if (!categories.has(c)) erreurs.push(`Grille « ${c} » : catégorie d'établissement inconnue (Paramétrage → Nomenclatures).`);
    else if (!categories.get(c)) avertissements.push(`Grille « ${c} » : la catégorie est retirée des nomenclatures.`);
  }
  for (const [c, actif] of categories) {
    if (actif && !p.grilles[c]) avertissements.push(`Catégorie « ${c} » sans grille : ses établissements ne pourront pas être inspectés sur grille.`);
  }
  for (const d of p.delais) {
    if (d.type !== null && !types.has(d.type)) erreurs.push(`Délais : type d'inspection « ${d.type} » inconnu (Paramétrage → Nomenclatures).`);
  }
  for (const t of p.types_sans_validation) {
    if (!types.has(t)) erreurs.push(`Validation des missions : type d'inspection « ${t} » inconnu (Paramétrage → Nomenclatures).`);
  }
  if (p.circuit === null) {
    avertissements.push("Aucun circuit des missions : les missions ne pourront pas être programmées.");
  } else {
    const [c] = await sql<{ fonction: string; publie: boolean }[]>`
      select c.fonction, exists (select 1 from circuit_version v where v.circuit_id = c.id and v.statut = 'publiee') as publie
      from circuit c where c.code = ${p.circuit}`;
    if (!c) erreurs.push(`Circuit des missions « ${p.circuit} » inconnu (Paramétrage → Circuits).`);
    else if (c.fonction !== "ri") erreurs.push(`Circuit « ${p.circuit} » : ce n'est pas un circuit de l'inspection.`);
    else if (!c.publie) avertissements.push(`Circuit « ${p.circuit} » : pas encore publié ; les missions attendront sa publication.`);
  }
  return { erreurs, avertissements, parametre: p };
}

export const REGLAGES_INSPECTION: R.Reglages<Parametre> = {
  table: "parametre_inspection",
  entite: "inspection",
  schema: schemaParametre,
  exemple: PARAMETRE_EXEMPLE,
  controler: controlerBrouillon,
  rubriques: rubriquesModifiees,
};

export const etatParametrage = (sql: Sql) => R.etatParametrage(sql, REGLAGES_INSPECTION);
/** La version en vigueur, celle que prend une mission à sa programmation. */
export const parametreEnVigueur = (sql: Executeur) => R.parametreEnVigueur(sql, REGLAGES_INSPECTION);
export const ouvrirBrouillon = (sql: Sql, qui: Auteur) => R.ouvrirBrouillon(sql, REGLAGES_INSPECTION, qui);
export const enregistrerBrouillon = (sql: Sql, numeroLu: number, brut: unknown) => R.enregistrerBrouillon(sql, REGLAGES_INSPECTION, numeroLu, brut);
export const abandonnerBrouillon = (sql: Sql, qui: Auteur, numeroLu: number) => R.abandonnerBrouillon(sql, REGLAGES_INSPECTION, qui, numeroLu);
/** Publie le brouillon lu (numéro revérifié) ; il remplace la version en vigueur. */
export const publierBrouillon = (sql: Sql, qui: Auteur, numeroLu: number) => R.publierBrouillon(sql, REGLAGES_INSPECTION, qui, numeroLu);
