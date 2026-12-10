import "server-only";
import { createHash } from "node:crypto";
import type postgres from "postgres";
import { peutEchangerE2B, peutVoirVigilance, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser, type Evenement } from "@/lib/journal";
import { PAYS } from "@/lib/pays";
import { lireXml, XmlIllisible, type Noeud } from "@/lib/xml";
import { comptesAyantDroit } from "@/modules/inspection/mesures";
import { exigerConnecteurOuvert } from "@/modules/interfaces/interfaces";
import { numeroDeSaisie, resumeCas, schemaContenu, type Declarant, type EtatCas, type NatureCas } from "@/modules/vigilance/cas-regles";
import { completerParE2B, gesteE2B, lienCas, recevoirParE2B, type ContexteVigilance } from "@/modules/vigilance/cas";
import {
  accuseDuLot,
  casDuRapport,
  controlerEnvoi,
  lireCommentaire,
  numeroMessage,
  numeroMessageDeSaisie,
  rapportDuCas,
  slugMessage,
  type CasAEnvoyer,
  type Emetteur,
  type EvaluationAEnvoyer,
  type ResultatImport,
} from "@/modules/vigilance/e2b-regles";
import {
  ecrireAccuse,
  ecrireLot,
  horodatageE2B,
  lireAccuse,
  lireLot,
  natureDuFichier,
  type CodeAccuseLot,
  type CodeAccuseRapport,
  type RapportE2B,
} from "@/modules/vigilance/e2b-xml";
import { parametreDuCas } from "@/modules/vigilance/parametrage";
import type { Parametre } from "@/modules/vigilance/regles";

// Échanges E2B(R3) avec VigiFlow (migration 0035, VIG-08). L'agent prépare un
// lot des cas évalués, le télécharge, le dépose dans VigiFlow, puis importe
// l'accusé que VigiFlow rend ; un rapport refusé se corrige (évaluation) et
// repart dans un nouveau lot. Un lot reçu (titulaire, autre centre, export de
// VigiFlow) s'importe : chaque rapport crée un cas, complète le cas qui porte
// le même numéro mondial, ou est refusé avec sa raison ; SIRI rend l'accusé à
// renvoyer à l'expéditeur. Le fichier reste tel quel, avec son empreinte ; le
// journal ne reprend que les faits (numéros, nombres, empreinte), jamais le
// contenu des rapports.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

/** Un fichier E2B se dépose en entier : 4 Mo au plus (limite des requêtes de l'hébergeur). */
export const TAILLE_MAX_E2B = 4 * 1024 * 1024;
/** Au-delà, l'expéditeur scinde son lot. */
export const RAPPORTS_PAR_LOT = 200;

export const lienMessage = (numero: string) => `/vigilance/e2b/${slugMessage(numero)}`;

export type SensMessage = "envoi" | "reception";
export type ResultatRapport = "transmis" | "cree" | "complete" | "inchange" | "annulation" | "refuse";
export const LIBELLES_RESULTAT: Record<ResultatRapport, string> = {
  transmis: "Transmis",
  cree: "Cas créé à l'import, à trier",
  complete: "Cas complété (nouvelle version)",
  inchange: "Déjà connu, rien de nouveau",
  annulation: "Annulé par l'expéditeur",
  refuse: "Refusé",
};

const sha256 = (texte: string) => createHash("sha256").update(texte, "utf8").digest();

const trace = (numero: string, ctx: ContexteVigilance, details: Record<string, unknown>): Evenement => ({
  action: "vigilance",
  compteId: ctx.compte.id,
  adresseIp: ctx.adresseIp ?? null,
  entite: "message_e2b",
  entiteId: numero,
  details,
});

async function prevenir(tx: Executeur, comptes: Iterable<string>, titre: string, lien: string, sauf?: string) {
  for (const c of new Set(comptes)) {
    if (c === sauf) continue;
    await tx`insert into notification (compte_id, type, titre, lien) values (${c}, 'vigilance', ${titre.slice(0, 300)}, ${lien})`;
  }
}

/** L'agence comme expéditeur : ses identifiants (réglages), son pays et son nom. */
export function emetteur(compte: Compte, p: Parametre): Emetteur {
  const pays = PAYS[compte.pays];
  return { ...p.e2b, pays: pays.code.toUpperCase(), organisation: pays.nomAgence, fuseau: pays.fuseau };
}

async function numeroter(tx: Tx, jour: string): Promise<string> {
  const annee = Number(jour.slice(0, 4));
  const [c] = await tx<{ dernier: number }[]>`
    insert into compteur_message_e2b (annee, dernier) values (${annee}, 1)
    on conflict (annee) do update set dernier = compteur_message_e2b.dernier + 1
    returning dernier`;
  return numeroMessage(annee, c!.dernier);
}

/** Le nom d'un fichier reçu, réduit aux caractères sûrs (l'extension est gardée). */
function nomSur(nom: string, defaut: string): string {
  const n = nom
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .slice(-160);
  return /[A-Za-z0-9]/.test(n) ? n : defaut;
}

const court = (t: string | null, n: number) => (t && t.trim() ? t.trim().slice(0, n) : null);

// ─── Cas à transmettre ─────────────────────────────────────────────────────

