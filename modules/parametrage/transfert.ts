import "server-only";
import { createHash } from "node:crypto";
import type postgres from "postgres";
import { z } from "zod";
import { peut, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { estDroit, type Droit } from "@/lib/droits";
import { ErreurMetier } from "@/lib/erreurs";
import { journaliser, type Evenement } from "@/lib/journal";
import { PAYS, type CodePays } from "@/lib/pays";
import { PROFILS, PROFILS_USAGERS, type Profil } from "@/modules/administration/roles";
import { FONCTIONS, controlerDefinition, type Definition } from "@/modules/circuits/definition";
import { champsDuGabarit, controlerGabarit } from "@/modules/documents/gabarit";
import { canonique, ecartsDefinition, etatBrouillon, lireBrouillon } from "@/modules/parametrage/circuits";
import { REGLAGES_DEMARCHES } from "@/modules/demarches/parametrage";
import { REGLAGES_HOMOLOGATION } from "@/modules/homologation/parametrage";
import { REGLAGES_INSPECTION } from "@/modules/inspection/parametrage";
import { REGLAGES_VIGILANCE } from "@/modules/vigilance/parametrage";
import type { Reglages } from "@/modules/parametrage/reglages";
import { LISTES, estListe } from "@/modules/parametrage/listes";
import type { Auteur } from "@/modules/referentiels/saisie";

// Export et import du paramétrage (lot 1 ; base de départ d'un autre pays,
// passage de la recette à la production). Un fichier JSON ouvert,
// « siri-parametrage/1 », porte les listes, les jours fériés, l'organigramme,
// les rôles et leurs droits, la dernière version des modèles et la version en
// vigueur des circuits, avec l'empreinte SHA-256 de son contenu. Jamais de
// compte, d'affectation ni de donnée de dossier.
//
// Chacun exporte et importe les seules sections qu'il peut paramétrer (droit
// de l'écran correspondant). L'import AJOUTE ce qui manque et MET À JOUR ce
// qui diffère ; il ne retire rien (un retrait garde ses contrôles à l'écran),
// sauf les éléments de listes, dont le retrait n'a pas de conséquence, et les
// droits d'un rôle, alignés sur le fichier (garde du dernier administrateur).
// Chaque élément passe les mêmes contrôles qu'à l'écran ; un élément refusé
// est écarté avec sa raison, le reste s'importe. L'aperçu rejoue l'import
// dans une transaction annulée : il montre exactement ce qui sera fait.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;

export const FORMAT = "siri-parametrage/1";
export const TAILLE_MAX = 5 * 1024 * 1024;

export const SECTIONS = {
  listes: { libelle: "Listes des formulaires", droit: "parametrage.referentiels" },
  jours_feries: { libelle: "Jours fériés", droit: "parametrage.referentiels" },
  directions: { libelle: "Organigramme", droit: "administration.roles" },
  roles: { libelle: "Rôles et droits", droit: "administration.roles" },
  modeles: { libelle: "Modèles de documents", droit: "parametrage.modeles" },
  circuits: { libelle: "Circuits", droit: "parametrage.circuits" },
  inspection: { libelle: "Réglages de l'inspection", droit: "parametrage.inspection" },
  homologation: { libelle: "Réglages de l'homologation", droit: "parametrage.homologation" },
  vigilance: { libelle: "Réglages de la vigilance", droit: "parametrage.vigilance" },
  demarches: { libelle: "Démarches des autres fonctions", droit: "parametrage.demarches" },
} as const satisfies Record<string, { libelle: string; droit: Droit }>;

export type Section = keyof typeof SECTIONS;
/** Ordre d'application : les circuits citent rôles et modèles, les directions leur parent, les réglages listes et circuits. */
export const ORDRE: Section[] = ["listes", "jours_feries", "directions", "roles", "modeles", "circuits", "inspection", "homologation", "vigilance", "demarches"];
export const estSection = (x: string): x is Section => Object.hasOwn(SECTIONS, x);

export function sectionsPermises(c: Compte): Section[] {
  return c.espace === "agents" ? ORDRE.filter((s) => peut(c, SECTIONS[s].droit)) : [];
}

// ── Format du fichier ───────────────────────────────────────────────────

const t = (max: number) => z.string().max(max);
const schemaContenu = z.object({
  listes: z.array(z.object({ liste: t(60), code: t(60), libelle: t(300), ordre: z.number().int(), actif: z.boolean() })).max(10000).optional(),
  jours_feries: z.array(z.object({ jour: t(20), libelle: t(300) })).max(10000).optional(),
  directions: z.array(z.object({ code: t(80), libelle: t(300), parent: t(80).nullable(), actif: z.boolean() })).max(2000).optional(),
  roles: z
    .array(
      z.object({
        code: t(80),
        libelle: t(300),
        profil: t(40),
        description: t(2000).nullable(),
        actif: z.boolean(),
        droits: z.array(t(80)).max(200),
      }),
    )
    .max(1000)
    .optional(),
  modeles: z
    .array(
      z.object({
        code: t(80),
        libelle: t(300),
        fonction: t(20),
        visibilite: t(20),
        actif: z.boolean(),
        version: z.number().int().optional(),
        gabarit: z.string().max(200000),
      }),
    )
    .max(1000)
    .optional(),
  circuits: z
    .array(z.object({ code: t(80), fonction: t(20), libelle: t(300), version: z.number().int().optional(), definition: z.unknown() }))
    .max(1000)
    .optional(),
  /** La version en vigueur des réglages de l'inspection (une au plus). */
  inspection: z.array(z.object({ version: z.number().int().optional(), contenu: z.unknown() })).max(1).optional(),
  /** La version en vigueur des réglages de l'homologation (une au plus). */
  homologation: z.array(z.object({ version: z.number().int().optional(), contenu: z.unknown() })).max(1).optional(),
  /** La version en vigueur des réglages de la vigilance (une au plus). */
  vigilance: z.array(z.object({ version: z.number().int().optional(), contenu: z.unknown() })).max(1).optional(),
  /** La version en vigueur des types de démarches des autres fonctions (une au plus). */
  demarches: z.array(z.object({ version: z.number().int().optional(), contenu: z.unknown() })).max(1).optional(),
});
export type Contenu = z.infer<typeof schemaContenu>;

const schemaFichier = z.object({
  format: z.literal(FORMAT),
  pays: t(10),
  instance: t(200).optional(),
  exporte_le: t(40),
  exporte_par: t(200).optional(),
  empreinte: t(100),
  contenu: schemaContenu,
});
export type Fichier = z.infer<typeof schemaFichier>;

const empreinteDe = (contenu: Contenu) => createHash("sha256").update(canonique(contenu)).digest("hex");

/** Lit un fichier exporté ; l'empreinte recalculée dit s'il a été modifié depuis. */
export function lireFichier(texte: string): { fichier: Fichier; empreinte: string; conforme: boolean } {
  if (texte.length > TAILLE_MAX) throw new ErreurMetier("Fichier trop lourd : 5 Mo au plus pour un paramétrage.");
  let brut: unknown;
  try {
    brut = JSON.parse(texte.replace(/^﻿/, ""));
  } catch {
    throw new ErreurMetier("Ce fichier n'est pas un paramétrage exporté de SIRI (JSON illisible) : choisissez le fichier .json téléchargé par « Exporter ».");
  }
  const r = schemaFichier.safeParse(brut);
  if (!r.success) {
    throw new ErreurMetier(`Ce fichier n'est pas un export du paramétrage de SIRI (format ${FORMAT}) : choisissez le fichier téléchargé par « Exporter ».`);
  }
  const empreinte = empreinteDe(r.data.contenu);
  return { fichier: r.data, empreinte, conforme: empreinte === r.data.empreinte.toLowerCase() };
}

// ── Export ──────────────────────────────────────────────────────────────

export type Export = { nom: string; texte: string; empreinte: string; sections: Section[]; elements: Partial<Record<Section, number>> };

/** Les sections que le compte peut paramétrer, lues dans un même instantané ; journalisé. */
export async function exporterParametrage(sql: Sql, c: Compte, qui: Auteur, jour: string, maintenant = new Date()): Promise<Export> {
  const sections = sectionsPermises(c);
  if (!sections.length) throw new ErreurMetier("Vous n'avez la main sur aucune partie du paramétrage.");
  const voulu = new Set(sections);
  // Lecture dans un même instantané ; le journal s'écrit ensuite, hors de
  // l'instantané (sa chaîne doit voir le dernier maillon).
  const contenu = await sql.begin("isolation level repeatable read read only", async (tx) => {
    const contenu: Contenu = {};
    if (voulu.has("listes")) {
      contenu.listes = [...(await tx<NonNullable<Contenu["listes"]>>`
        select liste, code, libelle, ordre, actif from nomenclature order by liste, ordre, code`)];
    }
    if (voulu.has("jours_feries")) {
      contenu.jours_feries = [...(await tx<NonNullable<Contenu["jours_feries"]>>`
        select jour::text as jour, libelle from calendrier_ferie order by jour`)];
    }
    if (voulu.has("directions")) {
      contenu.directions = [...(await tx<NonNullable<Contenu["directions"]>>`
        select d.code, d.libelle, p.code as parent, d.actif from direction d left join direction p on p.id = d.parent_id order by d.code`)];
    }
    if (voulu.has("roles")) {
      contenu.roles = [...(await tx<NonNullable<Contenu["roles"]>>`
        select r.code, r.libelle, r.profil, r.description, r.actif,
               coalesce(array_agg(d.droit order by d.droit) filter (where d.droit is not null), '{}') as droits
        from role r left join role_droit d on d.role_id = r.id group by r.id order by r.code`)];
    }
    if (voulu.has("modeles")) {
      contenu.modeles = [...(await tx<NonNullable<Contenu["modeles"]>>`
        select m.code, m.libelle, m.fonction, m.visibilite, m.actif, v.numero as version, v.gabarit
        from modele_document m
        join lateral (select numero, gabarit from modele_version where modele_id = m.id order by numero desc limit 1) v on true
        order by m.code`)];
    }
    if (voulu.has("circuits")) {
      contenu.circuits = [...(await tx<NonNullable<Contenu["circuits"]>>`
        select c.code, c.fonction, c.libelle, v.numero as version, v.definition
        from circuit c join circuit_version v on v.circuit_id = c.id and v.statut = 'publiee' order by c.code`)];
    }
    if (voulu.has("inspection")) {
      contenu.inspection = [...(await tx<NonNullable<Contenu["inspection"]>>`
        select numero as version, contenu from parametre_inspection where statut = 'publiee'`)];
    }
    if (voulu.has("homologation")) {
      contenu.homologation = [...(await tx<NonNullable<Contenu["homologation"]>>`
        select numero as version, contenu from parametre_homologation where statut = 'publiee'`)];
    }
    if (voulu.has("vigilance")) {
      contenu.vigilance = [...(await tx<NonNullable<Contenu["vigilance"]>>`
        select numero as version, contenu from parametre_vigilance where statut = 'publiee'`)];
    }
    if (voulu.has("demarches")) {
      contenu.demarches = [...(await tx<NonNullable<Contenu["demarches"]>>`
        select numero as version, contenu from parametre_demarches where statut = 'publiee'`)];
    }
    return contenu;
  });
  const empreinte = empreinteDe(contenu);
  const fichier: Fichier = {
    format: FORMAT,
    pays: c.pays,
    instance: PAYS[c.pays].agence,
    exporte_le: maintenant.toISOString(),
    exporte_par: [c.prenom, c.nom].filter(Boolean).join(" "),
    empreinte,
    contenu,
  };
  const texte = `${JSON.stringify(fichier, null, 2)}\n`;
  const nom = `parametrage-siri-${c.pays}-${jour}.json`;
  const elements = Object.fromEntries(sections.map((s) => [s, contenu[s]?.length ?? 0])) as Partial<Record<Section, number>>;
  await journaliser(sql, {
    action: "export",
    compteId: qui.compteId,
    adresseIp: qui.adresseIp,
    entite: "parametrage",
    entiteId: empreinte.slice(0, 16),
    details: { fichier: nom, empreinte, taille: Buffer.byteLength(texte), sections, elements },
  });
  return { nom, texte, empreinte, sections, elements };
}

// ── Import ──────────────────────────────────────────────────────────────

export type EtatLigne = "nouveau" | "modifie" | "identique" | "ignore";
export type LigneImport = { cle: string; libelle: string; etat: EtatLigne; details: string[]; notes: string[] };
export type BilanSection = {
  section: Section;
  libelle: string;
  /** Le compte a le droit de paramétrer cette section. */
  permise: boolean;
  choisie: boolean;
  /** Éléments du fichier. */
  total: number;
  /** Éléments de cette base absents du fichier : gardés tels quels. */
  gardes: number;
  lignes: LigneImport[];
};
export type Bilan = {
  fichier: { pays: string; nomPays: string | null; instance: string | null; exporte_le: string; exporte_par: string | null; empreinte: string; conforme: boolean };
  sections: BilanSection[];
  /** Ce qui empêche l'import (dernier administrateur des rôles). */
  bloquant: string | null;
  applique: boolean;
};

type Ctx = { tx: Tx; qui: Auteur; jour: string; ref: string; evts: Evenement[] };
type Resultat = { lignes: LigneImport[]; gardes: number };

const ligne = (cle: string, libelle: string): LigneImport => ({ cle, libelle, etat: "identique", details: [], notes: [] });
const ecarter = (l: LigneImport, raison: string): LigneImport => ({ ...l, etat: "ignore", details: [raison] });
const guil = (x: unknown) => (x === null || x === undefined || x === "" ? "(vide)" : `« ${String(x)} »`);
const DERNIER =
  "L'import retirerait à SIRI son dernier administrateur des rôles : gardez le droit « Rôles, directions et droits » à un rôle tenu par un compte actif.";

class Simulation extends Error {
  constructor(readonly resultat: { sections: BilanSection[]; bloquant: string | null }) {
    super("simulation");
  }
}

/** Écrit un élément dans un point de reprise : un refus métier l'écarte, le reste continue. */
async function ecrire(ctx: Ctx, l: LigneImport, f: (tx: Tx) => Promise<Evenement[]>): Promise<boolean> {
  try {
    const e = await ctx.tx.savepoint((sp) => f(sp as unknown as Tx));
    ctx.evts.push(...e);
    return true;
  } catch (x) {
    if (!(x instanceof ErreurMetier)) throw x;
    Object.assign(l, ecarter(l, x.message));
    return false;
  }
}

const trace = (ctx: Ctx, entite: string, entiteId: string, details: Record<string, unknown>): Evenement => ({
  action: "parametrage",
  compteId: ctx.qui.compteId,
  adresseIp: ctx.qui.adresseIp,
  entite,
  entiteId,
  details: { ...details, import: ctx.ref },
});

/**
 * Analyse (appliquer = false : transaction annulée, rien n'est écrit ni
 * journalisé) ou importe les sections choisies parmi celles que le compte
 * peut paramétrer. `choix` nul : toutes celles du fichier, sauf les jours
 * fériés d'un autre pays.
 */
export async function importerParametrage(
  sql: Sql,
  c: Compte,
  qui: Auteur,
  jour: string,
  texte: string,
  choix: string[] | null,
  appliquer: boolean,
): Promise<Bilan> {
  const { fichier, empreinte, conforme } = lireFichier(texte);
  const permises = new Set(sectionsPermises(c));
  if (!permises.size) throw new ErreurMetier("Vous n'avez la main sur aucune partie du paramétrage.");
  const presentes = ORDRE.filter((s) => fichier.contenu[s] !== undefined);
  const defaut = presentes.filter((s) => s !== "jours_feries" || fichier.pays === c.pays);
  const choisies = new Set((choix ?? defaut).filter((s): s is Section => estSection(s) && permises.has(s) && presentes.includes(s)));
  if (appliquer && !choisies.size) throw new ErreurMetier("Cochez au moins une section à importer.");

  const executer = async (tx: Tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('parametrage:import'))`;
    const ctx: Ctx = { tx, qui, jour, ref: empreinte.slice(0, 16), evts: [] };
    const sections: BilanSection[] = [];
    let retraitAdmin = false;
    for (const s of presentes) {
      const elements = fichier.contenu[s]!;
      const b: BilanSection = { section: s, libelle: SECTIONS[s].libelle, permise: permises.has(s), choisie: choisies.has(s), total: elements.length, gardes: 0, lignes: [] };
      if (b.choisie) {
        const r =
          s === "listes" ? await importerListes(ctx, fichier.contenu.listes!)
          : s === "jours_feries" ? await importerFeries(ctx, fichier.contenu.jours_feries!)
          : s === "directions" ? await importerDirections(ctx, fichier.contenu.directions!)
          : s === "roles" ? await importerRoles(ctx, fichier.contenu.roles!)
          : s === "modeles" ? await importerModeles(ctx, fichier.contenu.modeles!)
          : s === "circuits" ? await importerCircuits(ctx, fichier.contenu.circuits!)
          : s === "inspection" ? await importerReglages(ctx, fichier.contenu.inspection!, REGLAGES_INSPECTION, "Grilles, conclusion, gravité, délais et barèmes")
          : s === "homologation" ? await importerReglages(ctx, fichier.contenu.homologation!, REGLAGES_HOMOLOGATION, "Types de demande, voies, avis, délais et règles")
          : s === "vigilance" ? await importerReglages(ctx, fichier.contenu.vigilance!, REGLAGES_VIGILANCE, "Délais, doublons et imputabilité")
          : await importerReglages(ctx, fichier.contenu.demarches!, REGLAGES_DEMARCHES, "Types de démarches, circuits, formulaires et pièces");
        b.lignes = r.lignes;
        b.gardes = r.gardes;
        if (s === "roles") retraitAdmin = r.lignes.some((l) => l.details.some((d) => d.includes("administration.roles") && d.startsWith("droit retiré")));
      }
      sections.push(b);
    }
    let bloquant: string | null = null;
    if (retraitAdmin && !(await resteUnAdministrateur(tx, jour))) bloquant = DERNIER;
    if (!appliquer) throw new Simulation({ sections, bloquant });
    if (bloquant) throw new ErreurMetier(bloquant);
    const changes = sections.flatMap((x) => x.lignes).filter((l) => l.etat === "nouveau" || l.etat === "modifie").length;
    if (!changes) throw new ErreurMetier("Rien à importer : les sections cochées sont déjà identiques à ce paramétrage.");
    await journaliser(tx, [
      ...ctx.evts,
      {
        action: "parametrage",
        compteId: qui.compteId,
        adresseIp: qui.adresseIp,
        entite: "import",
        entiteId: ctx.ref,
        details: {
          operation: "import",
          fichier: { pays: fichier.pays, instance: fichier.instance ?? null, exporte_le: fichier.exporte_le, exporte_par: fichier.exporte_par ?? null, empreinte, conforme },
          sections: sections
            .filter((x) => x.choisie)
            .map((x) => ({
              section: x.section,
              nouveaux: x.lignes.filter((l) => l.etat === "nouveau").length,
              modifies: x.lignes.filter((l) => l.etat === "modifie").length,
              identiques: x.lignes.filter((l) => l.etat === "identique").length,
              ecartes: x.lignes.filter((l) => l.etat === "ignore").map((l) => l.cle),
            })),
        },
      },
    ]);
    return { sections, bloquant };
  };

  let resultat: { sections: BilanSection[]; bloquant: string | null };
  try {
    resultat = await sql.begin((tx) => executer(tx));
  } catch (e) {
    if (!(e instanceof Simulation)) throw e;
    resultat = e.resultat;
  }
  const p = (PAYS as Record<string, (typeof PAYS)[CodePays] | undefined>)[fichier.pays];
  return {
    fichier: {
      pays: fichier.pays,
      nomPays: p?.nom ?? null,
      instance: fichier.instance ?? null,
      exporte_le: fichier.exporte_le,
      exporte_par: fichier.exporte_par ?? null,
      empreinte,
      conforme,
    },
    sections: resultat.sections,
    bloquant: resultat.bloquant,
    applique: appliquer,
  };
}

async function resteUnAdministrateur(tx: Tx, jour: string): Promise<boolean> {
  const [x] = await tx`
    select 1 from affectation a
    join compte c on c.id = a.compte_id and c.actif and c.espace = 'agents'
    join role r on r.id = a.role_id and r.actif
    join role_droit d on d.role_id = r.id and d.droit = 'administration.roles'
    where a.debut <= ${jour} and (a.fin is null or a.fin >= ${jour})
    limit 1`;
  return !!x;
}

// ── Listes ──────────────────────────────────────────────────────────────

async function importerListes(ctx: Ctx, elements: NonNullable<Contenu["listes"]>): Promise<Resultat> {
  const { tx } = ctx;
  await tx`lock table nomenclature in share row exclusive mode`;
  const base = await tx<{ liste: string; code: string; libelle: string; ordre: number; actif: boolean }[]>`
    select liste, code, libelle, ordre, actif from nomenclature`;
  const etat = new Map(base.map((x) => [`${x.liste}:${x.code}`, { ...x }]));
  const vus = new Set<string>();
  const lignes: LigneImport[] = [];
  for (const e of elements) {
    const cle = `${e.liste}:${e.code}`;
    const libelle = e.libelle.trim();
    let l = ligne(cle, `${estListe(e.liste) ? LISTES[e.liste].libelle : e.liste} · ${libelle || e.code}`);
    if (vus.has(cle)) {
      lignes.push(ecarter(l, "Élément en double dans le fichier."));
      continue;
    }
    vus.add(cle);
    if (!estListe(e.liste)) l = ecarter(l, "Liste inconnue de cette version de SIRI.");
    else if (!/^[A-Za-z0-9_.-]{1,40}$/.test(e.code)) l = ecarter(l, "Code invalide : lettres sans accent, chiffres, « _ », « . » ou « - », 40 au plus.");
    else if (!libelle || libelle.length > 120) l = ecarter(l, "Libellé vide ou de plus de 120 caractères.");
    else if (!Number.isInteger(e.ordre) || e.ordre < 0 || e.ordre > 9999) l = ecarter(l, "Rang : un nombre entier entre 0 et 9999.");
    if (l.etat === "ignore") {
      lignes.push(l);
      continue;
    }
    const homonyme = [...etat.values()].find((x) => x.liste === e.liste && x.code !== e.code && x.libelle.toLowerCase() === libelle.toLowerCase());
    if (homonyme) {
      lignes.push(ecarter(l, `La liste contient déjà « ${homonyme.libelle} » sous le code ${homonyme.code}.`));
      continue;
    }
    const avant = etat.get(cle);
    const valeurs = { code: e.code, libelle, ordre: e.ordre, actif: e.actif };
    if (!avant) {
      l.etat = "nouveau";
      l.details = [e.actif ? "ajouté" : "ajouté, retiré des formulaires"];
      if (await ecrire(ctx, l, async (sp) => {
        await sp`insert into nomenclature (liste, code, libelle, ordre, actif) values (${e.liste}, ${e.code}, ${libelle}, ${e.ordre}, ${e.actif})`;
        return [trace(ctx, "nomenclature", cle, { operation: "ajout", liste: e.liste, valeurs })];
      })) etat.set(cle, { liste: e.liste, ...valeurs });
      lignes.push(l);
      continue;
    }
    const changements: Record<string, { avant: unknown; apres: unknown }> = {};
    for (const k of ["libelle", "ordre", "actif"] as const) if (avant[k] !== valeurs[k]) changements[k] = { avant: avant[k], apres: valeurs[k] };
    if (Object.keys(changements).length) {
      l.etat = "modifie";
      if (changements.libelle) l.details.push(`libellé : ${guil(avant.libelle)} → ${guil(libelle)}`);
      if (changements.ordre) l.details.push(`rang : ${avant.ordre} → ${e.ordre}`);
      if (changements.actif) l.details.push(e.actif ? "remis dans les formulaires" : "retiré des formulaires");
      if (await ecrire(ctx, l, async (sp) => {
        await sp`update nomenclature set libelle = ${libelle}, ordre = ${e.ordre}, actif = ${e.actif} where liste = ${e.liste} and code = ${e.code}`;
        return [trace(ctx, "nomenclature", cle, { operation: "modification", liste: e.liste, code: e.code, changements })];
      })) Object.assign(avant, valeurs);
    }
    lignes.push(l);
  }
  return { lignes, gardes: base.filter((x) => !vus.has(`${x.liste}:${x.code}`)).length };
}

// ── Jours fériés ────────────────────────────────────────────────────────

const estJour = (x: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(x)) return false;
  const d = new Date(`${x}T00:00:00Z`);
  const a = Number(x.slice(0, 4));
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === x && a >= 2000 && a <= 2100;
};
const jjmmaaaa = (x: string) => `${x.slice(8, 10)}/${x.slice(5, 7)}/${x.slice(0, 4)}`;

async function importerFeries(ctx: Ctx, elements: NonNullable<Contenu["jours_feries"]>): Promise<Resultat> {
  const { tx } = ctx;
  await tx`lock table calendrier_ferie in share row exclusive mode`;
  const base = await tx<{ jour: string; libelle: string }[]>`select jour::text as jour, libelle from calendrier_ferie`;
  const etat = new Map(base.map((x) => [x.jour, x.libelle]));
  const vus = new Set<string>();
  const lignes: LigneImport[] = [];
  for (const e of elements) {
    const libelle = e.libelle.trim();
    const l = ligne(e.jour, estJour(e.jour) ? `${jjmmaaaa(e.jour)} · ${libelle}` : e.jour);
    if (vus.has(e.jour)) {
      lignes.push(ecarter(l, "Jour en double dans le fichier."));
      continue;
    }
    vus.add(e.jour);
    if (!estJour(e.jour)) {
      lignes.push(ecarter(l, "Date invalide (attendue entre 2000 et 2100)."));
      continue;
    }
    if (!libelle || libelle.length > 120) {
      lignes.push(ecarter(l, "Nom vide ou de plus de 120 caractères."));
      continue;
    }
    const avant = etat.get(e.jour);
    if (avant === undefined) {
      l.etat = "nouveau";
      l.details = ["ajouté au calendrier"];
      if (await ecrire(ctx, l, async (sp) => {
        await sp`insert into calendrier_ferie (jour, libelle) values (${e.jour}, ${libelle})`;
        return [trace(ctx, "calendrier_ferie", e.jour, { operation: "ajout", jour: e.jour, libelle })];
      })) etat.set(e.jour, libelle);
    } else if (avant !== libelle) {
      l.etat = "modifie";
      l.details = [`nom : ${guil(avant)} → ${guil(libelle)}`];
      if (await ecrire(ctx, l, async (sp) => {
        await sp`update calendrier_ferie set libelle = ${libelle} where jour = ${e.jour}`;
        return [trace(ctx, "calendrier_ferie", e.jour, { operation: "modification", jour: e.jour, changements: { libelle: { avant, apres: libelle } } })];
      })) etat.set(e.jour, libelle);
    }
    lignes.push(l);
  }
  return { lignes, gardes: base.filter((x) => !vus.has(x.jour)).length };
}

// ── Organigramme ────────────────────────────────────────────────────────

type DirectionBase = { id: string; code: string; libelle: string; parent_id: string | null; actif: boolean };

async function importerDirections(ctx: Ctx, elements: NonNullable<Contenu["directions"]>): Promise<Resultat> {
  const { tx } = ctx;
  await tx`lock table direction in share row exclusive mode`;
  const base = await tx<DirectionBase[]>`select id, code, libelle, parent_id, actif from direction`;
  const parCode = new Map(base.map((d) => [d.code, { ...d }]));
  const parId = new Map([...parCode.values()].map((d) => [d.id, d]));
  const lignes: LigneImport[] = [];
  const vus = new Set<string>();
  const valides: (typeof elements)[number][] = [];
  for (const e of elements) {
    const l = ligne(e.code, e.libelle.trim() || e.code);
    if (vus.has(e.code)) lignes.push(ecarter(l, "Direction en double dans le fichier."));
    else if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(e.code)) lignes.push(ecarter(l, "Code invalide : minuscules, chiffres et tirets, 2 à 41 caractères."));
    else if (e.libelle.trim().length < 2 || e.libelle.trim().length > 200) lignes.push(ecarter(l, "Nom : 2 à 200 caractères."));
    else if (e.parent === e.code) lignes.push(ecarter(l, "Une direction ne se rattache pas à elle-même."));
    else valides.push(e);
    vus.add(e.code);
  }
  // Les parents d'abord : un élément est prêt quand son parent est en base ou déjà traité.
  const enAttente = new Map(valides.map((e) => [e.code, e]));
  const traites = new Set<string>();
  const ordre: (typeof elements)[number][] = [];
  let avance = true;
  while (enAttente.size && avance) {
    avance = false;
    for (const [code, e] of enAttente) {
      const parentPret = !e.parent || traites.has(e.parent) || (!enAttente.has(e.parent) && parCode.has(e.parent));
      if (parentPret) {
        ordre.push(e);
        traites.add(code);
        enAttente.delete(code);
        avance = true;
      }
    }
  }
  for (const e of enAttente.values()) {
    const l = ligne(e.code, e.libelle.trim());
    lignes.push(
      ecarter(l, e.parent && !vus.has(e.parent) && !parCode.has(e.parent)
        ? `Direction de rattachement « ${e.parent} » absente de cette base et du fichier.`
        : "Rattachement circulaire dans le fichier."),
    );
  }

  const descendants = (id: string) => {
    const r = new Set<string>();
    const pile = [id];
    while (pile.length) {
      const x = pile.pop()!;
      for (const d of parCode.values()) if (d.parent_id === x && !r.has(d.id)) {
        r.add(d.id);
        pile.push(d.id);
      }
    }
    return r;
  };
  const homonyme = (nom: string, parentId: string | null, sauf: string | null) =>
    [...parCode.values()].find((d) => d.id !== sauf && d.parent_id === parentId && d.libelle.toLowerCase() === nom.toLowerCase());

  for (const e of ordre) {
    const libelle = e.libelle.trim();
    const l = ligne(e.code, libelle);
    const parent = e.parent ? parCode.get(e.parent) : null;
    if (e.parent && !parent) {
      // Parent écarté plus haut (contrôle refusé) : on ne rattache pas au hasard.
      lignes.push(ecarter(l, `Direction de rattachement « ${e.parent} » écartée : corrigez-la d'abord.`));
      continue;
    }
    const avant = parCode.get(e.code);
    if (!avant) {
      if (e.actif && parent && !parent.actif) {
        lignes.push(ecarter(l, `« ${parent.libelle} » est retirée : une direction en activité ne s'y rattache pas.`));
        continue;
      }
      const h = homonyme(libelle, parent?.id ?? null, null);
      if (h) {
        lignes.push(ecarter(l, `Ce nom existe déjà à cet endroit de l'organigramme (code ${h.code}).`));
        continue;
      }
      l.etat = "nouveau";
      l.details = [parent ? `créée sous ${guil(parent.libelle)}` : "créée en tête de l'organigramme", ...(e.actif ? [] : ["retirée, comme dans le fichier"])];
      await ecrire(ctx, l, async (sp) => {
        const [d] = await sp<{ id: string }[]>`
          insert into direction (code, libelle, parent_id, actif) values (${e.code}, ${libelle}, ${parent?.id ?? null}, ${e.actif}) returning id`;
        const n: DirectionBase = { id: d!.id, code: e.code, libelle, parent_id: parent?.id ?? null, actif: e.actif };
        parCode.set(e.code, n);
        parId.set(n.id, n);
        return [trace(ctx, "direction", d!.id, { operation: "creation", code: e.code, libelle, parent: e.parent, actif: e.actif })];
      });
      lignes.push(l);
      continue;
    }
    const ancienParent = avant.parent_id ? (parId.get(avant.parent_id)?.code ?? null) : null;
    const changements: Record<string, { avant: string | null; apres: string | null }> = {};
    let parentId = avant.parent_id;
    if ((e.parent ?? null) !== ancienParent) {
      if (parent && descendants(avant.id).has(parent.id)) {
        lignes.push(ecarter(l, `« ${parent.libelle} » dépend de « ${avant.libelle} » ici : rattachement refusé (boucle).`));
        continue;
      }
      if (parent && !parent.actif && avant.actif) {
        lignes.push(ecarter(l, `« ${parent.libelle} » est retirée : rattachez à une direction en activité.`));
        continue;
      }
      parentId = parent?.id ?? null;
      changements.parent = { avant: ancienParent, apres: e.parent ?? null };
    }
    if (avant.libelle !== libelle) changements.libelle = { avant: avant.libelle, apres: libelle };
    if (Object.keys(changements).length) {
      const h = homonyme(libelle, parentId, avant.id);
      if (h) {
        lignes.push(ecarter(l, `Ce nom existe déjà à cet endroit de l'organigramme (code ${h.code}).`));
        continue;
      }
    }
    const reprise = e.actif && !avant.actif;
    if (reprise && parentId && !parId.get(parentId)?.actif) {
      l.notes.push("Retirée ici, en activité dans le fichier : sa direction de rattachement est retirée, la reprise est à faire à l'écran.");
    }
    const reprendre = reprise && !(parentId && !parId.get(parentId)?.actif);
    if (!e.actif && avant.actif) l.notes.push("Retirée dans le fichier : non retirée ici (le retrait se fait depuis l'organigramme).");
    if (Object.keys(changements).length || reprendre) {
      l.etat = "modifie";
      if (changements.libelle) l.details.push(`nom : ${guil(avant.libelle)} → ${guil(libelle)}`);
      if (changements.parent) {
        l.details.push(`rattachement : ${changements.parent.avant ? guil(parCode.get(changements.parent.avant)?.libelle) : "en tête"} → ${parent ? guil(parent.libelle) : "en tête"}`);
      }
      if (reprendre) l.details.push("remise en activité");
      await ecrire(ctx, l, async (sp) => {
        await sp`update direction set libelle = ${libelle}, parent_id = ${parentId}, actif = ${avant.actif || reprendre} where id = ${avant.id}`;
        const evts: Evenement[] = [];
        if (Object.keys(changements).length) evts.push(trace(ctx, "direction", avant.id, { operation: "reglages", code: e.code, changements }));
        if (reprendre) evts.push(trace(ctx, "direction", avant.id, { operation: "reprise", code: e.code }));
        Object.assign(avant, { libelle, parent_id: parentId, actif: avant.actif || reprendre });
        return evts;
      });
    }
    lignes.push(l);
  }
  return { lignes, gardes: base.filter((d) => !vus.has(d.code)).length };
}

