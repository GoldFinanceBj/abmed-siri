import "server-only";
import { z } from "zod";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { pagination, PAR_PAGE_MAX, PORTEES, UUID, type Portee } from "@/modules/interfaces/regles";

// L'API v1 (TEC-07, REF-09) : les objets du socle de données, en lecture,
// pour les systèmes des partenaires. Chaque point dit sa portée, ses
// paramètres et la forme de ce qu'il rend ; le document OpenAPI est écrit
// à partir des mêmes définitions (openapi()). Ce qui sort :
//   - le répertoire des AMM publiées, comme la page publique ;
//   - les produits (substances, présentations et GTIN, fabricants), sauf ceux
//     dont l'AMM est signée mais pas encore publiée ;
//   - les autorisations, sauf les AMM non publiées et les refus, sans leurs
//     conditions ni leur dossier ;
//   - les organisations, sans courriel ni téléphone ;
//   - les établissements, sans le nom ni la qualité de leur responsable ;
//   - les nomenclatures ; les alertes qualité diffusées au public.
// Aucune donnée de personne physique, aucun dossier, aucune pièce.

export type Resultat = { corps: unknown; elements?: number | null };

// ── Formes rendues ────────────────────────────────────────────────────────

const Jour = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Date (AAAA-MM-JJ)");
const Horodatage = z.string().describe("Horodatage ISO 8601, en temps universel");
const Id = z.string().describe("Identifiant (UUID)");

const Repertoire = z
  .object({
    id: Id,
    numero: z.string().describe("Numéro de l'autorisation"),
    sigle: z.string(),
    libelle: z.string(),
    statut: z.enum(["valide", "suspendue", "retiree", "expiree"]),
    delivree_le: Jour.nullable(),
    expire_le: Jour.nullable(),
    suspension_fin: Jour.nullable().describe("Fin d'une suspension à durée fixée"),
    publiee_le: Jour,
    produit_id: Id,
    produit: z.string(),
    categorie: z.string(),
    code_atc: z.string().nullable(),
    forme: z.string().nullable(),
    voie: z.string().nullable(),
    substances: z.string().nullable().describe("DCI, dosage et unité, séparées par « ; »"),
    titulaire: z.string().nullable(),
    titulaire_pays: z.string().nullable().describe("Code ISO 3166-1 du pays du titulaire"),
  })
  .describe("Une autorisation de mise sur le marché publiée au répertoire");

const Produit = z
  .object({
    id: Id,
    nom: z.string(),
    categorie: z.enum(["medicament", "vaccin", "dispositif", "reactif", "complement", "cosmetique", "autre"]),
    forme: z.string().nullable().describe("Code de la nomenclature « forme »"),
    voie: z.string().nullable().describe("Code de la nomenclature « voie »"),
    code_atc: z.string().nullable(),
    titulaire_id: Id.nullable().describe("Organisation titulaire"),
    substances: z.array(
      z.object({ rang: z.number().int(), dci: z.string(), dosage: z.number().nullable(), unite: z.string().nullable().describe("Code de la nomenclature « unite »") }),
    ),
    presentations: z.array(z.object({ id: Id, libelle: z.string(), code_gtin: z.string().nullable(), statut: z.enum(["active", "retiree"]) })),
    fabricants: z.array(z.object({ organisation_id: Id, operation: z.enum(["fabrication", "conditionnement", "controle", "liberation"]) })),
    cree_le: Horodatage,
  })
  .describe("Un produit du référentiel");

const Autorisation = z
  .object({
    id: Id,
    type: z.enum(["amm", "licence", "agrement", "autorisation_importation", "autorisation_essai", "autre"]),
    numero: z.string(),
    sigle: z.string().nullable(),
    libelle: z.string().nullable(),
    statut: z.enum(["valide", "suspendue", "retiree", "expiree"]),
    delivree_le: Jour.nullable(),
    expire_le: Jour.nullable(),
    suspension_fin: Jour.nullable(),
    publiee_le: Jour.nullable().describe("Inscription au répertoire public (AMM)"),
    organisation_id: Id.nullable(),
    produit_id: Id.nullable(),
    etablissement_id: Id.nullable(),
  })
  .describe("Une autorisation délivrée par l'agence (AMM, licence, agrément, autorisation d'importation…)");

