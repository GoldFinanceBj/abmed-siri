import "server-only";
import { z } from "zod";
import type { Sql } from "@/lib/base";
import type postgres from "postgres";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { estDateIso } from "@/lib/format";
import { journaliser } from "@/lib/journal";
import {
  CATEGORIES_PRODUIT,
  STATUTS_AUTORISATION,
  STATUTS_ETABLISSEMENT,
  TYPES_AUTORISATION,
  TYPES_ORGANISATION,
  estUuid,
} from "@/modules/referentiels/referentiels";

// Saisie et correction des référentiels (droit referentiels.modifier, vérifié
// par l'appelant). Rien ne s'efface : une organisation se désactive, un
// établissement se ferme, une autorisation se retire ; chaque création et
// chaque correction est journalisée avec les valeurs avant et après.

export type Auteur = { compteId: string; adresseIp: string | null };

const texte = (max: number) =>
  z.string().trim().max(max, `${max} caractères au plus.`).transform((x) => x || null);
const requis = (max: number, quoi: string) =>
  z.string().trim().min(1, `Renseigner ${quoi}.`).max(max, `${max} caractères au plus.`);
const date = z
  .string()
  .trim()
  .transform((x) => x || null)
  .refine((x) => x === null || estDateIso(x), "Date attendue au format JJ/MM/AAAA.");
const uuidOuNul = z
  .string()
  .trim()
  .transform((x) => x || null)
  .refine((x) => x === null || estUuid(x), "Choix inconnu : rechargez la page.");
const cle = <T extends Record<string, string>>(o: T, quoi: string) =>
  z.string().refine((x): x is Extract<keyof T, string> => Object.hasOwn(o, x), `Choisir ${quoi}.`);

export const schemaOrganisation = z.object({
  raison_sociale: requis(300, "la raison sociale"),
  sigle: texte(40),
  types: z.array(cle(TYPES_ORGANISATION, "un rôle")).min(1, "Cocher au moins un rôle (titulaire, fabricant…)."),
  pays: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, "Pays : code à deux lettres (BJ, FR, IN…)."),
  identifiant_national: texte(60),
  adresse: texte(300),
  ville: texte(120),
  courriel: z
    .string()
    .trim()
    .toLowerCase()
    .transform((x) => x || null)
    .refine((x) => x === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x), "Adresse de courriel mal écrite."),
  telephone: texte(40),
  actif: z.boolean(),
});

export const schemaEtablissement = z
  .object({
    nom: requis(300, "le nom"),
    categorie: requis(40, "la catégorie"),
    organisation_id: uuidOuNul,
    adresse: texte(300),
    commune: texte(120),
    departement: texte(120),
    latitude: texte(20),
    longitude: texte(20),
    responsable_nom: texte(200),
    responsable_qualite: texte(120),
    statut: cle(STATUTS_ETABLISSEMENT, "le statut"),
  })
  .superRefine((e, ctx) => {
    for (const [k, max] of [["latitude", 90], ["longitude", 180]] as const) {
      const v = e[k];
      if (v !== null && !(Number.isFinite(Number(v.replace(",", "."))) && Math.abs(Number(v.replace(",", "."))) <= max)) {
        ctx.addIssue({ code: "custom", path: [k], message: `${k === "latitude" ? "Latitude" : "Longitude"} : un nombre entre -${max} et ${max}.` });
      }
    }
  })
  .transform((e) => ({
    ...e,
    latitude: e.latitude === null ? null : e.latitude.replace(",", "."),
    longitude: e.longitude === null ? null : e.longitude.replace(",", "."),
  }));

const substance = z.object({
  dci: z.string().trim().max(200, "DCI : 200 caractères au plus."),
  dosage: z.string().trim().max(20),
  unite: z.string().trim().max(20),
});