// ── Rôles et droits ─────────────────────────────────────────────────────

type RoleBase = { id: string; code: string; libelle: string; profil: string; espace: string; description: string | null; actif: boolean; droits: string[] };

async function importerRoles(ctx: Ctx, elements: NonNullable<Contenu["roles"]>): Promise<Resultat> {
  const { tx } = ctx;
  await tx`lock table role in share row exclusive mode`;
  const base = await tx<RoleBase[]>`
    select r.id, r.code, r.libelle, r.profil, r.espace, r.description, r.actif,
           coalesce(array_agg(d.droit order by d.droit) filter (where d.droit is not null), '{}') as droits
    from role r left join role_droit d on d.role_id = r.id group by r.id`;
  const parCode = new Map(base.map((r) => [r.code, { ...r, droits: [...r.droits] }]));
  const vus = new Set<string>();
  const lignes: LigneImport[] = [];
  for (const e of elements) {
    const libelle = e.libelle.trim();
    const description = (e.description ?? "").trim() || null;
    const l = ligne(e.code, libelle || e.code);
    if (vus.has(e.code)) {
      lignes.push(ecarter(l, "Rôle en double dans le fichier."));
      continue;
    }
    vus.add(e.code);
    if (!/^[a-z0-9][a-z0-9_-]{1,40}$/.test(e.code)) {
      lignes.push(ecarter(l, "Code invalide : minuscules, chiffres, - et _, 2 à 41 caractères."));
      continue;
    }
    if (libelle.length < 2 || libelle.length > 200) {
      lignes.push(ecarter(l, "Nom du rôle : 2 à 200 caractères."));
      continue;
    }
    if (!Object.hasOwn(PROFILS, e.profil)) {
      lignes.push(ecarter(l, `Profil inconnu : ${guil(e.profil)}.`));
      continue;
    }
    if (description && description.length > 1000) {
      lignes.push(ecarter(l, "Description : 1 000 caractères au plus."));
      continue;
    }
    const espace = PROFILS_USAGERS.includes(e.profil as Profil) ? "usagers" : "agents";
    const inconnus = e.droits.filter((d) => !estDroit(d));
    if (inconnus.length) l.notes.push(`Droit inconnu de cette version de SIRI, laissé de côté : ${inconnus.join(", ")}.`);
    let droits = [...new Set(e.droits.filter(estDroit))].sort();
    if (espace === "usagers" && droits.length) {
      l.notes.push("Rôle d'usager du portail : ses droits d'agent sont laissés de côté.");
      droits = [];
    }
    const avant = parCode.get(e.code);
    const homonyme = [...parCode.values()].find((r) => r.code !== e.code && r.libelle.toLowerCase() === libelle.toLowerCase());
    if (homonyme) {
      lignes.push(ecarter(l, `Un autre rôle porte déjà ce nom ici (code ${homonyme.code}).`));
      continue;
    }
    if (!avant) {
      l.etat = "nouveau";
      l.details = [
        `${PROFILS[e.profil as Profil]}, ${droits.length ? `${droits.length} droit${droits.length > 1 ? "s" : ""}` : "sans droit"}`,
        ...(e.actif ? [] : ["retiré, comme dans le fichier"]),
      ];
      await ecrire(ctx, l, async (sp) => {
        const [r] = await sp<{ id: string }[]>`
          insert into role (code, libelle, profil, espace, description, actif)
          values (${e.code}, ${libelle}, ${e.profil}, ${espace}, ${description}, ${e.actif}) returning id`;
        for (const d of droits) await sp`insert into role_droit (role_id, droit) values (${r!.id}, ${d})`;
        parCode.set(e.code, { id: r!.id, code: e.code, libelle, profil: e.profil, espace, description, actif: e.actif, droits });
        return [
          trace(ctx, "role", r!.id, { operation: "creation", code: e.code, libelle, profil: e.profil, espace, actif: e.actif }),
          ...(droits.length ? [trace(ctx, "role", r!.id, { operation: "droits", code: e.code, ajoutes: droits, retires: [] })] : []),
        ];
      });
      lignes.push(l);
      continue;
    }
    const changements: Record<string, { avant: string | null; apres: string | null }> = {};
    if (avant.libelle !== libelle) changements.libelle = { avant: avant.libelle, apres: libelle };
    if (avant.description !== description) changements.description = { avant: avant.description, apres: description };
    if (avant.profil !== e.profil) {
      if (espace !== avant.espace) {
        l.notes.push(`Profil ${guil(PROFILS[e.profil as Profil])} dans le fichier : il change d'espace (agents / usagers), profil gardé ici.`);
      } else changements.profil = { avant: avant.profil, apres: e.profil };
    }
    const voulus: string[] = avant.espace === "agents" ? droits : [];
    const ajoutes = voulus.filter((d) => !avant.droits.includes(d));
    const retires = avant.droits.filter((d) => !voulus.includes(d)).sort();
    const reprendre = e.actif && !avant.actif;
    if (!e.actif && avant.actif) l.notes.push("Retiré dans le fichier : non retiré ici (le retrait se fait depuis Rôles et droits).");
    if (Object.keys(changements).length || ajoutes.length || retires.length || reprendre) {
      l.etat = "modifie";
      if (changements.libelle) l.details.push(`nom : ${guil(avant.libelle)} → ${guil(libelle)}`);
      if (changements.profil) l.details.push(`profil : ${PROFILS[avant.profil as Profil] ?? avant.profil} → ${PROFILS[e.profil as Profil]}`);
      if (changements.description) l.details.push("description modifiée");
      for (const d of ajoutes) l.details.push(`droit ajouté : ${d}`);
      for (const d of retires) l.details.push(`droit retiré : ${d}`);
      if (reprendre) l.details.push("remis en service");
      await ecrire(ctx, l, async (sp) => {
        const p = changements.profil ? e.profil : avant.profil;
        await sp`update role set libelle = ${libelle}, description = ${description}, profil = ${p}, actif = ${avant.actif || reprendre} where id = ${avant.id}`;
        if (retires.length) await sp`delete from role_droit where role_id = ${avant.id} and droit in ${sp(retires)}`;
        for (const d of ajoutes) await sp`insert into role_droit (role_id, droit) values (${avant.id}, ${d})`;
        const evts: Evenement[] = [];
        if (Object.keys(changements).length) evts.push(trace(ctx, "role", avant.id, { operation: "reglages", code: e.code, changements }));
        if (ajoutes.length || retires.length) evts.push(trace(ctx, "role", avant.id, { operation: "droits", code: e.code, ajoutes, retires }));
        if (reprendre) evts.push(trace(ctx, "role", avant.id, { operation: "reprise", code: e.code }));
        Object.assign(avant, { libelle, description, profil: p, actif: avant.actif || reprendre, droits: voulus });
        return evts;
      });
    }
    lignes.push(l);
  }
  return { lignes, gardes: base.filter((r) => !vus.has(r.code)).length };
}

