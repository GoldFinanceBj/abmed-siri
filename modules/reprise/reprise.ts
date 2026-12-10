import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type postgres from "postgres";
import { peutReprendreDonnees, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { csv } from "@/lib/csv";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import type { Stockage } from "@/lib/stockage";
import { nomDeCle } from "@/modules/ged/regles";
import { estUuid } from "@/modules/referentiels/referentiels";
import {
  classer,
  cleOrganisation,
  compter,
  ecarts,
  ENTETE_RAPPORT,
  lignesRapport,
  lire,
  modele,
  normaliser,
  valeursComparees,
  type Anomalie,
  type Colonnes,
  type Decompte,
  type DonneesAmm,
  type DonneesEtablissement,
  type Encodage,
  type Lecture,
  type LigneClassee,
  type Listes,
  type Nature,
  type Sort,
  type Valeurs,
} from "./regles";

// Reprise des données (lot 5, #5c ; REF-08, TEC-12) : analyse d'un fichier
// (rien n'est écrit), puis reprise en une transaction. Le fichier source est
// gardé dans le stockage ; chaque ligne, son sort et ses anomalies forment le
// rapport du lot, qui ne change plus (0038). Une ligne qui contredit SIRI est
// écartée : le fichier n'écrit jamais par-dessus SIRI.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

/** 4 Mo : environ 20 000 lignes d'AMM ; au-delà, un fichier par tranche. */
export const TAILLE_MAX = 4 * 1024 * 1024;

const PAQUET = 500;
const paquets = <T>(l: T[], n = PAQUET): T[][] => Array.from({ length: Math.ceil(l.length / n) }, (_, i) => l.slice(i * n, (i + 1) * n));

async function lireListes(sql: Executeur): Promise<Listes> {
  const r = await sql<{ liste: keyof Listes; code: string; libelle: string; actif: boolean }[]>`
    select liste, code, libelle, actif from nomenclature
    where liste in ('categorie_etablissement', 'forme', 'voie', 'unite') order by liste, ordre, libelle`;
  const l: Listes = { categorie_etablissement: [], forme: [], voie: [], unite: [] };
  for (const x of r) l[x.liste].push({ code: x.code, libelle: x.libelle, actif: x.actif });
  return l;
}

type Existant = { id: string; type: string; valeurs: Valeurs };

/** Ce que SIRI tient pour ces numéros (en majuscules) : AMM, ou licences et agréments. */
async function existants(sql: Executeur, nature: Nature, cles: string[], typesVoulus = new Map<string, string>()): Promise<Map<string, Existant>> {
  const m = new Map<string, Existant>();
  if (!cles.length) return m;
  for (const p of paquets([...new Set(cles)], 2000)) {
    if (nature === "amm") {
      const r = await sql<{ cle: string; id: string; nom: string | null; titulaire: string | null; dci: string | null; delivree_le: string | null; expire_le: string | null; statut: string }[]>`
        select upper(btrim(a.numero)) as cle, a.id, p.nom,
               coalesce(t.raison_sociale, o.raison_sociale) as titulaire,
               (select string_agg(s.dci, ' + ' order by s.rang) from produit_substance s where s.produit_id = a.produit_id) as dci,
               a.delivree_le::text as delivree_le, a.expire_le::text as expire_le, a.statut
        from autorisation a
        left join produit p on p.id = a.produit_id
        left join organisation t on t.id = p.titulaire_id
        left join organisation o on o.id = a.organisation_id
        where a.type = 'amm' and upper(btrim(a.numero)) = any(${p}::text[])
        order by a.cree_le`;
      for (const x of r) {
        if (m.has(x.cle)) continue;
        m.set(x.cle, { id: x.id, type: "amm", valeurs: { nom: x.nom, titulaire: x.titulaire, dci: x.dci, delivree_le: x.delivree_le, expire_le: x.expire_le, statut: x.statut } });
      }
    } else {
      const r = await sql<{ cle: string; id: string; type: string; nom: string | null; categorie: string | null; commune: string | null; delivree_le: string | null; expire_le: string | null; statut: string }[]>`
        select upper(btrim(a.numero)) as cle, a.id, a.type, e.nom, e.categorie, e.commune,
               a.delivree_le::text as delivree_le, a.expire_le::text as expire_le, a.statut
        from autorisation a left join etablissement e on e.id = a.etablissement_id
        where a.type in ('licence', 'agrement') and upper(btrim(a.numero)) = any(${p}::text[])
        order by a.cree_le`;
      for (const x of r) {
        const deja = m.get(x.cle);
        // Une licence et un agrément de même numéro : celui du type que porte le fichier.
        if (deja && (deja.type === typesVoulus.get(x.cle) || x.type !== typesVoulus.get(x.cle))) continue;
        m.set(x.cle, { id: x.id, type: x.type, valeurs: { nom: x.nom, categorie: x.categorie, commune: x.commune, type: x.type, delivree_le: x.delivree_le, expire_le: x.expire_le, statut: x.statut } });
      }
    }
  }
  return m;
}

type Organisation = { id: string; types: string[] };

async function organisations(sql: Executeur): Promise<Map<string, Organisation>> {
  const r = await sql<{ id: string; raison_sociale: string; types: string[] }[]>`
    select id, raison_sociale, types from organisation order by cree_le, id`;
  const m = new Map<string, Organisation>();
  for (const o of r) {
    const k = cleOrganisation(o.raison_sociale);
    if (k && !m.has(k)) m.set(k, { id: o.id, types: o.types });
  }
  return m;
}

type Preparation = { lecture: Lecture; lignes: LigneClassee[]; existants: Map<string, Existant>; organisations: Map<string, Organisation> };

async function preparer(sql: Executeur, nature: Nature, octets: Uint8Array, jour: string): Promise<Preparation> {
  const lecture = lire(nature, octets, await lireListes(sql), jour);
  if ("erreur" in lecture) throw new ErreurMetier(lecture.erreur);
  const types = new Map<string, string>();
  if (nature === "etablissements") for (const l of lecture.lignes) if (l.cle && l.donnees && !types.has(l.cle)) types.set(l.cle, (l.donnees as DonneesEtablissement).type);
  const [ex, orgs] = await Promise.all([
    existants(sql, nature, lecture.lignes.flatMap((l) => (l.cle ? [l.cle] : [])), types),
    nature === "amm" ? organisations(sql) : Promise.resolve(new Map<string, Organisation>()),
  ]);
  const valeurs = new Map([...ex].map(([k, v]) => [k, v.valeurs]));
  return { lecture, lignes: classer(nature, lecture.lignes, valeurs, new Set(orgs.keys())), existants: ex, organisations: orgs };
}

const SEPARATEURS = { ";": "point-virgule", ",": "virgule", "\t": "tabulation" } as const;

export type LigneApercu = { ligne: number; cle: string | null; nom: string | null; sort: Sort; anomalies: Anomalie[] };

export type Apercu = {
  nature: Nature;
  fichier: { nom: string; taille: number; sha256: string };
  encodage: Encodage;
  separateur: string;
  colonnes: Colonnes;
  decompte: Decompte;
  /** Les lignes qui portent une anomalie, écartées d'abord ; 500 au plus. */
  lignes: LigneApercu[];
  autres: number;
};

const APERCU_MAX = 500;

function exigerDroit(c: Compte) {
  if (!peutReprendreDonnees(c)) throw new Introuvable();
}

function controlerFichier(nom: string, octets: Uint8Array) {
  if (!octets.length) throw new ErreurMetier("Le fichier est vide : choisissez le fichier CSV du stock.");
  if (octets.length > TAILLE_MAX) throw new ErreurMetier("Fichier trop lourd : 4 Mo au plus ; découpez le stock en plusieurs fichiers.");
  if (!/\.(csv|txt|tsv)$/i.test(nom)) throw new ErreurMetier("Enregistrez le tableur au format CSV (.csv), puis réessayez.");
}

const empreinte = (o: Uint8Array) => createHash("sha256").update(o).digest("hex");

/** Lit et contrôle le fichier, sans rien écrire : ce que la reprise ferait. */
export async function analyser(sql: Sql, compte: Compte, jour: string, nature: Nature, nom: string, octets: Uint8Array): Promise<Apercu> {
  exigerDroit(compte);
  controlerFichier(nom, octets);
  const p = await preparer(sql, nature, octets, jour);
  const avec = p.lignes.filter((l) => l.anomalies.length);
  avec.sort((a, b) => Number(b.sort === "ecartee") - Number(a.sort === "ecartee") || a.ligne - b.ligne);
  return {
    nature,
    fichier: { nom, taille: octets.length, sha256: empreinte(octets) },
    encodage: p.lecture.encodage,
    separateur: SEPARATEURS[p.lecture.separateur],
    colonnes: p.lecture.colonnes,
    decompte: compter(p.lignes),
    lignes: avec.slice(0, APERCU_MAX).map(({ ligne, cle, nom: n, sort, anomalies }) => ({ ligne, cle, nom: n, sort, anomalies })),
    autres: Math.max(0, avec.length - APERCU_MAX),
  };
}

/** Le rapport de l'analyse (CSV), avant toute reprise. */
export async function rapportApercu(sql: Sql, compte: Compte, jour: string, nature: Nature, nom: string, octets: Uint8Array): Promise<string> {
  exigerDroit(compte);
  controlerFichier(nom, octets);
  const p = await preparer(sql, nature, octets, jour);
  return csv(ENTETE_RAPPORT, lignesRapport(p.lignes));
}

export type BilanReprise = { lotId: string; decompte: Decompte; concordantes: number; organisationsCreees: number };

type Qui = { compte: Compte; adresseIp: string | null };

/**
 * Reprend le fichier : garde la source, crée ce qui manque, relit SIRI pour
 * la réconciliation, puis inscrit le lot, ses lignes et le journal. Une seule
 * reprise à la fois ; l'analyse est refaite sous verrou.
 */
export async function reprendre(
  sql: Sql,
  stockage: Stockage,
  qui: Qui,
  jour: string,
  nature: Nature,
  nom: string,
  octets: Uint8Array,
): Promise<BilanReprise> {
  exigerDroit(qui.compte);
  controlerFichier(nom, octets);
  const lotId = randomUUID();
  const cle = `reprise/${lotId}/${nomDeCle(nom)}`;
  const sha256 = empreinte(octets);
  // Un fichier illisible ne laisse rien dans le stockage.
  const avant = lire(nature, octets, await lireListes(sql), jour);
  if ("erreur" in avant) throw new ErreurMetier(avant.erreur);
  await stockage.ecrire(cle, octets, nom.toLowerCase().endsWith(".csv") ? "text/csv" : "text/plain", nom);
  try {
    return await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('siri_reprise'))`;
      const p = await preparer(tx, nature, octets, jour);
      const lignes = p.lignes;
      const prises = lignes.filter((l) => l.sort === "reprise");
      if (!prises.length && !lignes.some((l) => l.sort === "deja")) {
        throw new ErreurMetier("Aucune ligne à reprendre : corrigez le fichier d'après le rapport, puis réessayez.");
      }
      const ids = new Map<string, string>();
      const organisationsCreees =
        nature === "amm"
          ? await ecrireAmm(tx, qui.compte.id, jour, prises, p.organisations, ids)
          : await ecrireEtablissements(tx, qui.compte.id, prises, ids);
      for (const [k, e] of p.existants) if (!ids.has(k)) ids.set(k, e.id);

      // Réconciliation : SIRI relu après la reprise, ligne par ligne.
      const tenues = lignes.filter((l) => l.sort !== "ecartee");
      const types = new Map(nature === "etablissements" ? tenues.map((l) => [l.cle!, (l.donnees as DonneesEtablissement).type]) : []);
      const relu = await existants(tx, nature, tenues.map((l) => l.cle!), types);
      const concordante = (l: LigneClassee) =>
        l.sort !== "ecartee" && !!relu.get(l.cle!) && !ecarts(nature, valeursComparees(nature, l.donnees!), relu.get(l.cle!)!.valeurs).length;
      const decompte = compter(lignes);
      const concordantes = lignes.filter(concordante).length;

      await tx`
        insert into lot_reprise ${tx({
          id: lotId,
          nature,
          fichier_nom: nom.trim().slice(0, 200) || "fichier.csv",
          fichier_cle: cle,
          sha256,
          taille: octets.length,
          encodage: p.lecture.encodage,
          lignes: decompte.lignes,
          reprises: decompte.reprise,
          deja: decompte.deja,
          ecartees: decompte.ecartee,
          avertissements: decompte.avertissements,
          concordantes,
          organisations_creees: organisationsCreees,
          cree_par: qui.compte.id,
        })}`;
      for (const paquet of paquets(lignes, 1000)) {
        const rangs = paquet.map((l) => ({
          ligne: l.ligne,
          cle: l.cle?.slice(0, 200) ?? null,
          libelle: l.nom?.slice(0, 400) ?? null,
          sort: l.sort,
          autorisation_id: l.sort === "ecartee" ? null : (ids.get(l.cle!) ?? null),
          valeurs: l.valeurs,
          anomalies: l.anomalies,
          concordante: concordante(l),
        }));
        await tx`
          insert into ligne_reprise (lot_id, ligne, cle, libelle, sort, autorisation_id, valeurs, anomalies, concordante)
          select ${lotId}, x.ligne, x.cle, x.libelle, x.sort, x.autorisation_id, x.valeurs, x.anomalies, x.concordante
          from jsonb_to_recordset(${tx.json(rangs as unknown as postgres.JSONValue)})
            as x(ligne integer, cle text, libelle text, sort text, autorisation_id uuid, valeurs jsonb, anomalies jsonb, concordante boolean)`;
      }
      await journaliser(tx, {
        action: "reprise",
        compteId: qui.compte.id,
        adresseIp: qui.adresseIp,
        entite: "lot_reprise",
        entiteId: lotId,
        details: {
          nature,
          fichier: nom,
          sha256,
          lignes: decompte.lignes,
          reprises: decompte.reprise,
          deja: decompte.deja,
          ecartees: decompte.ecartee,
          concordantes,
          organisations_creees: organisationsCreees,
        },
      });
      return { lotId, decompte, concordantes, organisationsCreees };
    });
  } catch (e) {
    // Rien n'a été repris : la source n'a plus d'objet.
    await stockage.supprimer(cle).catch(() => undefined);
    if ((e as { code?: string }).code === "23505") {
      throw new ErreurMetier("Un numéro du fichier vient d'être inscrit dans SIRI : relancez l'analyse, puis la reprise.");
    }
    throw e;
  }
}

/** Produits, substances, présentations, fabricants et AMM ; organisations manquantes. Rend le nombre d'organisations créées. */
async function ecrireAmm(tx: Tx, par: string, jour: string, prises: LigneClassee[], orgs: Map<string, Organisation>, ids: Map<string, string>): Promise<number> {
  const nouvelles = new Map<string, { id: string; types: Set<string>; raison_sociale: string; pays: string | null }>();
  const completees = new Map<string, Set<string>>();
  const organisation = (nom: string | null, pays: string | null, type: "titulaire" | "fabricant"): string | null => {
    const k = nom ? cleOrganisation(nom) : "";
    if (!k) return null;
    const e = orgs.get(k);
    if (e) {
      if (!e.types.includes(type)) completees.set(e.id, (completees.get(e.id) ?? new Set()).add(type));
      return e.id;
    }
    let n = nouvelles.get(k);
    if (!n) nouvelles.set(k, (n = { id: randomUUID(), types: new Set(), raison_sociale: nom!, pays: null }));
    n.types.add(type);
    n.pays ??= pays;
    return n.id;
  };
  const produits: Record<string, unknown>[] = [];
  const substances: Record<string, unknown>[] = [];
  const presentations: Record<string, unknown>[] = [];
  const fabricants: Record<string, unknown>[] = [];
  const autorisations: Record<string, unknown>[] = [];
  for (const l of prises) {
    const d = l.donnees as DonneesAmm;
    const produitId = randomUUID();
    const titulaire = organisation(d.titulaire, d.titulaire_pays, "titulaire");
    const fabricant = organisation(d.fabricant, d.fabricant_pays, "fabricant");
    produits.push({ id: produitId, nom: d.nom, categorie: d.categorie, titulaire_id: titulaire, forme: d.forme, voie: d.voie, code_atc: d.code_atc, cree_par: par });
    d.substances.forEach((s, i) => substances.push({ produit_id: produitId, rang: i + 1, dci: s.dci, dosage: s.dosage, unite: s.unite }));
    if (d.presentation) presentations.push({ produit_id: produitId, libelle: d.presentation });
    if (fabricant) fabricants.push({ produit_id: produitId, organisation_id: fabricant, operation: "fabrication" });
    const id = randomUUID();
    ids.set(d.numero, id);
    autorisations.push({
      id,
      type: "amm",
      numero: d.numero,
      organisation_id: titulaire,
      produit_id: produitId,
      statut: d.statut,
      delivree_le: d.delivree_le,
      expire_le: d.expire_le,
      // Le stock repris est public, comme il l'était (0028).
      publiee_le: d.delivree_le ?? jour,
      cree_par: par,
    });
  }
  const orgsNouvelles = [...nouvelles.values()].map((o) => ({ id: o.id, types: [...o.types], raison_sociale: o.raison_sociale, pays: o.pays ?? "BJ", cree_par: par }));
  for (const p of paquets(orgsNouvelles)) await tx`insert into organisation ${tx(p)}`;
  for (const [id, types] of completees) {
    await tx`update organisation set types = (select array_agg(distinct t order by t) from unnest(types || ${[...types]}::text[]) t) where id = ${id}`;
  }
  for (const p of paquets(produits)) await tx`insert into produit ${tx(p)}`;
  for (const p of paquets(substances)) await tx`insert into produit_substance ${tx(p)}`;
  for (const p of paquets(presentations)) await tx`insert into presentation ${tx(p)}`;
  for (const p of paquets(fabricants)) await tx`insert into produit_fabricant ${tx(p)}`;
  for (const p of paquets(autorisations)) await tx`insert into autorisation ${tx(p)}`;
  return orgsNouvelles.length;
}

/** Établissements (retrouvés par nom et commune, sinon créés) et leurs licences ou agréments. */
async function ecrireEtablissements(tx: Tx, par: string, prises: LigneClassee[], ids: Map<string, string>): Promise<number> {
  const cleEtab = (nom: string, commune: string | null) => `${normaliser(nom)}|${normaliser(commune ?? "")}`;
  const connus = new Map<string, { id: string; nom: string }>();
  for (const e of await tx<{ id: string; nom: string; commune: string | null }[]>`select id, nom, commune from etablissement order by cree_le, id`) {
    const k = cleEtab(e.nom, e.commune);
    if (!connus.has(k)) connus.set(k, { id: e.id, nom: e.nom });
  }
  const nouveaux = new Map<string, Record<string, unknown>>();
  const autorisations: Record<string, unknown>[] = [];
  for (const l of prises) {
    const d = l.donnees as DonneesEtablissement;
    const k = cleEtab(d.nom, d.commune);
    let etab = connus.get(k)?.id;
    if (etab) {
      l.anomalies.push({ gravite: "avertissement", message: `Rattachée à l'établissement déjà inscrit « ${connus.get(k)!.nom} » (fiche inchangée).` });
    } else {
      etab = (nouveaux.get(k)?.id as string | undefined) ?? randomUUID();
      if (!nouveaux.has(k)) {
        nouveaux.set(k, {
          id: etab,
          nom: d.nom,
          categorie: d.categorie,
          adresse: d.adresse,
          commune: d.commune,
          departement: d.departement,
          responsable_nom: d.responsable_nom,
          latitude: d.latitude,
          longitude: d.longitude,
          statut: d.statut_etablissement,
          cree_par: par,
        });
      }
    }
    const id = randomUUID();
    ids.set(d.numero, id);
    autorisations.push({ id, type: d.type, numero: d.numero, etablissement_id: etab, statut: d.statut, delivree_le: d.delivree_le, expire_le: d.expire_le, cree_par: par });
  }
  for (const p of paquets([...nouveaux.values()])) await tx`insert into etablissement ${tx(p)}`;
  for (const p of paquets(autorisations)) await tx`insert into autorisation ${tx(p)}`;
  return 0;
}