const Organisation = z
  .object({
    id: Id,
    types: z.array(z.enum(["titulaire", "fabricant", "distributeur", "exploitant", "laboratoire", "promoteur", "partenaire", "autre"])),
    raison_sociale: z.string(),
    sigle: z.string().nullable(),
    pays: z.string().describe("Code ISO 3166-1"),
    identifiant_national: z.string().nullable(),
    adresse: z.string().nullable(),
    ville: z.string().nullable(),
    actif: z.boolean(),
  })
  .describe("Une organisation (titulaire, fabricant, distributeur…)");

const Etablissement = z
  .object({
    id: Id,
    organisation_id: Id.nullable(),
    nom: z.string(),
    categorie: z.string().describe("Code de la nomenclature « categorie_etablissement »"),
    adresse: z.string().nullable(),
    commune: z.string().nullable(),
    departement: z.string().nullable(),
    latitude: z.number().nullable(),
    longitude: z.number().nullable(),
    statut: z.enum(["actif", "suspendu", "ferme"]),
  })
  .describe("Un établissement pharmaceutique");

const Nomenclature = z
  .object({ liste: z.string(), code: z.string(), libelle: z.string(), ordre: z.number().int(), actif: z.boolean() })
  .describe("Une entrée d'une nomenclature (formes, voies, unités, catégories…)");

const Alerte = z
  .object({
    id: Id,
    numero: z.string(),
    nature: z.enum(["qualite_inferieure", "non_autorise", "falsifie"]),
    titre: z.string(),
    designation: z.string(),
    lots: z.array(z.string()),
    fabricant_declare: z.string().nullable(),
    description: z.string().nullable(),
    conseil: z.string(),
    mesure: z.string().describe("Mesure demandée (retrait, rappel, consignation…)"),
    diffusee_le: Horodatage.nullable(),
    levee_le: Horodatage.nullable(),
    motif_levee: z.string().nullable(),
    complements: z.array(z.object({ le: Horodatage, texte: z.string() })),
  })
  .describe("Une alerte qualité (produit de qualité inférieure ou falsifié) diffusée au public");

export const SCHEMAS = { Repertoire, Produit, Autorisation, Organisation, Etablissement, Nomenclature, Alerte } as const;
type NomSchema = keyof typeof SCHEMAS;

// ── Lecture des paramètres ────────────────────────────────────────────────

class Parametres {
  constructor(private readonly p: URLSearchParams) {}
  texte(nom: string, max = 120): string | null {
    const v = this.p.get(nom)?.trim();
    if (!v) return null;
    if (v.length > max) throw new ErreurMetier(`Le paramètre « ${nom} » dépasse ${max} caractères.`);
    return v;
  }
  forme(nom: string, motif: RegExp, attendu: string): string | null {
    const v = this.texte(nom);
    if (v !== null && !motif.test(v)) throw new ErreurMetier(`Le paramètre « ${nom} » doit être ${attendu}.`);
    return v;
  }
  parmi<T extends string>(nom: string, valeurs: readonly T[]): T | null {
    const v = this.texte(nom);
    if (v !== null && !valeurs.includes(v as T)) throw new ErreurMetier(`Le paramètre « ${nom} » vaut ${valeurs.map((x) => `« ${x} »`).join(", ")}.`);
    return v as T | null;
  }
  id(nom: string) {
    return this.forme(nom, UUID, "un identifiant (UUID)");
  }
  page() {
    const r = pagination(this.p);
    if (typeof r === "string") throw new ErreurMetier(r);
    return r;
  }
}