type BrutCandidat = {
  id: string;
  numero: string;
  recu_le: Date;
  declarant: Declarant;
  nature: NatureCas;
  etat: EtatCas;
  parametre_id: string | null;
  version: number;
  version_recue_le: Date;
  contenu: unknown;
  evalue_le: Date | null;
  codage: EvaluationAEnvoyer["codage"] | null;
  imputabilite: EvaluationAEnvoyer["imputabilite"] | null;
  methode: string | null;
  avis: string | null;
  mondial: string | null;
  transmis_version: number | null;
  transmis_accuse: CodeAccuseRapport | null;
  transmis_message: string | null;
};

type Candidat = {
  id: string;
  numero: string;
  etat: EtatCas;
  parametreId: string | null;
  evalueLe: Date | null;
  cas: CasAEnvoyer;
  /** Le dernier envoi du cas, quelle qu'en soit la version. */
  dernierEnvoi: { version: number; accuse: CodeAccuseRapport | null; message: string } | null;
};

/**
 * Les cas dont la dernière version est évaluée et pas encore transmise (ou
 * refusée par VigiFlow) ; avec `ids`, ces cas-là, quel que soit leur état
 * d'envoi (fusionnés et non retenus exclus).
 */
async function candidats(sql: Executeur, ids: string[] | null, limite = 200): Promise<Candidat[]> {
  if (ids && !ids.length) return [];
  const l = await sql<BrutCandidat[]>`
    select c.id, c.numero, c.recu_le, c.declarant, c.nature, c.etat, c.parametre_id,
           v.numero as version, v.recu_le as version_recue_le, v.contenu,
           e.le as evalue_le, e.codage, e.imputabilite, e.methode, e.avis,
           (select r.mondial from rapport_e2b r join message_e2b m on m.id = r.message_id
             where r.cas_id = c.id and m.sens = 'reception' and r.mondial is not null order by m.cree_le, r.rang limit 1) as mondial,
           t.version_numero as transmis_version, t.accuse as transmis_accuse, t.numero as transmis_message
    from cas_vigilance c
    join lateral (select numero, recu_le, contenu from cas_version where cas_id = c.id order by numero desc limit 1) v on true
    left join lateral (
      select le, codage, imputabilite, methode, avis from evaluation_cas
      where cas_id = c.id and version_numero = v.numero order by le desc limit 1) e on true
    left join lateral (
      select r.version_numero, r.accuse, m.numero from rapport_e2b r join message_e2b m on m.id = r.message_id
      where r.cas_id = c.id and m.sens = 'envoi' order by m.cree_le desc, r.rang desc limit 1) t on true
    where c.etat not in ('fusionne', 'non_retenu')
      and ${
        ids
          ? sql`c.id in ${sql(ids)}`
          : sql`e.le is not null and (t.version_numero is null or t.version_numero <> v.numero or t.accuse = 'CR')`
      }
    order by e.le desc nulls last, c.numero desc limit ${limite}`;
  return l.map((x) => ({
    id: x.id,
    numero: x.numero,
    etat: x.etat,
    parametreId: x.parametre_id,
    evalueLe: x.evalue_le,
    cas: {
      numero: x.numero,
      recuLe: x.recu_le,
      declarant: x.declarant,
      nature: x.nature,
      mondial: x.mondial,
      version: { numero: x.version, recuLe: x.version_recue_le, contenu: schemaContenu.parse(x.contenu) },
      evaluation:
        x.evalue_le && x.codage && x.imputabilite && x.methode && x.avis
          ? { codage: x.codage, imputabilite: x.imputabilite, methode: x.methode, avis: x.avis }
          : null,
    },
    dernierEnvoi: x.transmis_version !== null && x.transmis_message ? { version: x.transmis_version, accuse: x.transmis_accuse, message: x.transmis_message } : null,
  }));
}

/** Ce qui empêche d'envoyer la dernière version du cas (vide : elle peut partir). */
function blocages(c: Candidat): string[] {
  const d = c.dernierEnvoi;
  if (d && d.version === c.cas.version.numero && d.accuse !== "CR") {
    return [
      d.accuse === "CA"
        ? `La version ${d.version} est déjà transmise et acceptée (${d.message}).`
        : `La version ${d.version} est transmise (${d.message}) : importez l'accusé de VigiFlow avant un nouvel envoi.`,
    ];
  }
  return controlerEnvoi(c.cas);
}

export type CasATransmettre = {
  numero: string;
  produit: string | null;
  effet: string | null;
  version: number;
  evalueLe: Date | null;
  /** Le précédent envoi, s'il y en a un (version antérieure, ou refus de VigiFlow). */
  dernierEnvoi: Candidat["dernierEnvoi"];
  blocages: string[];
};

/** La liste « À transmettre » : cas évalués dont la dernière version n'est pas encore partie (ou a été refusée). */
export async function casATransmettre(sql: Sql, compte: Compte): Promise<CasATransmettre[]> {
  if (!peutEchangerE2B(compte)) throw new Introuvable();
  return (await candidats(sql, null)).map((c) => {
    const r = resumeCas(c.cas.version.contenu);
    return { numero: c.numero, produit: r.produit, effet: r.effet, version: c.cas.version.numero, evalueLe: c.evalueLe, dernierEnvoi: c.dernierEnvoi, blocages: blocages(c) };
  });
}