// ── Lecture : état, lots, rapports ─────────────────────────────────────

export type EtatNature = { total: number; enSiri: number; aCorriger: number; dernier: Date | null };
export type LotReprise = {
  id: string;
  nature: Nature;
  fichier_nom: string;
  taille: number;
  sha256: string;
  lignes: number;
  reprises: number;
  deja: number;
  ecartees: number;
  avertissements: number;
  concordantes: number;
  organisations_creees: number;
  cree_le: Date;
  par: string;
};
export type ACorriger = { nature: Nature; cle: string | null; libelle: string | null; ligne: number; fichier: string; le: Date; anomalies: Anomalie[] };
export type EtatReprise = { natures: Record<Nature, EtatNature>; lots: LotReprise[]; aCorriger: ACorriger[] };

/**
 * L'état de la reprise, toutes tranches confondues : une ligne compte une fois
 * par numéro (à défaut par son nom, à défaut par sa place dans son lot) ; elle est dans SIRI dès qu'un lot l'a reprise ou retrouvée avec
 * les mêmes valeurs, à corriger sinon.
 */
export async function etatReprise(sql: Sql, compte: Compte, limite = 200): Promise<EtatReprise> {
  exigerDroit(compte);
  const [comptes, lots, aCorriger] = await Promise.all([
    sql<{ nature: Nature; total: number; en_siri: number; dernier: Date | null }[]>`
      with x as (
        select r.nature, coalesce(l.cle, '~' || lower(btrim(l.libelle)), l.lot_id::text || ':' || l.ligne) as k, bool_or(l.concordante) as ok, max(r.cree_le) as le
        from ligne_reprise l join lot_reprise r on r.id = l.lot_id group by 1, 2)
      select nature, count(*)::int as total, count(*) filter (where ok)::int as en_siri, max(le) as dernier from x group by nature`,
    sql<LotReprise[]>`
      select r.id, r.nature, r.fichier_nom, r.taille, r.sha256, r.lignes, r.reprises, r.deja, r.ecartees, r.avertissements,
             r.concordantes, r.organisations_creees, r.cree_le, coalesce(nullif(btrim(concat_ws(' ', c.prenom, c.nom)), ''), c.courriel) as par
      from lot_reprise r join compte c on c.id = r.cree_par order by r.cree_le desc`,
    sql<{ nature: Nature; cle: string | null; libelle: string | null; ligne: number; fichier: string; le: Date; anomalies: Anomalie[] }[]>`
      with x as (
        select r.nature, coalesce(l.cle, '~' || lower(btrim(l.libelle)), l.lot_id::text || ':' || l.ligne) as k, l.cle, l.libelle, l.ligne, l.anomalies, l.concordante,
               r.cree_le, r.fichier_nom
        from ligne_reprise l join lot_reprise r on r.id = l.lot_id),
      tenus as (select distinct nature, k from x where concordante)
      select * from (
        select distinct on (x.nature, x.k) x.nature, x.cle, x.libelle, x.ligne, x.fichier_nom as fichier, x.cree_le as le, x.anomalies
        from x where not exists (select 1 from tenus t where t.nature = x.nature and t.k = x.k)
        order by x.nature, x.k, x.cree_le desc, x.ligne) y
      order by le desc, nature, ligne
      limit ${limite}`,
  ]);
  const vide = (): EtatNature => ({ total: 0, enSiri: 0, aCorriger: 0, dernier: null });
  const natures: Record<Nature, EtatNature> = { amm: vide(), etablissements: vide() };
  for (const c of comptes) natures[c.nature] = { total: c.total, enSiri: c.en_siri, aCorriger: c.total - c.en_siri, dernier: c.dernier };
  return { natures, lots, aCorriger };
}