/** Motif ILIKE d'une recherche libre (les jokers tapés sont pris à la lettre). */
const contient = (x: string) => `%${x.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

function enveloppe<T>(url: URL, donnees: (T & { total?: number })[], page: { page: number; parPage: number }): Resultat {
  const total = donnees.length ? Number(donnees[0]!.total) : 0;
  const suivante = page.page * page.parPage < total ? new URL(url) : null;
  suivante?.searchParams.set("page", String(page.page + 1));
  return {
    corps: {
      donnees: donnees.map(({ total: _, ...x }) => x),
      page: page.page,
      par_page: page.parPage,
      total,
      suivante: suivante ? `${suivante.pathname}${suivante.search}` : null,
    },
    elements: donnees.length,
  };
}

const un = (x: unknown | undefined): Resultat => {
  if (!x) throw new Introuvable();
  return { corps: x, elements: 1 };
};

const idDuChemin = (id: string) => {
  if (!UUID.test(id)) throw new Introuvable();
  return id.toLowerCase();
};

// ── Répertoire ────────────────────────────────────────────────────────────

const STATUTS_PUBLICS = ["valide", "suspendue", "retiree", "expiree"] as const;

async function repertoire(sql: Sql, url: URL): Promise<Resultat> {
  const p = new Parametres(url.searchParams);
  const q = p.texte("q");
  const statut = p.parmi("statut", STATUTS_PUBLICS);
  const atc = p.forme("code_atc", /^[A-Z][0-9A-Z]{0,6}$/, "un code ATC (ou son début)");
  const pg = p.page();
  const l = await sql`
    select count(*) over () as total, r.id, r.numero, r.sigle, r.libelle, r.statut, r.delivree_le, r.expire_le, r.suspension_fin, r.publiee_le,
           r.produit_id, r.produit, r.categorie, r.code_atc, r.forme, r.voie, r.substances, r.titulaire, r.titulaire_pays
    from repertoire_public r
    where true
      ${q ? sql`and (r.produit ilike ${contient(q)} or r.substances ilike ${contient(q)} or r.numero ilike ${contient(q)} or r.titulaire ilike ${contient(q)})` : sql``}
      ${statut ? sql`and r.statut = ${statut}` : sql``}
      ${atc ? sql`and r.code_atc like ${`${atc}%`}` : sql``}
    order by r.produit, r.numero
    limit ${pg.parPage} offset ${(pg.page - 1) * pg.parPage}`;
  return enveloppe(url, l, pg);
}

// ── Produits ──────────────────────────────────────────────────────────────

const PRODUIT_PUBLIABLE = (sql: Sql) => sql`
  (not exists (select 1 from autorisation a where a.produit_id = p.id and a.type = 'amm')
   or exists (select 1 from autorisation a where a.produit_id = p.id and a.type = 'amm' and a.publiee_le is not null))`;

const colonnesProduit = (sql: Sql) => sql`
  p.id, p.nom, p.categorie, p.forme, p.voie, p.code_atc, p.titulaire_id, p.cree_le,
  coalesce((select json_agg(json_build_object('rang', s.rang, 'dci', s.dci, 'dosage', s.dosage, 'unite', s.unite) order by s.rang)
            from produit_substance s where s.produit_id = p.id), '[]'::json) as substances,
  coalesce((select json_agg(json_build_object('id', x.id, 'libelle', x.libelle, 'code_gtin', x.code_gtin, 'statut', x.statut) order by x.cree_le, x.id)
            from presentation x where x.produit_id = p.id), '[]'::json) as presentations,
  coalesce((select json_agg(json_build_object('organisation_id', f.organisation_id, 'operation', f.operation) order by f.operation, f.organisation_id)
            from produit_fabricant f where f.produit_id = p.id), '[]'::json) as fabricants`;

async function produits(sql: Sql, url: URL): Promise<Resultat> {
  const p = new Parametres(url.searchParams);
  const q = p.texte("q");
  const gtin = p.forme("gtin", /^[0-9]{8,14}$/, "un code GTIN (8 à 14 chiffres)");
  const atc = p.forme("code_atc", /^[A-Z][0-9A-Z]{0,6}$/, "un code ATC (ou son début)");
  const titulaire = p.id("titulaire_id");
  const pg = p.page();
  const l = await sql`
    select count(*) over () as total, ${colonnesProduit(sql)}
    from produit p
    where ${PRODUIT_PUBLIABLE(sql)}
      ${q ? sql`and (p.nom ilike ${contient(q)} or exists (select 1 from produit_substance s where s.produit_id = p.id and s.dci ilike ${contient(q)}))` : sql``}
      ${gtin ? sql`and exists (select 1 from presentation x where x.produit_id = p.id and x.code_gtin = ${gtin})` : sql``}
      ${atc ? sql`and p.code_atc like ${`${atc}%`}` : sql``}
      ${titulaire ? sql`and p.titulaire_id = ${titulaire}` : sql``}
    order by p.nom, p.id
    limit ${pg.parPage} offset ${(pg.page - 1) * pg.parPage}`;
  return enveloppe(url, l, pg);
}

async function produit(sql: Sql, id: string): Promise<Resultat> {
  const [x] = await sql`select ${colonnesProduit(sql)} from produit p where p.id = ${idDuChemin(id)} and ${PRODUIT_PUBLIABLE(sql)}`;
  return un(x);
}

// ── Autorisations ─────────────────────────────────────────────────────────

const colonnesAutorisation = (sql: Sql) => sql`
  a.id, a.type, a.numero, a.sigle, a.libelle, a.statut, a.delivree_le, a.expire_le, a.suspension_fin, a.publiee_le,
  a.organisation_id, a.produit_id, a.etablissement_id`;
const AUTORISATION_PUBLIABLE = (sql: Sql) => sql`(a.statut <> 'refusee' and (a.type <> 'amm' or a.publiee_le is not null))`;
const TYPES = ["amm", "licence", "agrement", "autorisation_importation", "autorisation_essai", "autre"] as const;

async function autorisations(sql: Sql, url: URL): Promise<Resultat> {
  const p = new Parametres(url.searchParams);
  const type = p.parmi("type", TYPES);
  const statut = p.parmi("statut", STATUTS_PUBLICS);
  const numero = p.texte("numero", 60);
  const produitId = p.id("produit_id");
  const etablissementId = p.id("etablissement_id");
  const organisationId = p.id("organisation_id");
  const pg = p.page();
  const l = await sql`
    select count(*) over () as total, ${colonnesAutorisation(sql)}
    from autorisation a
    where ${AUTORISATION_PUBLIABLE(sql)}
      ${type ? sql`and a.type = ${type}` : sql``}
      ${statut ? sql`and a.statut = ${statut}` : sql``}
      ${numero ? sql`and a.numero = ${numero}` : sql``}
      ${produitId ? sql`and a.produit_id = ${produitId}` : sql``}
      ${etablissementId ? sql`and a.etablissement_id = ${etablissementId}` : sql``}
      ${organisationId ? sql`and a.organisation_id = ${organisationId}` : sql``}
    order by a.type, a.numero
    limit ${pg.parPage} offset ${(pg.page - 1) * pg.parPage}`;
  return enveloppe(url, l, pg);
}

async function autorisation(sql: Sql, id: string): Promise<Resultat> {
  const [x] = await sql`select ${colonnesAutorisation(sql)} from autorisation a where a.id = ${idDuChemin(id)} and ${AUTORISATION_PUBLIABLE(sql)}`;
  return un(x);
}

// ── Organisations, établissements, nomenclatures ──────────────────────────

const colonnesOrganisation = (sql: Sql) => sql`o.id, o.types, o.raison_sociale, o.sigle, o.pays, o.identifiant_national, o.adresse, o.ville, o.actif`;

async function organisations(sql: Sql, url: URL): Promise<Resultat> {
  const p = new Parametres(url.searchParams);
  const q = p.texte("q");
  const type = p.parmi("type", ["titulaire", "fabricant", "distributeur", "exploitant", "laboratoire", "promoteur", "partenaire", "autre"] as const);
  const pays = p.forme("pays", /^[A-Z]{2}$/, "un code pays ISO (deux lettres capitales)");
  const pg = p.page();
  const l = await sql`
    select count(*) over () as total, ${colonnesOrganisation(sql)}
    from organisation o
    where true
      ${q ? sql`and (o.raison_sociale ilike ${contient(q)} or o.sigle ilike ${contient(q)} or o.identifiant_national = ${q})` : sql``}
      ${type ? sql`and ${type} = any(o.types)` : sql``}
      ${pays ? sql`and o.pays = ${pays}` : sql``}
    order by o.raison_sociale, o.id
    limit ${pg.parPage} offset ${(pg.page - 1) * pg.parPage}`;
  return enveloppe(url, l, pg);
}

async function organisation(sql: Sql, id: string): Promise<Resultat> {
  const [x] = await sql`select ${colonnesOrganisation(sql)} from organisation o where o.id = ${idDuChemin(id)}`;
  return un(x);
}

const colonnesEtablissement = (sql: Sql) => sql`
  e.id, e.organisation_id, e.nom, e.categorie, e.adresse, e.commune, e.departement,
  e.latitude::float8 as latitude, e.longitude::float8 as longitude, e.statut`;

async function etablissements(sql: Sql, url: URL): Promise<Resultat> {
  const p = new Parametres(url.searchParams);
  const q = p.texte("q");
  const categorie = p.forme("categorie", /^[A-Za-z0-9_.-]{1,40}$/, "un code de catégorie");
  const statut = p.parmi("statut", ["actif", "suspendu", "ferme"] as const);
  const commune = p.texte("commune");
  const departement = p.texte("departement");
  const organisationId = p.id("organisation_id");
  const pg = p.page();
  const l = await sql`
    select count(*) over () as total, ${colonnesEtablissement(sql)}
    from etablissement e
    where true
      ${q ? sql`and e.nom ilike ${contient(q)}` : sql``}
      ${categorie ? sql`and e.categorie = ${categorie}` : sql``}
      ${statut ? sql`and e.statut = ${statut}` : sql``}
      ${commune ? sql`and e.commune ilike ${commune}` : sql``}
      ${departement ? sql`and e.departement ilike ${departement}` : sql``}
      ${organisationId ? sql`and e.organisation_id = ${organisationId}` : sql``}
    order by e.nom, e.id
    limit ${pg.parPage} offset ${(pg.page - 1) * pg.parPage}`;
  return enveloppe(url, l, pg);
}

async function etablissement(sql: Sql, id: string): Promise<Resultat> {
  const [x] = await sql`select ${colonnesEtablissement(sql)} from etablissement e where e.id = ${idDuChemin(id)}`;
  return un(x);
}

async function nomenclatures(sql: Sql, url: URL): Promise<Resultat> {
  const p = new Parametres(url.searchParams);
  const liste = p.forme("liste", /^[a-z_]{2,40}$/, "le nom d'une liste (lettres minuscules et « _ »)");
  const pg = p.page();
  const l = await sql`
    select count(*) over () as total, n.liste, n.code, n.libelle, n.ordre, n.actif
    from nomenclature n
    where true ${liste ? sql`and n.liste = ${liste}` : sql``}
    order by n.liste, n.ordre, n.code
    limit ${pg.parPage} offset ${(pg.page - 1) * pg.parPage}`;
  return enveloppe(url, l, pg);
}

// ── Alertes ───────────────────────────────────────────────────────────────

async function alertes(sql: Sql, url: URL): Promise<Resultat> {
  const p = new Parametres(url.searchParams);
  const depuis = p.forme("depuis", /^\d{4}-\d{2}-\d{2}$/, "une date AAAA-MM-JJ");
  const levees = p.parmi("levees", ["oui", "non"] as const);
  const pg = p.page();
  const l = await sql`
    select count(*) over () as total, a.id, a.numero, a.nature, a.titre, a.designation, a.lots, a.fabricant_declare, a.description, a.conseil,
           a.mesure_libelle as mesure, a.diffusee_le, a.levee_le, a.motif_levee,
           coalesce((select json_agg(json_build_object('le', c.le, 'texte', c.texte) order by c.le) from complements_alertes_publiques c where c.alerte_id = a.id), '[]'::json) as complements
    from alertes_publiques a
    where true
      ${depuis ? sql`and a.diffusee_le >= ${depuis}::date` : sql``}
      ${levees === "non" ? sql`and a.levee_le is null` : sql``}
    order by a.diffusee_le desc nulls last, a.numero
    limit ${pg.parPage} offset ${(pg.page - 1) * pg.parPage}`;
  return enveloppe(url, l, pg);
}

// ── Les points de l'API ───────────────────────────────────────────────────

type Param = { nom: string; description: string; type?: "string" | "integer"; enum?: readonly string[] };
const PAGES: Param[] = [
  { nom: "page", description: "Page demandée (1 par défaut)", type: "integer" },
  { nom: "par_page", description: `Éléments par page (50 par défaut, ${PAR_PAGE_MAX} au plus)`, type: "integer" },
];

export type Point = {
  chemin: string;
  portee: Portee;
  resume: string;
  schema: NomSchema;
  /** Liste paginée, ou un seul objet désigné par {id}. */
  liste: boolean;
  parametres: Param[];
  lire: (sql: Sql, url: URL, id?: string) => Promise<Resultat>;
};

export const POINTS: Point[] = [
  {
    chemin: "/repertoire",
    portee: "repertoire.lire",
    resume: "AMM publiées au répertoire",
    schema: "Repertoire",
    liste: true,
    parametres: [
      { nom: "q", description: "Recherche dans le nom du produit, les substances, le numéro, le titulaire" },
      { nom: "statut", description: "Statut de l'autorisation", enum: STATUTS_PUBLICS },
      { nom: "code_atc", description: "Code ATC, ou son début" },
      ...PAGES,
    ],
    lire: repertoire,
  },
  {
    chemin: "/produits",
    portee: "referentiels.lire",
    resume: "Produits, avec leurs substances, présentations (GTIN) et fabricants",
    schema: "Produit",
    liste: true,
    parametres: [
      { nom: "q", description: "Recherche dans le nom ou les DCI" },
      { nom: "gtin", description: "Code GTIN d'une présentation" },
      { nom: "code_atc", description: "Code ATC, ou son début" },
      { nom: "titulaire_id", description: "Organisation titulaire (UUID)" },
      ...PAGES,
    ],
    lire: produits,
  },
  { chemin: "/produits/{id}", portee: "referentiels.lire", resume: "Un produit", schema: "Produit", liste: false, parametres: [], lire: (s, _u, id) => produit(s, id!) },
  {
    chemin: "/autorisations",
    portee: "referentiels.lire",
    resume: "Autorisations : AMM publiées, licences, agréments, autorisations d'importation et d'essai",
    schema: "Autorisation",
    liste: true,
    parametres: [
      { nom: "type", description: "Type d'autorisation", enum: TYPES },
      { nom: "statut", description: "Statut", enum: STATUTS_PUBLICS },
      { nom: "numero", description: "Numéro exact" },
      { nom: "produit_id", description: "Produit (UUID)" },
      { nom: "etablissement_id", description: "Établissement (UUID)" },
      { nom: "organisation_id", description: "Organisation titulaire (UUID)" },
      ...PAGES,
    ],
    lire: autorisations,
  },
  { chemin: "/autorisations/{id}", portee: "referentiels.lire", resume: "Une autorisation", schema: "Autorisation", liste: false, parametres: [], lire: (s, _u, id) => autorisation(s, id!) },
  {
    chemin: "/organisations",
    portee: "referentiels.lire",
    resume: "Organisations : titulaires, fabricants, distributeurs…",
    schema: "Organisation",
    liste: true,
    parametres: [
      { nom: "q", description: "Recherche dans la raison sociale ou le sigle ; identifiant national exact" },
      { nom: "type", description: "Type d'organisation", enum: ["titulaire", "fabricant", "distributeur", "exploitant", "laboratoire", "promoteur", "partenaire", "autre"] },
      { nom: "pays", description: "Code pays ISO 3166-1 (deux lettres)" },
      ...PAGES,
    ],
    lire: organisations,
  },
  { chemin: "/organisations/{id}", portee: "referentiels.lire", resume: "Une organisation", schema: "Organisation", liste: false, parametres: [], lire: (s, _u, id) => organisation(s, id!) },
  {
    chemin: "/etablissements",
    portee: "referentiels.lire",
    resume: "Établissements pharmaceutiques",
    schema: "Etablissement",
    liste: true,
    parametres: [
      { nom: "q", description: "Recherche dans le nom" },
      { nom: "categorie", description: "Code de catégorie" },
      { nom: "statut", description: "Statut", enum: ["actif", "suspendu", "ferme"] },
      { nom: "commune", description: "Commune (nom exact, sans tenir compte de la casse)" },
      { nom: "departement", description: "Département (nom exact, sans tenir compte de la casse)" },
      { nom: "organisation_id", description: "Organisation exploitante (UUID)" },
      ...PAGES,
    ],
    lire: etablissements,
  },
  { chemin: "/etablissements/{id}", portee: "referentiels.lire", resume: "Un établissement", schema: "Etablissement", liste: false, parametres: [], lire: (s, _u, id) => etablissement(s, id!) },
  {
    chemin: "/nomenclatures",
    portee: "referentiels.lire",
    resume: "Nomenclatures (formes, voies, unités, catégories…)",
    schema: "Nomenclature",
    liste: true,
    parametres: [{ nom: "liste", description: "Nom de la liste (forme, voie, unite…)" }, ...PAGES],
    lire: nomenclatures,
  },
  {
    chemin: "/alertes",
    portee: "alertes.lire",
    resume: "Alertes qualité diffusées au public, avec leurs compléments",
    schema: "Alerte",
    liste: true,
    parametres: [
      { nom: "depuis", description: "Alertes diffusées depuis cette date (AAAA-MM-JJ)" },
      { nom: "levees", description: "« non » : seulement les alertes en cours", enum: ["oui", "non"] },
      ...PAGES,
    ],
    lire: alertes,
  },
];

export function point(chemin: string): Point {
  const p = POINTS.find((x) => x.chemin === chemin);
  if (!p) throw new Error(`Point d'API inconnu : ${chemin}`);
  return p;
}