// ─── Envoi ─────────────────────────────────────────────────────────────────

/** Écrit le lot des cas choisis et l'inscrit comme un envoi, en attente de l'accusé de VigiFlow. */
export async function preparerEnvoi(ctx: ContexteVigilance, saisis: string[]): Promise<{ numero: string }> {
  if (!peutEchangerE2B(ctx.compte)) throw new Introuvable();
  const numeros = [...new Set(saisis.map((s) => numeroDeSaisie(s)))];
  if (numeros.some((n) => n === null)) throw new Introuvable();
  if (!numeros.length) throw new ErreurMetier("Cochez au moins un cas à transmettre.");
  await exigerConnecteurOuvert(ctx.sql, "vigiflow");
  if (numeros.length > RAPPORTS_PAR_LOT) throw new ErreurMetier(`Un lot porte ${RAPPORTS_PAR_LOT} cas au plus : transmettez-les en plusieurs fois.`);
  return ctx.sql.begin(async (tx) => {
    const verrous = await tx<{ id: string; numero: string }[]>`
      select id, numero from cas_vigilance where numero in ${tx(numeros as string[])} order by numero for update`;
    if (verrous.length !== numeros.length) throw new Introuvable();
    const liste = await candidats(tx, verrous.map((v) => v.id));
    const parNumero = new Map(liste.map((c) => [c.numero, c]));
    const choisis: (Candidat & { cas: CasAEnvoyer & { evaluation: EvaluationAEnvoyer } })[] = [];
    for (const n of numeros as string[]) {
      const c = parNumero.get(n);
      if (!c) throw new ErreurMetier(`Le cas ${n} est fusionné ou non retenu : il ne part pas.`);
      const b = blocages(c);
      if (b.length || !c.cas.evaluation) throw new ErreurMetier(`Cas ${n} : ${b[0] ?? "évaluez-le avant de l'envoyer."}`);
      choisis.push(c as (typeof choisis)[number]);
    }
    const { parametre } = await parametreDuCas(tx, null);
    const e = emetteur(ctx.compte, parametre);
    const idsAmm = [...new Set(choisis.flatMap((c) => c.cas.version.contenu.produits.map((p) => p.autorisation_id)).filter((x): x is string => x !== null))];
    const autorisations = new Map(
      idsAmm.length
        ? (
            await tx<{ id: string; numero: string; titulaire: string | null }[]>`
              select a.id, a.numero, o.raison_sociale as titulaire from autorisation a left join organisation o on o.id = a.organisation_id
              where a.id in ${tx(idsAmm)}`
          ).map((a) => [a.id, { numero: a.numero, titulaire: a.titulaire }] as const)
        : [],
    );
    const categoriesParParametre = new Map<string, Map<string, string>>();
    const categories = async (id: string | null) => {
      const k = id ?? "";
      if (!categoriesParParametre.has(k)) {
        const p = (await parametreDuCas(tx, id)).parametre;
        categoriesParParametre.set(k, new Map(p.imputabilite.categories.map((x) => [x.code, x.libelle])));
      }
      return categoriesParParametre.get(k)!;
    };
    const numero = await numeroter(tx, ctx.jour);
    const lot = `${e.expediteur}-E2B-${slugMessage(numero)}`;
    const creation = horodatageE2B(new Date());
    const rapports: RapportE2B[] = [];
    for (const [i, c] of choisis.entries()) {
      rapports.push(rapportDuCas(c.cas, e, { message: `${lot}-${i + 1}`, creation, autorisations, categories: await categories(c.parametreId) }));
    }
    const xml = ecrireLot({ lot, creation, expediteur: e.expediteur, destinataire: e.destinataire, rapports });
    const empreinte = sha256(xml);
    const [m] = await tx<{ id: string }[]>`
      insert into message_e2b (numero, sens, lot, expediteur, destinataire, nom_fichier, contenu, sha256, taille, par)
      values (${numero}, 'envoi', ${lot}, ${e.expediteur}, ${e.destinataire}, ${`${lot}.xml`}, ${xml}, ${empreinte}, ${Buffer.byteLength(xml, "utf8")}, ${ctx.compte.id})
      returning id`;
    for (const [i, c] of choisis.entries()) {
      const r = rapports[i]!;
      await tx`
        insert into rapport_e2b (message_id, rang, message, identifiant, mondial, cas_id, version_numero, resultat, lu)
        values (${m!.id}, ${i + 1}, ${r.message}, ${r.identifiant}, ${r.mondial}, ${c.id}, ${c.cas.version.numero}, 'transmis',
                ${tx.json(r as unknown as postgres.JSONValue)})`;
      await gesteE2B(tx, c.id, ctx.compte.id, { operation: "envoi", message: numero, version: c.cas.version.numero });
    }
    await journaliser(
      tx,
      trace(numero, ctx, {
        operation: "e2b_envoi", lot, destinataire: e.destinataire, cas: choisis.map((c) => c.numero), sha256: empreinte.toString("hex"),
      }),
    );
    return { numero };
  });
}

// ─── Import ────────────────────────────────────────────────────────────────

export type ResultatImportFichier =
  | { nature: "lot"; numero: string; bilan: Record<Exclude<ResultatRapport, "transmis">, number> }
  | { nature: "accuse"; numero: string; code: CodeAccuseLot; refuses: number };