export const schemaProduit = z
  .object({
    nom: requis(300, "le nom"),
    categorie: cle(CATEGORIES_PRODUIT, "la catégorie"),
    titulaire_id: uuidOuNul,
    forme: texte(40),
    voie: texte(40),
    code_atc: z
      .string()
      .trim()
      .toUpperCase()
      .transform((x) => x || null)
      .refine((x) => x === null || /^[A-Z]([0-9]{2}([A-Z]([A-Z]([0-9]{2})?)?)?)?$/.test(x), "Code ATC mal écrit (ex. : J01CA04)."),
    substances: z.array(substance).max(10),
  })
  .transform((p, ctx) => {
    const substances = p.substances
      .filter((s) => s.dci || s.dosage || s.unite)
      .map((s, i) => {
        if (!s.dci) ctx.addIssue({ code: "custom", path: ["substances"], message: `Substance ${i + 1} : renseigner la DCI.` });
        const n = s.dosage ? Number(s.dosage.replace(",", ".")) : null;
        if (n !== null && !(n > 0)) ctx.addIssue({ code: "custom", path: ["substances"], message: `Substance ${i + 1} : dosage positif attendu.` });
        return { rang: i + 1, dci: s.dci, dosage: n === null ? null : String(n), unite: s.unite || null };
      });
    return { ...p, substances };
  });

export const schemaAutorisation = z
  .object({
    type: cle(TYPES_AUTORISATION, "le type"),
    numero: requis(60, "le numéro"),
    statut: cle(STATUTS_AUTORISATION, "le statut"),
    delivree_le: date,
    expire_le: date,
    conditions: texte(2000),
    organisation_id: uuidOuNul,
    produit_id: uuidOuNul,
    etablissement_id: uuidOuNul,
  })
  .refine((a) => !(a.produit_id && a.etablissement_id), "Une autorisation vise un produit ou un établissement, pas les deux.")
  .refine((a) => !a.delivree_le || !a.expire_le || a.expire_le >= a.delivree_le, "La fin de validité précède la délivrance.");

export type Organisation = z.output<typeof schemaOrganisation>;
export type Etablissement = z.output<typeof schemaEtablissement>;
export type Produit = z.output<typeof schemaProduit>;
export type AutorisationSaisie = z.output<typeof schemaAutorisation>;

/** Première erreur de validation, en une phrase. */
export function valider<S extends z.ZodType>(schema: S, donnees: unknown): z.output<S> {
  const r = schema.safeParse(donnees);
  if (!r.success) throw new ErreurMetier(r.error.issues[0]?.message ?? "Saisie incomplète.");
  return r.data;
}

/** Ce qui a changé, champ par champ (journal). */
function ecarts(avant: Record<string, unknown>, apres: Record<string, unknown>): Record<string, { avant: unknown; apres: unknown }> {
  const r: Record<string, { avant: unknown; apres: unknown }> = {};
  for (const k of Object.keys(apres)) {
    const a = avant[k] ?? null;
    const b = apres[k] ?? null;
    if (JSON.stringify(a) !== JSON.stringify(b)) r[k] = { avant: a, apres: b };
  }
  return r;
}

const DOUBLON = "23505";
function doublon(e: unknown, message: string): never {
  if (e && typeof e === "object" && "code" in e && e.code === DOUBLON) throw new ErreurMetier(message);
  throw e;
}

type Tx = postgres.TransactionSql<{ dateSeule: string }>;

/**
 * Les codes de nomenclature saisis : connus de leur liste, et pas retirés —
 * sauf s'ils ne changent pas (un produit garde sa forme retirée tant qu'on n'y touche pas).
 */
async function controlerCodes(tx: Tx, codes: [liste: string, quoi: string, code: string | null, avant: unknown][]) {
  for (const [liste, quoi, code, avant] of codes) {
    if (!code || code === avant) continue;
    const [x] = await tx<{ actif: boolean }[]>`select actif from nomenclature where liste = ${liste} and code = ${code}`;
    if (!x) throw new ErreurMetier(`${quoi} inconnue : la choisir dans la liste.`);
    if (!x.actif) throw new ErreurMetier(`${quoi} retirée de la liste : en choisir une autre.`);
  }
}

async function existe(tx: Tx, table: "organisation" | "produit" | "etablissement", id: string | null) {
  if (!id) return;
  const [x] = await tx`select 1 from ${tx(table)} where id = ${id}`;
  if (!x) throw new ErreurMetier("L'élément choisi n'existe plus : rechargez la page.");
}