// ── Modèles de documents ────────────────────────────────────────────────

type ModeleBase = { id: string; code: string; libelle: string; fonction: string; visibilite: string; actif: boolean; numero: number | null; gabarit: string | null };

async function importerModeles(ctx: Ctx, elements: NonNullable<Contenu["modeles"]>): Promise<Resultat> {
  const { tx } = ctx;
  await tx`lock table modele_document in share row exclusive mode`;
  const base = await tx<ModeleBase[]>`
    select m.id, m.code, m.libelle, m.fonction, m.visibilite, m.actif, v.numero, v.gabarit
    from modele_document m
    left join lateral (select numero, gabarit from modele_version where modele_id = m.id order by numero desc limit 1) v on true`;
  const parCode = new Map(base.map((m) => [m.code, { ...m }]));
  const vus = new Set<string>();
  const lignes: LigneImport[] = [];
  for (const e of elements) {
    const libelle = e.libelle.trim();
    const gabarit = e.gabarit.replace(/\r\n/g, "\n");
    const l = ligne(e.code, libelle || e.code);
    if (vus.has(e.code)) {
      lignes.push(ecarter(l, "Modèle en double dans le fichier."));
      continue;
    }
    vus.add(e.code);
    if (!/^[a-z0-9][a-z0-9_]{1,40}$/.test(e.code)) {
      lignes.push(ecarter(l, "Code invalide : minuscules, chiffres et _, 2 à 41 caractères."));
      continue;
    }
    if (libelle.length < 2 || libelle.length > 200) {
      lignes.push(ecarter(l, "Nom du modèle : 2 à 200 caractères."));
      continue;
    }
    if (!(FONCTIONS as readonly string[]).includes(e.fonction)) {
      lignes.push(ecarter(l, `Fonction inconnue : ${guil(e.fonction)}.`));
      continue;
    }
    if (e.visibilite !== "dossier" && e.visibilite !== "interne") {
      lignes.push(ecarter(l, `Destinataire inconnu : ${guil(e.visibilite)}.`));
      continue;
    }
    const erreurs = gabarit.trim() ? controlerGabarit(gabarit) : ["Le texte du modèle est vide."];
    if (erreurs.length) {
      lignes.push(ecarter(l, `Texte refusé : ${erreurs.slice(0, 3).join(" ")}`));
      continue;
    }
    const homonyme = [...parCode.values()].find((m) => m.code !== e.code && m.libelle.toLowerCase() === libelle.toLowerCase());
    if (homonyme) {
      lignes.push(ecarter(l, `Un autre modèle porte déjà ce nom ici (code ${homonyme.code}).`));
      continue;
    }
    const avant = parCode.get(e.code);
    if (!avant) {
      l.etat = "nouveau";
      l.details = ["créé, version 1", ...(e.actif ? [] : ["retiré, comme dans le fichier"])];
      await ecrire(ctx, l, async (sp) => {
        const [m] = await sp<{ id: string }[]>`
          insert into modele_document (code, libelle, fonction, visibilite, actif, cree_par)
          values (${e.code}, ${libelle}, ${e.fonction}, ${e.visibilite}, ${e.actif}, ${ctx.qui.compteId}) returning id`;
        await sp`insert into modele_version (modele_id, numero, gabarit, cree_par) values (${m!.id}, 1, ${gabarit}, ${ctx.qui.compteId})`;
        parCode.set(e.code, { id: m!.id, code: e.code, libelle, fonction: e.fonction, visibilite: e.visibilite, actif: e.actif, numero: 1, gabarit });
        return [trace(ctx, "modele_document", m!.id, { operation: "creation", code: e.code, libelle, fonction: e.fonction, visibilite: e.visibilite, version: 1, actif: e.actif })];
      });
      lignes.push(l);
      continue;
    }
    const changements: Record<string, { avant: string; apres: string }> = {};
    for (const k of ["libelle", "fonction", "visibilite"] as const) {
      const v = k === "libelle" ? libelle : e[k];
      if (avant[k] !== v) changements[k] = { avant: avant[k], apres: v };
    }
    const nouvelleVersion = avant.gabarit !== gabarit;
    const reprendre = e.actif && !avant.actif;
    if (!e.actif && avant.actif) l.notes.push("Retiré dans le fichier : non retiré ici (le retrait se fait depuis Modèles de documents).");
    if (Object.keys(changements).length || nouvelleVersion || reprendre) {
      l.etat = "modifie";
      if (changements.libelle) l.details.push(`nom : ${guil(avant.libelle)} → ${guil(libelle)}`);
      if (changements.fonction) l.details.push(`fonction : ${avant.fonction} → ${e.fonction}`);
      if (changements.visibilite) l.details.push(`remis ${e.visibilite === "dossier" ? "au demandeur" : "en interne seulement"}`);
      const numero = (avant.numero ?? 0) + 1;
      if (nouvelleVersion) l.details.push(`texte différent : version ${numero}`);
      if (reprendre) l.details.push("remis en service");
      await ecrire(ctx, l, async (sp) => {
        await sp`update modele_document set libelle = ${libelle}, fonction = ${e.fonction}, visibilite = ${e.visibilite}, actif = ${avant.actif || reprendre}
                 where id = ${avant.id}`;
        const evts: Evenement[] = [];
        if (Object.keys(changements).length) evts.push(trace(ctx, "modele_document", avant.id, { operation: "reglages", code: e.code, changements }));
        if (nouvelleVersion) {
          await sp`insert into modele_version (modele_id, numero, gabarit, cree_par) values (${avant.id}, ${numero}, ${gabarit}, ${ctx.qui.compteId})`;
          const a = new Set(avant.gabarit ? champsDuGabarit(avant.gabarit) : []);
          const b = new Set(champsDuGabarit(gabarit));
          evts.push(trace(ctx, "modele_document", avant.id, {
            operation: "version",
            code: e.code,
            version: numero,
            champs_ajoutes: [...b].filter((x) => !a.has(x)),
            champs_retires: [...a].filter((x) => !b.has(x)),
          }));
        }
        if (reprendre) evts.push(trace(ctx, "modele_document", avant.id, { operation: "reprise", code: e.code }));
        Object.assign(avant, { libelle, fonction: e.fonction, visibilite: e.visibilite, actif: avant.actif || reprendre, ...(nouvelleVersion ? { numero, gabarit } : {}) });
        return evts;
      });
    }
    lignes.push(l);
  }
  return { lignes, gardes: base.filter((m) => !vus.has(m.code)).length };
}