/** Un fichier E2B déposé : un lot de rapports, ou l'accusé de réception d'un lot envoyé (reconnu à sa racine). */
export async function importerFichierE2B(ctx: ContexteVigilance, nom: string, texte: string): Promise<ResultatImportFichier> {
  if (!peutEchangerE2B(ctx.compte)) throw new Introuvable();
  await exigerConnecteurOuvert(ctx.sql, "vigiflow");
  if (!texte.trim()) throw new ErreurMetier("Ce fichier est vide.");
  if (Buffer.byteLength(texte, "utf8") > TAILLE_MAX_E2B) throw new ErreurMetier("Ce fichier dépasse 4 Mo : demandez à l'expéditeur de scinder le lot.");
  let racine: Noeud;
  try {
    racine = lireXml(texte);
  } catch (e) {
    if (e instanceof XmlIllisible) throw new ErreurMetier(`Ce fichier ne se lit pas : ${e.message}`);
    throw e;
  }
  const nature = natureDuFichier(racine);
  if (nature === "lot") return importerLot(ctx, nom, texte, racine);
  if (nature === "accuse") return importerAccuse(ctx, texte, racine);
  throw new ErreurMetier(
    "Ce fichier n'est ni un lot de rapports E2B(R3) (MCCI_IN200100UV01) ni un accusé de réception (MCCI_IN200101UV01).",
  );
}

/** Le nom du patient n'est gardé que s'il tient en initiales (comme dans le cas). */
function sansNom(r: RapportE2B): RapportE2B {
  const nom = r.patient.nom && /^[A-Za-zÀ-ÿ.\- ]{1,10}$/.test(r.patient.nom.trim()) ? r.patient.nom.trim() : null;
  return { ...r, patient: { ...r.patient, nom } };
}

type CasCible = { id: string; numero: string; etat: EtatCas; evaluateur_id: string | null };

/** Le cas qui porte déjà ce rapport (même numéro mondial ou même identifiant), un cas fusionné menant au cas principal. */
async function casConnu(tx: Tx, r: RapportE2B, dansLeLot: Map<string, string>): Promise<{ cas: CasCible | null; ecartes: string[] }> {
  const cles = [...new Set([r.mondial, r.identifiant].filter((x): x is string => Boolean(x)))];
  if (!cles.length) return { cas: null, ecartes: [] };
  const ids = new Set(cles.map((k) => dansLeLot.get(k)).filter((x): x is string => Boolean(x)));
  const l = await tx<{ id: string }[]>`
    select distinct cas_id as id from rapport_e2b where cas_id is not null and (mondial in ${tx(cles)} or identifiant in ${tx(cles)})`;
  for (const x of l) ids.add(x.id);
  if (!ids.size) return { cas: null, ecartes: [] };
  const trouves = await tx<(CasCible & { doublon_de: string | null; recu_le: Date })[]>`
    select c.id, c.numero, c.etat, c.evaluateur_id, c.doublon_de, c.recu_le from cas_vigilance c where c.id in ${tx([...ids])}`;
  const principaux = trouves.filter((c) => c.etat === "fusionne" && c.doublon_de).map((c) => c.doublon_de!);
  if (principaux.length) {
    trouves.push(
      ...(await tx<(CasCible & { doublon_de: string | null; recu_le: Date })[]>`
        select c.id, c.numero, c.etat, c.evaluateur_id, c.doublon_de, c.recu_le from cas_vigilance c where c.id in ${tx(principaux)}`),
    );
  }
  const vivants = trouves.filter((c) => c.etat !== "fusionne" && c.etat !== "non_retenu").sort((a, b) => b.recu_le.getTime() - a.recu_le.getTime());
  const ecartes = trouves.filter((c) => c.etat === "non_retenu").map((c) => c.numero);
  const c = vivants[0];
  return { cas: c ? { id: c.id, numero: c.numero, etat: c.etat, evaluateur_id: c.evaluateur_id } : null, ecartes };
}

type LigneImport = {
  message: string | null;
  identifiant: string | null;
  mondial: string | null;
  casId: string | null;
  casNumero: string | null;
  version: number | null;
  resultat: Exclude<ResultatRapport, "transmis">;
  erreur: string | null;
  remarques: string[];
  lu: RapportE2B | null;
};