// ── Organisations ──────────────────────────────────────────────────────

export async function enregistrerOrganisation(sql: Sql, qui: Auteur, id: string | null, donnees: unknown): Promise<string> {
  const o = valider(schemaOrganisation, donnees);
  return sql.begin(async (tx) => {
    let cible = id;
    let details: Record<string, unknown>;
    if (!cible) {
      const [r] = await tx<{ id: string }[]>`
        insert into organisation ${tx({ ...o, cree_par: qui.compteId })} returning id`;
      cible = r!.id;
      details = { valeurs: o };
    } else {
      const [avant] = await tx<Record<string, unknown>[]>`select * from organisation where id = ${cible} for update`;
      if (!avant) throw new Introuvable();
      if (!o.actif && avant.actif) {
        const [enCours] = await tx`select 1 from dossier where organisation_id = ${cible} and statut = 'en_cours' limit 1`;
        if (enCours) throw new ErreurMetier("Des dossiers de cette organisation sont en cours : la désactiver après leur clôture.");
      }
      await tx`update organisation set ${tx(o)} where id = ${cible}`;
      details = { changements: ecarts(avant, o) };
    }
    await journaliser(tx, {
      action: id ? "maj" : "creation", compteId: qui.compteId, adresseIp: qui.adresseIp,
      entite: "organisation", entiteId: cible, details: { nom: o.raison_sociale, ...details },
    });
    return cible;
  });
}

// ── Établissements ─────────────────────────────────────────────────────

export async function enregistrerEtablissement(sql: Sql, qui: Auteur, id: string | null, donnees: unknown): Promise<string> {
  const e = valider(schemaEtablissement, donnees);
  return sql.begin(async (tx) => {
    await existe(tx, "organisation", e.organisation_id);
    let cible = id;
    let details: Record<string, unknown>;
    if (!cible) {
      await controlerCodes(tx, [["categorie_etablissement", "Catégorie", e.categorie, null]]);
      const [r] = await tx<{ id: string }[]>`insert into etablissement ${tx({ ...e, cree_par: qui.compteId })} returning id`;
      cible = r!.id;
      details = { valeurs: e };
    } else {
      const [avant] = await tx<Record<string, unknown>[]>`
        select *, latitude::text as latitude, longitude::text as longitude from etablissement where id = ${cible} for update`;
      if (!avant) throw new Introuvable();
      await controlerCodes(tx, [["categorie_etablissement", "Catégorie", e.categorie, avant.categorie]]);
      await tx`update etablissement set ${tx(e)} where id = ${cible}`;
      details = { changements: ecarts(avant, e) };
    }
    await journaliser(tx, {
      action: id ? "maj" : "creation", compteId: qui.compteId, adresseIp: qui.adresseIp,
      entite: "etablissement", entiteId: cible, details: { nom: e.nom, ...details },
    });
    return cible;
  });
}

// ── Produits ───────────────────────────────────────────────────────────

export async function enregistrerProduit(sql: Sql, qui: Auteur, id: string | null, donnees: unknown): Promise<string> {
  const { substances, ...p } = valider(schemaProduit, donnees);
  return sql.begin(async (tx) => {
    await existe(tx, "organisation", p.titulaire_id);
    let cible = id;
    let details: Record<string, unknown>;
    if (!cible) {
      await controlerCodes(tx, [
        ["forme", "Forme", p.forme, null],
        ["voie", "Voie", p.voie, null],
        ...substances.map((s): [string, string, string | null, unknown] => ["unite", "Unité", s.unite, null]),
      ]);
      const [r] = await tx<{ id: string }[]>`insert into produit ${tx({ ...p, cree_par: qui.compteId })} returning id`;
      cible = r!.id;
      details = { valeurs: { ...p, substances } };
    } else {
      const [avant] = await tx<Record<string, unknown>[]>`select * from produit where id = ${cible} for update`;
      if (!avant) throw new Introuvable();
      const subAvant = await tx<{ rang: number; dci: string; dosage: string | null; unite: string | null }[]>`
        select rang, dci, dosage::text as dosage, unite from produit_substance where produit_id = ${cible} order by rang`;
      const unitesAvant = new Set(subAvant.map((s) => s.unite));
      await controlerCodes(tx, [
        ["forme", "Forme", p.forme, avant.forme],
        ["voie", "Voie", p.voie, avant.voie],
        ...substances.map((s): [string, string, string | null, unknown] => ["unite", "Unité", s.unite, unitesAvant.has(s.unite) ? s.unite : null]),
      ]);
      await tx`update produit set ${tx(p)} where id = ${cible}`;
      // La composition est réécrite en entier ; l'ancienne reste au journal.
      await tx`delete from produit_substance where produit_id = ${cible}`;
      details = { changements: ecarts({ ...avant, substances: subAvant }, { ...p, substances }) };
    }
    for (const s of substances) {
      await tx`insert into produit_substance ${tx({ produit_id: cible, ...s })}`;
    }
    await journaliser(tx, {
      action: id ? "maj" : "creation", compteId: qui.compteId, adresseIp: qui.adresseIp,
      entite: "produit", entiteId: cible, details: { nom: p.nom, ...details },
    });
    return cible;
  });
}