// ── Document OpenAPI ──────────────────────────────────────────────────────

function enJsonSchema(s: z.ZodType): Record<string, unknown> {
  const { $schema: _, ...reste } = z.toJSONSchema(s, { target: "draft-2020-12", io: "output" }) as Record<string, unknown>;
  return reste;
}

/** Le document OpenAPI 3.1 de l'API v1, écrit à partir des définitions ci-dessus. */
export function openapi(origine: string, agence: string): Record<string, unknown> {
  const erreur = { $ref: "#/components/schemas/Erreur" };
  const reponsesCommunes = {
    "400": { description: "Paramètre incorrect", content: { "application/json": { schema: erreur } } },
    "401": { description: "Jeton absent, inconnu, expiré ou révoqué", content: { "application/json": { schema: erreur } } },
    "403": { description: "Connecteur fermé ou coupé, ou portée manquante", content: { "application/json": { schema: erreur } } },
    "429": { description: "Trop d'appels en une minute (en-tête Retry-After)", content: { "application/json": { schema: erreur } } },
  };
  const paths: Record<string, unknown> = {};
  for (const p of POINTS) {
    const ref = { $ref: `#/components/schemas/${p.schema}` };
    const corps = p.liste
      ? {
          type: "object",
          required: ["donnees", "page", "par_page", "total", "suivante"],
          properties: {
            donnees: { type: "array", items: ref },
            page: { type: "integer" },
            par_page: { type: "integer" },
            total: { type: "integer", description: "Nombre total d'éléments" },
            suivante: { type: ["string", "null"], description: "Chemin de la page suivante, ou null" },
          },
        }
      : ref;
    paths[p.chemin] = {
      get: {
        summary: p.resume,
        operationId: `lire${p.chemin.replace(/\{id\}/, "Un").replace(/[^A-Za-z]/g, "_")}`,
        tags: [p.portee],
        security: [{ jeton: [p.portee] }],
        parameters: [
          ...(p.liste ? [] : [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }]),
          ...p.parametres.map((x) => ({
            name: x.nom,
            in: "query",
            required: false,
            description: x.description,
            schema: { type: x.type ?? "string", ...(x.enum ? { enum: x.enum } : {}) },
          })),
        ],
        responses: {
          "200": { description: "Succès", content: { "application/json": { schema: corps } } },
          ...reponsesCommunes,
          ...(p.liste ? {} : { "404": { description: "Introuvable", content: { "application/json": { schema: erreur } } } }),
        },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: `API de SIRI — ${agence}`,
      version: "1.0.0",
      description:
        "Lecture des objets du socle de données de l'agence par les systèmes des partenaires. Chaque partenaire reçoit de l'agence un jeton, " +
        "à présenter dans l'en-tête « Authorization: Bearer … » ; il porte des portées (répertoire, référentiels, alertes). Les dates sont au " +
        "format AAAA-MM-JJ, les horodatages en ISO 8601 (temps universel). Aucune donnée de personne physique n'est servie. Chaque appel est " +
        "inscrit au suivi des appels de l'agence.",
    },
    servers: [{ url: `${origine}/api/v1` }],
    tags: Object.entries(PORTEES).map(([name, description]) => ({ name, description })),
    components: {
      securitySchemes: { jeton: { type: "http", scheme: "bearer", description: "Jeton remis par l'agence (siri_xx_…)" } },
      schemas: {
        ...Object.fromEntries(Object.entries(SCHEMAS).map(([k, s]) => [k, enJsonSchema(s)])),
        Erreur: { type: "object", required: ["message"], properties: { message: { type: "string", description: "Ce qu'il faut faire, en une phrase" } } },
      },
    },
    paths,
  };
}
