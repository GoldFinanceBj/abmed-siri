import "server-only";
import type { Sql } from "@/lib/base";

// Lecture des référentiels : produits et autorisations, établissements,
// organisations. Le référentiel produits de l'agence fait foi (traçabilité).
// Les droits (referentiels.lire) se vérifient avant l'appel, dans la page.

export const TYPES_ORGANISATION = {
  titulaire: "Titulaire",
  fabricant: "Fabricant",
  distributeur: "Distributeur",
  exploitant: "Exploitant",
  laboratoire: "Laboratoire",
  promoteur: "Promoteur d'essai",
  partenaire: "Partenaire",
  autre: "Autre",
} as const;
export type TypeOrganisation = keyof typeof TYPES_ORGANISATION;

export const CATEGORIES_PRODUIT = {
  medicament: "Médicament",
  vaccin: "Vaccin",
  dispositif: "Dispositif médical",
  reactif: "Réactif",
  complement: "Complément alimentaire",
  cosmetique: "Cosmétique",
  autre: "Autre",
} as const;
export type CategorieProduit = keyof typeof CATEGORIES_PRODUIT;

export const TYPES_AUTORISATION = {
  amm: "AMM",
  licence: "Licence",
  agrement: "Agrément",
  autorisation_importation: "Autorisation d'importation",
  autorisation_essai: "Autorisation d'essai",
  autre: "Autre autorisation",
} as const;
export type TypeAutorisation = keyof typeof TYPES_AUTORISATION;

export const STATUTS_AUTORISATION = {
  valide: "En vigueur",
  suspendue: "Suspendue",
  retiree: "Retirée",
  expiree: "Expirée",
  refusee: "Refusée",
} as const;
export type StatutAutorisation = keyof typeof STATUTS_AUTORISATION;

export const STATUTS_ETABLISSEMENT = { actif: "En activité", suspendu: "Suspendu", ferme: "Fermé" } as const;
export type StatutEtablissement = keyof typeof STATUTS_ETABLISSEMENT;

/** État d'une autorisation au jour dit : une autorisation valide dont la date est passée est expirée. */
export type Etat = StatutAutorisation | "aucune";

export function etatAutorisation(a: { statut: StatutAutorisation; expire_le: string | null } | null, jour: string): Etat {
  if (!a) return "aucune";
  if (a.statut === "valide" && a.expire_le && a.expire_le < jour) return "expiree";
  return a.statut;
}

export const LIBELLES_ETAT: Record<Etat, string> = { ...STATUTS_AUTORISATION, aucune: "Sans autorisation" };
/** Teinte des étiquettes (classes v-tag de la maquette). */
export const TEINTE_ETAT: Record<Etat, string> = {
  valide: "t-fait",
  suspendue: "t-warn",
  retiree: "t-alerte",
  expiree: "t-alerte",
  refusee: "t-neutre",
  aucune: "t-neutre",
};

// ── Nomenclatures ──────────────────────────────────────────────────────

export type Element = { code: string; libelle: string; actif: boolean };
export type Nomenclatures = Record<string, Element[]>;

/** Les éléments des listes, retirés compris (leur libellé sert encore à l'affichage). */
export async function nomenclatures(sql: Sql, listes: string[]): Promise<Nomenclatures> {
  const l = await sql<{ liste: string; code: string; libelle: string; actif: boolean }[]>`
    select liste, code, libelle, actif from nomenclature where liste in ${sql(listes)} order by liste, ordre, libelle`;
  const r: Nomenclatures = Object.fromEntries(listes.map((x) => [x, []]));
  for (const x of l) r[x.liste]!.push({ code: x.code, libelle: x.libelle, actif: x.actif });
  return r;
}

/** Les choix d'un formulaire : les éléments retirés ne restent proposés que pour la valeur déjà enregistrée. */
export function choix(n: Nomenclatures, liste: string): { code: string; libelle: string; retire: boolean }[] {
  return (n[liste] ?? []).map((x) => ({ code: x.code, libelle: x.libelle, retire: !x.actif }));
}