async function importerLot(ctx: ContexteVigilance, nom: string, texte: string, racine: Noeud): Promise<ResultatImportFichier> {
  let lotLu;
  try {
    lotLu = lireLot(racine);
  } catch (e) {
    if (e instanceof XmlIllisible) throw new ErreurMetier(`Ce lot ne se lit pas : ${e.message}`);
    throw e;
  }
  if (!lotLu.rapports.length) throw new ErreurMetier("Ce lot ne contient aucun rapport.");
  if (lotLu.rapports.length > RAPPORTS_PAR_LOT) {
    throw new ErreurMetier(`Ce lot compte ${lotLu.rapports.length} rapports ; SIRI en importe ${RAPPORTS_PAR_LOT} au plus par fichier : demandez des lots plus petits.`);
  }
  const empreinte = sha256(texte);
  const lot = lotLu;
  return ctx.sql.begin(async (tx) => {
    const [deja] = await tx<{ numero: string }[]>`
      select numero from message_e2b
      where sens = 'reception' and (sha256 = ${empreinte} or (coalesce(expediteur, '') = ${lot.expediteur} and lot = ${lot.lot}))`;
    if (deja) throw new ErreurMetier(`Ce lot est déjà importé (${deja.numero}).`);
    const { parametre } = await parametreDuCas(tx, null);
    const e = emetteur(ctx.compte, parametre);
    const numerosAmm = [...new Set(lot.rapports.flatMap((x) => (x.ok ? x.rapport.produits.map((p) => p.autorisation) : [])).filter((x): x is string => Boolean(x)))];
    const autorisations = new Map<string, string>();
    if (numerosAmm.length) {
      const l = await tx<{ id: string; numero: string }[]>`
        select id, numero from autorisation where numero in ${tx(numerosAmm)} order by (type = 'amm') desc, cree_le`;
      for (const a of l) if (!autorisations.has(a.numero)) autorisations.set(a.numero, a.id);
    }
    const numero = await numeroter(tx, ctx.jour);
    const lien = lienMessage(numero);
    const dansLeLot = new Map<string, string>();
    const lignes: LigneImport[] = [];
    for (const x of lot.rapports) {
      if (!x.ok) {
        lignes.push({
          message: court(x.message, 200), identifiant: court(x.identifiant, 200), mondial: null, casId: null, casNumero: null, version: null,
          resultat: "refuse", erreur: x.erreur.slice(0, 2000), remarques: [], lu: null,
        });
        continue;
      }
      const r = x.rapport;
      const base = { message: court(r.message, 200), identifiant: court(r.identifiant, 200), mondial: court(r.mondial, 200), lu: sansNom(r) };
      const { cas, ecartes } = await casConnu(tx, r, dansLeLot);
      const remarques = ecartes.map((n) => `Le cas ${n}, non retenu, porte le même numéro ; il ne change pas.`);
      if (r.modification?.code === "1") {
        // Annulation (C.1.11.1) : le cas reste tel quel ; trieurs et évaluateur la lisent et décident.
        if (cas) {
          await gesteE2B(tx, cas.id, ctx.compte.id, { operation: "annulation", message: numero, motif: court(r.modification.motif, 500) });
          const destinataires = [...(await comptesAyantDroit(tx, ["vigilance.trier"], ctx.jour)), ...(cas.evaluateur_id ? [cas.evaluateur_id] : [])];
          await prevenir(tx, destinataires, `Cas ${cas.numero} : l'expéditeur annule son rapport (${numero}) ; revoyez le cas`, lienCas(cas.numero), ctx.compte.id);
        } else {
          remarques.push("Annulation d'un rapport qu'aucun cas ne porte : rien à faire.");
        }
        lignes.push({ ...base, casId: cas?.id ?? null, casNumero: cas?.numero ?? null, version: null, resultat: "annulation", erreur: null, remarques });
        continue;
      }
      const lu = casDuRapport(r, { jour: ctx.jour, pays: e.pays, autorisations });
      if (!lu.ok) {
        lignes.push({ ...base, casId: null, casNumero: null, version: null, resultat: "refuse", erreur: lu.erreur.slice(0, 2000), remarques });
        continue;
      }
      remarques.push(...lu.cas.remarques);
      let ligne: LigneImport;
      if (cas) {
        const v = await completerParE2B(tx, cas.id, lu.cas.contenu, ctx.compte.id, ctx);
        ligne = { ...base, casId: cas.id, casNumero: cas.numero, version: v.version, resultat: v.nouvelle ? "complete" : "inchange", erreur: null, remarques };
      } else {
        const c = await recevoirParE2B(tx, { declarant: lu.cas.declarant, nature: lu.cas.nature, contenu: lu.cas.contenu, par: ctx.compte.id }, ctx);
        ligne = { ...base, casId: c.id, casNumero: c.numero, version: 1, resultat: "cree", erreur: null, remarques };
      }
      await gesteE2B(tx, ligne.casId!, ctx.compte.id, { operation: "import", message: numero, resultat: ligne.resultat, version: ligne.version });
      for (const k of [r.mondial, r.identifiant]) if (k) dansLeLot.set(k, ligne.casId!);
      lignes.push(ligne);
    }
    const resultats: ResultatImport[] = lignes.map((l) => ({
      message: l.message, identifiant: l.identifiant, local: l.casNumero, accepte: l.resultat !== "refuse", erreur: l.erreur,
    }));
    const accuse = accuseDuLot(lot, resultats, { lot: `${e.expediteur}-ACK-${slugMessage(numero)}`, creation: horodatageE2B(new Date()), expediteur: e.expediteur });
    const xmlAccuse = ecrireAccuse(accuse);
    const [m] = await tx<{ id: string }[]>`
      insert into message_e2b (numero, sens, lot, expediteur, destinataire, nom_fichier, contenu, sha256, taille, par,
                               accuse, accuse_lot, accuse_detail, accuse_contenu, accuse_sha256, accuse_le, accuse_par)
      values (${numero}, 'reception', ${lot.lot.slice(0, 200)}, ${court(lot.expediteur, 200)}, ${court(lot.destinataire, 200)},
              ${nomSur(nom, `${slugMessage(numero)}.xml`)}, ${texte}, ${empreinte}, ${Buffer.byteLength(texte, "utf8")}, ${ctx.compte.id},
              ${accuse.code}, ${accuse.lot}, ${court(accuse.detail, 2000)}, ${xmlAccuse}, ${sha256(xmlAccuse)}, now(), ${ctx.compte.id})
      returning id`;
    for (const [i, l] of lignes.entries()) {
      const a = accuse.rapports[i]!;
      await tx`
        insert into rapport_e2b (message_id, rang, message, identifiant, mondial, cas_id, version_numero, resultat, erreur, remarques, lu, accuse, accuse_erreur)
        values (${m!.id}, ${i + 1}, ${l.message}, ${l.identifiant}, ${l.mondial}, ${l.casId}, ${l.version}, ${l.resultat}, ${l.erreur},
                ${l.remarques}, ${l.lu ? tx.json(l.lu as unknown as postgres.JSONValue) : null}, ${a.code}, ${court(a.erreur, 2000)})`;
    }
    const bilan = { cree: 0, complete: 0, inchange: 0, annulation: 0, refuse: 0 };
    for (const l of lignes) bilan[l.resultat] += 1;
    if (bilan.refuse) {
      await prevenir(
        tx,
        await comptesAyantDroit(tx, ["vigilance.echanges"], ctx.jour),
        `${numero} : ${bilan.refuse} rapport(s) refusé(s) à l'import ; l'accusé est à renvoyer à l'expéditeur`,
        lien,
        ctx.compte.id,
      );
    }
    await journaliser(
      tx,
      trace(numero, ctx, {
        operation: "e2b_import", lot: lot.lot, expediteur: lot.expediteur, rapports: lignes.length, ...bilan, accuse: accuse.code, sha256: empreinte.toString("hex"),
      }),
    );
    return { nature: "lot" as const, numero, bilan };
  });
}