// ── Autorisations ──────────────────────────────────────────────────────

/** Inscrit une autorisation (AMM, licence, agrément…) ; rend son identifiant. */
export async function inscrireAutorisation(sql: Sql, qui: Auteur, donnees: unknown): Promise<string> {
  const a = valider(schemaAutorisation, donnees);
  return sql
    .begin(async (tx) => {
      await existe(tx, "organisation", a.organisation_id);
      await existe(tx, "produit", a.produit_id);
      await existe(tx, "etablissement", a.etablissement_id);
      const [r] = await tx<{ id: string }[]>`insert into autorisation ${tx({ ...a, cree_par: qui.compteId })} returning id`;
      // Une AMM saisie au référentiel (stock repris) est déjà publique : elle entre au répertoire.
      if (a.type === "amm") await tx`update autorisation set publiee_le = coalesce(delivree_le, current_date) where id = ${r!.id}`;
      await journaliser(tx, {
        action: "creation", compteId: qui.compteId, adresseIp: qui.adresseIp,
        entite: "autorisation", entiteId: r!.id, details: { valeurs: a },
      });
      return r!.id;
    })
    .catch((e) => doublon(e, `Le numéro ${a.numero} existe déjà pour ce type d'autorisation.`));
}

export const schemaStatut = z.object({
  statut: cle(STATUTS_AUTORISATION, "le nouveau statut"),
  motif: z.string().trim().min(3, "Indiquer le motif du changement.").max(1000, "Motif : 1 000 caractères au plus."),
});

/** Suspend, retire, rétablit… une autorisation ; motif obligatoire, journalisé et inscrit dans son histoire. */
export async function changerStatutAutorisation(sql: Sql, qui: Auteur, id: string, donnees: unknown): Promise<void> {
  const { statut, motif } = valider(schemaStatut, donnees);
  if (!estUuid(id)) throw new Introuvable();
  await sql.begin(async (tx) => {
    const [a] = await tx<{ statut: string; numero: string; expire_le: string | null }[]>`
      select statut, numero, expire_le from autorisation where id = ${id} for update`;
    if (!a) throw new Introuvable();
    if (a.statut === statut) throw new ErreurMetier("L'autorisation a déjà ce statut.");
    // Une fin de suspension n'a plus de sens hors suspension.
    await tx`update autorisation set statut = ${statut}, suspension_fin = case when ${statut} = 'suspendue' then suspension_fin else null end where id = ${id}`;
    // Le changement saisi entre dans l'histoire de l'autorisation, avec son motif.
    await tx`
      insert into vie_autorisation (autorisation_id, nature, le, statut, expire_le, details, motif, cree_par)
      values (${id}, 'saisie', current_date, ${statut}, ${a.expire_le}, ${tx.json({ avant: a.statut, apres: statut })}, ${motif}, ${qui.compteId})`;
    await journaliser(tx, {
      action: "maj", compteId: qui.compteId, adresseIp: qui.adresseIp,
      entite: "autorisation", entiteId: id, details: { numero: a.numero, changements: { statut: { avant: a.statut, apres: statut } }, motif },
    });
  });
}