async function lot(sql: Sql, compte: Compte, id: string) {
  exigerDroit(compte);
  if (!estUuid(id)) throw new Introuvable();
  const [r] = await sql<{ id: string; nature: Nature; fichier_nom: string; fichier_cle: string; cree_le: Date }[]>`
    select id, nature, fichier_nom, fichier_cle, cree_le from lot_reprise where id = ${id}`;
  if (!r) throw new Introuvable();
  return r;
}

/** Le rapport d'un lot (CSV) : chaque ligne du fichier, son sort et ses anomalies. */
export async function rapportDuLot(sql: Sql, compte: Compte, id: string, jour: string): Promise<{ nom: string; contenu: string }> {
  const r = await lot(sql, compte, id);
  const l = await sql<{ ligne: number; cle: string | null; libelle: string | null; sort: Sort; anomalies: Anomalie[] }[]>`
    select ligne, cle, libelle, sort, anomalies from ligne_reprise where lot_id = ${id} order by ligne`;
  return {
    nom: `rapport-reprise-${r.nature}-${jour}.csv`,
    contenu: csv(ENTETE_RAPPORT, lignesRapport(l.map((x) => ({ ...x, nom: x.libelle })))),
  };
}

/** Le fichier source d'un lot : lien signé de courte durée, téléchargement journalisé. */
export async function sourceDuLot(sql: Sql, stockage: Stockage, qui: Qui, id: string): Promise<string> {
  const r = await lot(sql, qui.compte, id);
  const url = await stockage.urlLecture(r.fichier_cle, { nom: r.fichier_nom, type: "text/csv", duree: 60 });
  await journaliser(sql, {
    action: "telechargement",
    compteId: qui.compte.id,
    adresseIp: qui.adresseIp,
    entite: "lot_reprise",
    entiteId: id,
    details: { fichier: r.fichier_nom },
  });
  return url;
}

/** Le modèle de fichier d'une nature (CSV pour Excel) : en-têtes reconnus et une ligne d'exemple fictive. */
export function modeleCsv(nature: Nature): { nom: string; contenu: string } {
  const m = modele(nature);
  return { nom: `modele-reprise-${nature}.csv`, contenu: csv(m.entete, [m.exemple]) };
}