async function importerAccuse(ctx: ContexteVigilance, texte: string, racine: Noeud): Promise<ResultatImportFichier> {
  let a;
  try {
    a = lireAccuse(racine);
  } catch (e) {
    if (e instanceof XmlIllisible) throw new ErreurMetier(`Cet accusé ne se lit pas : ${e.message}`);
    throw e;
  }
  const accuse = a;
  const empreinte = sha256(texte);
  return ctx.sql.begin(async (tx) => {
    const [m] = await tx<{ id: string; numero: string; accuse: string | null; accuse_le: Date | null; accuse_sha256: Buffer | null }[]>`
      select id, numero, accuse, accuse_le, accuse_sha256 from message_e2b where sens = 'envoi' and lot = ${accuse.cible} for update`;
    if (!m) throw new ErreurMetier(`Cet accusé répond au lot « ${accuse.cible.slice(0, 80)} », qu'aucun envoi de SIRI ne porte.`);
    if (m.accuse) {
      throw new ErreurMetier(m.accuse_sha256?.equals(empreinte) ? `Cet accusé est déjà importé (${m.numero}).` : `L'accusé du lot ${m.numero} est déjà inscrit ; il ne change plus.`);
    }
    await tx`
      update message_e2b set accuse = ${accuse.code}, accuse_lot = ${accuse.lot.slice(0, 200)}, accuse_detail = ${court(accuse.detail, 2000)},
        accuse_contenu = ${texte}, accuse_sha256 = ${empreinte}, accuse_le = now(), accuse_par = ${ctx.compte.id}
      where id = ${m.id}`;
    const rapports = await tx<{ rang: number; message: string | null; identifiant: string | null; cas_id: string; numero: string; evaluateur_id: string | null }[]>`
      select r.rang, r.message, r.identifiant, r.cas_id, c.numero, c.evaluateur_id
      from rapport_e2b r join cas_vigilance c on c.id = r.cas_id where r.message_id = ${m.id} order by r.rang`;
    let refuses = 0;
    for (const r of rapports) {
      const x = accuse.rapports.find((y) => (r.message !== null && y.message === r.message) || (r.identifiant !== null && y.identifiant === r.identifiant));
      const code: CodeAccuseRapport = x?.code ?? (accuse.code === "AR" ? "CR" : "CA");
      const erreur = code === "CR" ? court(x?.erreur ?? (accuse.code === "AR" ? accuse.detail : null), 2000) : null;
      await tx`update rapport_e2b set accuse = ${code}, accuse_erreur = ${erreur} where message_id = ${m.id} and rang = ${r.rang}`;
      await gesteE2B(tx, r.cas_id, ctx.compte.id, { operation: "accuse", message: m.numero, code });
      if (code === "CR") {
        refuses += 1;
        const qui = r.evaluateur_id ? [r.evaluateur_id] : await comptesAyantDroit(tx, ["vigilance.echanges"], ctx.jour);
        await prevenir(tx, qui, `Cas ${r.numero} : VigiFlow refuse le rapport (${m.numero}) ; corrigez puis renvoyez`, lienMessage(m.numero), ctx.compte.id);
      }
    }
    await journaliser(
      tx,
      trace(m.numero, ctx, { operation: "e2b_accuse", lot: accuse.lot, code: accuse.code, rapports: rapports.length, refuses, sha256: empreinte.toString("hex") }),
    );
    return { nature: "accuse" as const, numero: m.numero, code: accuse.code, refuses };
  });
}