// ── Circuits ────────────────────────────────────────────────────────────

type CircuitBase = { id: string; code: string; fonction: string; libelle: string; brouillon: number | null; dernier: number; numero: number | null; definition: unknown };

async function importerCircuits(ctx: Ctx, elements: NonNullable<Contenu["circuits"]>): Promise<Resultat> {
  const { tx } = ctx;
  await tx`lock table circuit in share row exclusive mode`;
  const base = await tx<CircuitBase[]>`
    select c.id, c.code, c.fonction, c.libelle,
           (select numero from circuit_version where circuit_id = c.id and statut = 'brouillon') as brouillon,
           coalesce((select max(numero) from circuit_version where circuit_id = c.id), 0) as dernier,
           p.numero, p.definition
    from circuit c left join circuit_version p on p.circuit_id = c.id and p.statut = 'publiee'`;
  const parCode = new Map(base.map((c) => [c.code, c]));
  const vus = new Set<string>();
  const lignes: LigneImport[] = [];
  for (const e of elements) {
    const libelle = e.libelle.trim();
    const l = ligne(e.code, libelle || e.code);
    if (vus.has(e.code)) {
      lignes.push(ecarter(l, "Circuit en double dans le fichier."));
      continue;
    }
    vus.add(e.code);
    if (!/^[a-z0-9][a-z0-9_-]{1,60}$/.test(e.code)) {
      lignes.push(ecarter(l, "Code invalide : minuscules, chiffres, « _ » ou « - », 2 à 61 caractères."));
      continue;
    }
    if (libelle.length < 2 || libelle.length > 200) {
      lignes.push(ecarter(l, "Nom du circuit : 2 à 200 caractères."));
      continue;
    }
    if (!(FONCTIONS as readonly string[]).includes(e.fonction)) {
      lignes.push(ecarter(l, `Fonction inconnue : ${guil(e.fonction)}.`));
      continue;
    }
    const ctl = controlerDefinition(e.definition);
    if (!ctl.ok) {
      lignes.push(ecarter(l, `Définition refusée : ${ctl.erreurs.slice(0, 3).join(" ")}`));
      continue;
    }
    // Rôles et modèles cités : ceux de cette base, y compris ceux que l'import vient d'ajouter.
    const etat = await etatBrouillon(tx, ctl.definition, e.fonction);
    if (etat.erreurs.length) {
      lignes.push(ecarter(l, etat.erreurs.slice(0, 3).join(" ")));
      continue;
    }
    l.notes.push(...etat.avertissements);
    const avant = parCode.get(e.code);
    const definition = ctl.definition as Definition;
    if (!avant) {
      l.etat = "nouveau";
      l.details = [`créé et publié, version 1 (${definition.etapes.length} étapes)`];
      await ecrire(ctx, l, async (sp) => {
        const [c] = await sp<{ id: string }[]>`
          insert into circuit (code, fonction, libelle, cree_par) values (${e.code}, ${e.fonction}, ${libelle}, ${ctx.qui.compteId}) returning id`;
        await sp`insert into circuit_version (circuit_id, numero, statut, definition, cree_par, publiee_le, publiee_par)
                 values (${c!.id}, 1, 'publiee', ${sp.json(definition as postgres.JSONValue)}, ${ctx.qui.compteId}, now(), ${ctx.qui.compteId})`;
        return [
          trace(ctx, "circuit", c!.id, { operation: "creation", code: e.code, fonction: e.fonction, libelle }),
          trace(ctx, "circuit", c!.id, { operation: "publication", code: e.code, version: 1, remplace: null, changements: ecartsDefinition(null, lireBrouillon(definition)), avertissements: etat.avertissements }),
        ];
      });
      lignes.push(l);
      continue;
    }
    if (avant.fonction !== e.fonction) {
      lignes.push(ecarter(l, `Ce code est ici celui d'un circuit d'une autre fonction (${avant.fonction}) : changez le code dans le fichier.`));
      continue;
    }
    const identique = avant.definition !== null && canonique(avant.definition) === canonique(definition);
    if (!identique && avant.brouillon !== null) {
      lignes.push(ecarter(l, `Un brouillon (version ${avant.brouillon}) est en cours ici : publiez-le ou abandonnez-le, puis relancez l'import.`));
      continue;
    }
    const renomme = avant.libelle !== libelle;
    if (identique && !renomme) {
      lignes.push(l);
      continue;
    }
    l.etat = "modifie";
    if (renomme) l.details.push(`nom : ${guil(avant.libelle)} → ${guil(libelle)}`);
    const numero = avant.dernier + 1;
    const ecarts = identique ? null : ecartsDefinition(avant.definition === null ? null : lireBrouillon(avant.definition), lireBrouillon(definition));
    if (ecarts) {
      const n = (x: { ajoutees: string[]; retirees: string[]; modifiees: string[] }) => x.ajoutees.length + x.retirees.length + x.modifiees.length;
      l.details.push(
        `publié en version ${numero}${avant.numero ? `, remplace la version ${avant.numero}` : ""} : ${n(ecarts.etapes)} étape(s) et ${n(ecarts.transitions)} suite(s) changent`,
      );
    }
    await ecrire(ctx, l, async (sp) => {
      await sp`select pg_advisory_xact_lock(hashtext(${"circuit:" + avant.id}))`;
      const evts: Evenement[] = [];
      if (renomme) await sp`update circuit set libelle = ${libelle} where id = ${avant.id}`;
      if (ecarts) {
        await sp`update circuit_version set statut = 'retiree' where circuit_id = ${avant.id} and statut = 'publiee'`;
        await sp`insert into circuit_version (circuit_id, numero, statut, definition, cree_par, publiee_le, publiee_par)
                 values (${avant.id}, ${numero}, 'publiee', ${sp.json(definition as postgres.JSONValue)}, ${ctx.qui.compteId}, now(), ${ctx.qui.compteId})`;
        evts.push(trace(ctx, "circuit", avant.id, {
          operation: "publication",
          code: e.code,
          version: numero,
          remplace: avant.numero,
          ...(renomme ? { libelle: { avant: avant.libelle, apres: libelle } } : {}),
          changements: ecarts,
          avertissements: etat.avertissements,
        }));
      } else evts.push(trace(ctx, "circuit", avant.id, { operation: "reglages", code: e.code, changements: { libelle: { avant: avant.libelle, apres: libelle } } }));
      return evts;
    });
    lignes.push(l);
  }
  return { lignes, gardes: base.filter((c) => !vus.has(c.code) && c.numero !== null).length };
}