/** Libellé d'un code de nomenclature ; le code lui-même s'il n'est pas dans la liste. */
export function libelle(n: Nomenclatures, liste: string, code: string | null): string | null {
  if (!code) return null;
  return n[liste]?.find((x) => x.code === code)?.libelle ?? code;
}

// ── Recherche ──────────────────────────────────────────────────────────

/** Texte cherché, nettoyé : 80 caractères au plus, motifs LIKE neutralisés ; à comparer par contient() (0011), sans accents ni casse. */
export function motif(q: string | undefined): string | null {
  const t = (q ?? "").trim().slice(0, 80);
  return t ? `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
}

// ── Produits ───────────────────────────────────────────────────────────

export type LigneProduit = {
  id: string;
  nom: string;
  categorie: CategorieProduit;
  forme: string | null;
  dci: string | null;
  titulaire: string | null;
  autorisation: { numero: string; statut: StatutAutorisation; expire_le: string | null } | null;
};

export type FiltreProduits = { q?: string; etat?: Etat | "tous" };

export async function listeProduits(sql: Sql, f: FiltreProduits, jour: string, limite = 300): Promise<LigneProduit[]> {
  const m = motif(f.q);
  const l = await sql<(Omit<LigneProduit, "autorisation"> & { a_numero: string | null; a_statut: StatutAutorisation | null; a_expire: string | null })[]>`
    select p.id, p.nom, p.categorie, p.forme, o.raison_sociale as titulaire,
           (select string_agg(s.dci, ' + ' order by s.rang) from produit_substance s where s.produit_id = p.id) as dci,
           a.numero as a_numero, a.statut as a_statut, a.expire_le as a_expire
    from produit p
    left join organisation o on o.id = p.titulaire_id
    left join lateral (
      select numero, statut, expire_le from autorisation
      where produit_id = p.id and type = 'amm'
      order by delivree_le desc nulls last, cree_le desc limit 1) a on true
    where ${m ? sql`(contient(p.nom, ${m}) or contient(p.code_atc, ${m}) or contient(a.numero, ${m}) or contient(o.raison_sociale, ${m})
               or exists (select 1 from produit_substance s where s.produit_id = p.id and contient(s.dci, ${m})))` : sql`true`}
    order by lower(p.nom)
    limit ${limite}`;
  const lignes = l.map((x) => ({
    id: x.id,
    nom: x.nom,
    categorie: x.categorie,
    forme: x.forme,
    dci: x.dci,
    titulaire: x.titulaire,
    autorisation: x.a_numero ? { numero: x.a_numero, statut: x.a_statut!, expire_le: x.a_expire } : null,
  }));
  const etat = f.etat && f.etat !== "tous" ? f.etat : null;
  return etat ? lignes.filter((x) => etatAutorisation(x.autorisation, jour) === etat) : lignes;
}

export type Autorisation = {
  id: string;
  type: TypeAutorisation;
  numero: string;
  statut: StatutAutorisation;
  delivree_le: string | null;
  expire_le: string | null;
  conditions: string | null;
  organisation: string | null;
};

export type FicheProduit = {
  id: string;
  nom: string;
  categorie: CategorieProduit;
  forme: string | null;
  voie: string | null;
  code_atc: string | null;
  titulaire: { id: string; nom: string } | null;
  substances: { rang: number; dci: string; dosage: string | null; unite: string | null }[];
  presentations: { id: string; libelle: string; code_gtin: string | null; statut: string }[];
  fabricants: { id: string; nom: string; pays: string; operation: string }[];
  autorisations: Autorisation[];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const estUuid = (x: string | undefined): x is string => !!x && UUID.test(x);

export async function ficheProduit(sql: Sql, id: string): Promise<FicheProduit | null> {
  if (!estUuid(id)) return null;
  const [p] = await sql<{ id: string; nom: string; categorie: CategorieProduit; forme: string | null; voie: string | null; code_atc: string | null; t_id: string | null; t_nom: string | null }[]>`
    select p.id, p.nom, p.categorie, p.forme, p.voie, p.code_atc, o.id as t_id, o.raison_sociale as t_nom
    from produit p left join organisation o on o.id = p.titulaire_id where p.id = ${id}`;
  if (!p) return null;
  const [substances, presentations, fabricants, autorisations] = await Promise.all([
    sql<FicheProduit["substances"]>`select rang, dci, dosage::text as dosage, unite from produit_substance where produit_id = ${id} order by rang`,
    sql<FicheProduit["presentations"]>`select id, libelle, code_gtin, statut from presentation where produit_id = ${id} order by cree_le`,
    sql<FicheProduit["fabricants"]>`
      select o.id, o.raison_sociale as nom, o.pays, f.operation from produit_fabricant f join organisation o on o.id = f.organisation_id
      where f.produit_id = ${id} order by o.raison_sociale, f.operation`,
    autorisationsDe(sql, sql`a.produit_id = ${id}`),
  ]);
  return {
    id: p.id, nom: p.nom, categorie: p.categorie, forme: p.forme, voie: p.voie, code_atc: p.code_atc,
    titulaire: p.t_id ? { id: p.t_id, nom: p.t_nom! } : null,
    substances, presentations, fabricants, autorisations,
  };
}

function autorisationsDe(sql: Sql, condition: ReturnType<Sql>) {
  return sql<Autorisation[]>`
    select a.id, a.type, a.numero, a.statut, a.delivree_le, a.expire_le, a.conditions, o.raison_sociale as organisation
    from autorisation a left join organisation o on o.id = a.organisation_id
    where ${condition}
    order by a.delivree_le desc nulls last, a.cree_le desc`;
}

// ── Établissements ─────────────────────────────────────────────────────

export type LigneEtablissement = {
  id: string;
  nom: string;
  categorie: string;
  commune: string | null;
  departement: string | null;
  statut: StatutEtablissement;
  organisation: string | null;
  autorisation: { numero: string; statut: StatutAutorisation; expire_le: string | null } | null;
};

export type FiltreEtablissements = { q?: string; categorie?: string; statut?: StatutEtablissement };

export async function listeEtablissements(sql: Sql, f: FiltreEtablissements, limite = 300): Promise<LigneEtablissement[]> {
  const m = motif(f.q);
  const l = await sql<(Omit<LigneEtablissement, "autorisation"> & { a_numero: string | null; a_statut: StatutAutorisation | null; a_expire: string | null })[]>`
    select e.id, e.nom, e.categorie, e.commune, e.departement, e.statut, o.raison_sociale as organisation,
           a.numero as a_numero, a.statut as a_statut, a.expire_le as a_expire
    from etablissement e
    left join organisation o on o.id = e.organisation_id
    left join lateral (
      select numero, statut, expire_le from autorisation where etablissement_id = e.id
      order by delivree_le desc nulls last, cree_le desc limit 1) a on true
    where ${m ? sql`(contient(e.nom, ${m}) or contient(e.commune, ${m}) or contient(e.departement, ${m}) or contient(e.responsable_nom, ${m}) or contient(o.raison_sociale, ${m}))` : sql`true`}
      ${f.categorie ? sql`and e.categorie = ${f.categorie}` : sql``}
      ${f.statut ? sql`and e.statut = ${f.statut}` : sql``}
    order by lower(e.nom)
    limit ${limite}`;
  return l.map(({ a_numero, a_statut, a_expire, ...x }) => ({
    ...x,
    autorisation: a_numero ? { numero: a_numero, statut: a_statut!, expire_le: a_expire } : null,
  }));
}

export type FicheEtablissement = {
  id: string;
  nom: string;
  categorie: string;
  adresse: string | null;
  commune: string | null;
  departement: string | null;
  latitude: string | null;
  longitude: string | null;
  responsable_nom: string | null;
  responsable_qualite: string | null;
  statut: StatutEtablissement;
  organisation: { id: string; nom: string } | null;
  autorisations: Autorisation[];
};

export async function ficheEtablissement(sql: Sql, id: string): Promise<FicheEtablissement | null> {
  if (!estUuid(id)) return null;
  const [e] = await sql<(Omit<FicheEtablissement, "organisation" | "autorisations"> & { o_id: string | null; o_nom: string | null })[]>`
    select e.id, e.nom, e.categorie, e.adresse, e.commune, e.departement, e.latitude::text as latitude, e.longitude::text as longitude,
           e.responsable_nom, e.responsable_qualite, e.statut, o.id as o_id, o.raison_sociale as o_nom
    from etablissement e left join organisation o on o.id = e.organisation_id where e.id = ${id}`;
  if (!e) return null;
  const autorisations = await autorisationsDe(sql, sql`a.etablissement_id = ${id}`);
  const { o_id, o_nom, ...reste } = e;
  return { ...reste, organisation: o_id ? { id: o_id, nom: o_nom! } : null, autorisations };
}

// ── Organisations ──────────────────────────────────────────────────────

export type LigneOrganisation = {
  id: string;
  raison_sociale: string;
  sigle: string | null;
  types: TypeOrganisation[];
  pays: string;
  ville: string | null;
  actif: boolean;
  produits: number;
  etablissements: number;
};

export async function listeOrganisations(sql: Sql, f: { q?: string; type?: TypeOrganisation }, limite = 300): Promise<LigneOrganisation[]> {
  const m = motif(f.q);
  return sql<LigneOrganisation[]>`
    select o.id, o.raison_sociale, o.sigle, o.types, o.pays, o.ville, o.actif,
           (select count(*)::int from produit p where p.titulaire_id = o.id) as produits,
           (select count(*)::int from etablissement e where e.organisation_id = o.id) as etablissements
    from organisation o
    where ${m ? sql`(contient(o.raison_sociale, ${m}) or contient(o.sigle, ${m}) or contient(o.identifiant_national, ${m}) or contient(o.ville, ${m}))` : sql`true`}
      ${f.type ? sql`and ${f.type} = any(o.types)` : sql``}
    order by o.actif desc, lower(o.raison_sociale)
    limit ${limite}`;
}

export type FicheOrganisation = {
  id: string;
  raison_sociale: string;
  sigle: string | null;
  types: TypeOrganisation[];
  pays: string;
  identifiant_national: string | null;
  adresse: string | null;
  ville: string | null;
  courriel: string | null;
  telephone: string | null;
  actif: boolean;
  produits: { id: string; nom: string }[];
  etablissements: { id: string; nom: string; categorie: string }[];
  autorisations: Autorisation[];
};

export async function ficheOrganisation(sql: Sql, id: string): Promise<FicheOrganisation | null> {
  if (!estUuid(id)) return null;
  const [o] = await sql<Omit<FicheOrganisation, "produits" | "etablissements" | "autorisations">[]>`
    select id, raison_sociale, sigle, types, pays, identifiant_national, adresse, ville, courriel, telephone, actif
    from organisation where id = ${id}`;
  if (!o) return null;
  const [produits, etablissements, autorisations] = await Promise.all([
    sql<{ id: string; nom: string }[]>`select id, nom from produit where titulaire_id = ${id} order by lower(nom) limit 200`,
    sql<{ id: string; nom: string; categorie: string }[]>`select id, nom, categorie from etablissement where organisation_id = ${id} order by lower(nom) limit 200`,
    autorisationsDe(sql, sql`a.organisation_id = ${id} and a.produit_id is null and a.etablissement_id is null`),
  ]);
  return { ...o, produits, etablissements, autorisations };
}

/** Les organisations proposées dans les formulaires (titulaire, rattachement). */
export async function choixOrganisations(sql: Sql): Promise<{ id: string; nom: string }[]> {
  return sql<{ id: string; nom: string }[]>`
    select id, raison_sociale || coalesce(' (' || sigle || ')', '') as nom from organisation where actif order by lower(raison_sociale) limit 2000`;
}