// ─── Lecture ───────────────────────────────────────────────────────────────

export type LigneMessage = {
  numero: string;
  sens: SensMessage;
  lot: string;
  expediteur: string | null;
  destinataire: string | null;
  creeLe: Date;
  par: string;
  accuse: CodeAccuseLot | null;
  accuseLe: Date | null;
  rapports: number;
  refuses: number;
  cas: string[];
};

/** Les messages, les plus récents d'abord. */
export async function listeMessages(sql: Sql, compte: Compte, limite = 300): Promise<LigneMessage[]> {
  if (!peutVoirVigilance(compte)) throw new Introuvable();
  return sql<LigneMessage[]>`
    select m.numero, m.sens, m.lot, m.expediteur, m.destinataire, m.cree_le as "creeLe", concat_ws(' ', p.prenom, p.nom) as par,
           m.accuse, m.accuse_le as "accuseLe",
           (select count(*)::int from rapport_e2b r where r.message_id = m.id) as rapports,
           (select count(*)::int from rapport_e2b r where r.message_id = m.id and (r.accuse = 'CR' or r.resultat = 'refuse')) as refuses,
           coalesce((select array_agg(c.numero order by r.rang) from rapport_e2b r join cas_vigilance c on c.id = r.cas_id where r.message_id = m.id), '{}') as cas
    from message_e2b m join compte p on p.id = m.par
    order by m.cree_le desc limit ${limite}`;
}

export type RapportDuMessage = {
  rang: number;
  message: string | null;
  identifiant: string | null;
  mondial: string | null;
  cas: string | null;
  version: number | null;
  resultat: ResultatRapport;
  erreur: string | null;
  remarques: string[];
  accuse: CodeAccuseRapport | null;
  accuseErreur: string | null;
  produit: string | null;
  effet: string | null;
  /** Le codage reçu, effet par effet (réception) : repère pour l'évaluateur, jamais une évaluation. */
  codage: { terme: string | null; code: string | null }[];
  /** Les commentaires de l'expéditeur (H.4), hors ligne SIRI. */
  commentaire: string | null;
};

export type FicheMessage = {
  numero: string;
  sens: SensMessage;
  lot: string;
  expediteur: string | null;
  destinataire: string | null;
  nomFichier: string;
  sha256: string;
  taille: number;
  creeLe: Date;
  par: string;
  accuse: { code: CodeAccuseLot; lot: string | null; detail: string | null; le: Date; par: string; sha256: string } | null;
  rapports: RapportDuMessage[];
  droits: {
    telecharger: boolean;
    /** Importer l'accusé de VigiFlow (envoi sans accusé). */
    importerAccuse: boolean;
    /** Les cas refusés que l'on peut renvoyer maintenant, avec la date de leur évaluation en vigueur. */
    renvoyer: { numero: string; evalueLe: Date | null }[];
  };
};

type BrutMessage = {
  id: string;
  numero: string;
  sens: SensMessage;
  lot: string;
  expediteur: string | null;
  destinataire: string | null;
  nom_fichier: string;
  sha256: Buffer;
  taille: number;
  cree_le: Date;
  par: string;
  accuse: CodeAccuseLot | null;
  accuse_lot: string | null;
  accuse_detail: string | null;
  accuse_sha256: Buffer | null;
  accuse_le: Date | null;
  accuse_par: string | null;
};

async function messageDuSlug(sql: Sql, slug: string): Promise<BrutMessage> {
  const numero = numeroMessageDeSaisie(slug);
  if (!numero) throw new Introuvable();
  const [m] = await sql<BrutMessage[]>`
    select m.id, m.numero, m.sens, m.lot, m.expediteur, m.destinataire, m.nom_fichier, m.sha256, m.taille, m.cree_le,
           concat_ws(' ', p.prenom, p.nom) as par, m.accuse, m.accuse_lot, m.accuse_detail, m.accuse_sha256, m.accuse_le,
           nullif(concat_ws(' ', q.prenom, q.nom), '') as accuse_par
    from message_e2b m join compte p on p.id = m.par left join compte q on q.id = m.accuse_par
    where m.numero = ${numero}`;
  if (!m) throw new Introuvable();
  return m;
}

function resume(lu: RapportE2B | null): { produit: string | null; effet: string | null } {
  if (!lu) return { produit: null, effet: null };
  const suspect = lu.produits.find((p) => p.role === "1") ?? lu.produits[0];
  const effet = lu.effets[0];
  return { produit: suspect?.nom ?? null, effet: effet ? (effet.texte ?? effet.traduction) : null };
}