// ── Réglages versionnés (inspection, homologation, vigilance) ─────────────────────

async function importerReglages<P>(ctx: Ctx, elements: { version?: number; contenu: unknown }[], r: Reglages<P>, libelle: string): Promise<Resultat> {
  const { tx } = ctx;
  await tx`select pg_advisory_xact_lock(hashtext(${"parametrage:" + r.entite}))`;
  const [v] = await tx<{ numero: number; contenu: unknown }[]>`select numero, contenu from ${tx(r.table)} where statut = 'publiee'`;
  const lignes: LigneImport[] = [];
  for (const e of elements) {
    const l = ligne("reglages", libelle);
    // Listes et circuits cités : ceux de cette base, y compris ceux que l'import vient d'ajouter.
    const etat = await r.controler(tx, e.contenu);
    if (etat.erreurs.length || !etat.parametre) {
      lignes.push(ecarter(l, etat.erreurs.slice(0, 3).join(" ") || "Réglages illisibles."));
      continue;
    }
    l.notes.push(...etat.avertissements);
    const p = etat.parametre;
    if (v && canonique(v.contenu) === canonique(p)) {
      lignes.push(l);
      continue;
    }
    const [b] = await tx<{ numero: number }[]>`select numero from ${tx(r.table)} where statut = 'brouillon'`;
    if (b) {
      lignes.push(ecarter(l, `Un brouillon (version ${b.numero}) est en cours ici : publiez-le ou abandonnez-le, puis relancez l'import.`));
      continue;
    }
    const ancien = v ? r.schema.safeParse(v.contenu) : null;
    const rubriques = r.rubriques(ancien?.success ? ancien.data : null, p);
    const [n] = await tx<{ numero: number }[]>`select coalesce(max(numero), 0) + 1 as numero from ${tx(r.table)}`;
    l.etat = v ? "modifie" : "nouveau";
    l.details = [`publié en version ${n!.numero}${v ? `, remplace la version ${v.numero}` : ""} : ${rubriques.join(", ")}`];
    await ecrire(ctx, l, async (sp) => {
      if (v) await sp`update ${sp(r.table)} set statut = 'retiree' where statut = 'publiee'`;
      const [x] = await sp<{ id: string }[]>`
        insert into ${sp(r.table)} (numero, statut, contenu, cree_par, publiee_le, publiee_par)
        values (${n!.numero}, 'publiee', ${sp.json(p as postgres.JSONValue)}, ${ctx.qui.compteId}, now(), ${ctx.qui.compteId})
        returning id`;
      return [trace(ctx, r.entite, x!.id, { operation: "publication", version: n!.numero, remplace: v?.numero ?? null, rubriques, avertissements: etat.avertissements })];
    });
    lignes.push(l);
  }
  return { lignes, gardes: 0 };
}