export async function ficheMessage(sql: Sql, compte: Compte, slug: string): Promise<FicheMessage> {
  if (!peutVoirVigilance(compte)) throw new Introuvable();
  const m = await messageDuSlug(sql, slug);
  const l = await sql<{
    rang: number; message: string | null; identifiant: string | null; mondial: string | null; cas_id: string | null; cas: string | null;
    version_numero: number | null; resultat: ResultatRapport; erreur: string | null; remarques: string[]; lu: RapportE2B | null;
    accuse: CodeAccuseRapport | null; accuse_erreur: string | null;
  }[]>`
    select r.rang, r.message, r.identifiant, r.mondial, r.cas_id, c.numero as cas, r.version_numero, r.resultat, r.erreur, r.remarques, r.lu,
           r.accuse, r.accuse_erreur
    from rapport_e2b r left join cas_vigilance c on c.id = r.cas_id where r.message_id = ${m.id} order by r.rang`;
  const echange = peutEchangerE2B(compte);
  let renvoyer: { numero: string; evalueLe: Date | null }[] = [];
  const refuses = l.filter((r) => r.accuse === "CR" && r.cas_id).map((r) => r.cas_id!);
  if (echange && m.sens === "envoi" && refuses.length) {
    renvoyer = (await candidats(sql, refuses)).filter((c) => !blocages(c).length).map((c) => ({ numero: c.numero, evalueLe: c.evalueLe }));
  }
  return {
    numero: m.numero,
    sens: m.sens,
    lot: m.lot,
    expediteur: m.expediteur,
    destinataire: m.destinataire,
    nomFichier: m.nom_fichier,
    sha256: m.sha256.toString("hex"),
    taille: m.taille,
    creeLe: m.cree_le,
    par: m.par,
    accuse:
      m.accuse && m.accuse_le && m.accuse_sha256
        ? { code: m.accuse, lot: m.accuse_lot, detail: m.accuse_detail, le: m.accuse_le, par: m.accuse_par ?? "", sha256: m.accuse_sha256.toString("hex") }
        : null,
    rapports: l.map((r) => ({
      rang: r.rang,
      message: r.message,
      identifiant: r.identifiant,
      mondial: r.mondial,
      cas: r.cas,
      version: r.version_numero,
      resultat: r.resultat,
      erreur: r.erreur,
      remarques: r.remarques,
      accuse: r.accuse,
      accuseErreur: r.accuse_erreur,
      ...resume(r.lu),
      codage: m.sens === "reception" && r.lu ? r.lu.effets.map((e) => ({ terme: e.traduction, code: e.meddra })) : [],
      commentaire: m.sens === "reception" && r.lu ? lireCommentaire(r.lu.commentaire).avis : null,
    })),
    droits: { telecharger: echange, importerAccuse: echange && m.sens === "envoi" && !m.accuse, renvoyer },
  };
}

/**
 * Le fichier d'un message (le lot, ou son accusé), pour le téléchargement :
 * réservé aux agents qui échangent (un fichier reçu peut porter des noms que
 * les cas ne gardent pas). Chaque téléchargement est journalisé.
 */
export async function fichierMessage(
  ctx: ContexteVigilance,
  slug: string,
  quoi: "lot" | "accuse",
): Promise<{ nom: string; contenu: string }> {
  if (!peutEchangerE2B(ctx.compte)) throw new Introuvable();
  const numero = numeroMessageDeSaisie(slug);
  if (!numero) throw new Introuvable();
  const [m] = await ctx.sql<{ nom_fichier: string; contenu: string; accuse_lot: string | null; accuse_contenu: string | null }[]>`
    select nom_fichier, contenu, accuse_lot, accuse_contenu from message_e2b where numero = ${numero}`;
  if (!m) throw new Introuvable();
  const f =
    quoi === "lot"
      ? { nom: m.nom_fichier, contenu: m.contenu }
      : m.accuse_contenu
        ? { nom: nomSur(`${m.accuse_lot ?? `ACK-${slugMessage(numero)}`}.xml`, `ACK-${slugMessage(numero)}.xml`), contenu: m.accuse_contenu }
        : null;
  if (!f) throw new Introuvable();
  await journaliser(ctx.sql, {
    action: "telechargement", compteId: ctx.compte.id, adresseIp: ctx.adresseIp ?? null, entite: "message_e2b", entiteId: numero, details: { fichier: quoi, nom: f.nom },
  });
  return f;
}

// ─── Encart du cas ─────────────────────────────────────────────────────────

export type EchangeDuCas = {
  message: string;
  sens: SensMessage;
  le: Date;
  version: number | null;
  resultat: ResultatRapport;
  accuse: CodeAccuseRapport | null;
  erreur: string | null;
};

export type E2BDuCas = {
  echanges: EchangeDuCas[];
  /** L'envoi de la dernière version (agents qui échangent ; nul pour un cas fusionné ou non retenu). */
  envoi: { version: number; possible: boolean; blocages: string[] } | null;
};

export async function e2bDuCas(sql: Sql, compte: Compte, casId: string): Promise<E2BDuCas> {
  if (!peutVoirVigilance(compte)) throw new Introuvable();
  const echanges = await sql<EchangeDuCas[]>`
    select m.numero as message, m.sens, m.cree_le as le, r.version_numero as version, r.resultat, r.accuse,
           coalesce(r.accuse_erreur, r.erreur) as erreur
    from rapport_e2b r join message_e2b m on m.id = r.message_id where r.cas_id = ${casId} order by m.cree_le desc, r.rang`;
  let envoi: E2BDuCas["envoi"] = null;
  if (peutEchangerE2B(compte)) {
    const [c] = await candidats(sql, [casId]);
    if (c) {
      const b = blocages(c);
      envoi = { version: c.cas.version.numero, possible: !b.length, blocages: b };
    }
  }
  return { echanges, envoi };
}
