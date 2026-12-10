import "server-only";
import type postgres from "postgres";
import { peut, peutAgirSurEtape, peutRepondrePourLaboratoire, peutVoirFonction, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser, type Evenement } from "@/lib/journal";
import { franchirTx } from "@/modules/circuits/moteur";
import { etatDemarche, ouvrirDemarcheTx, type Contexte, type EtatDemarche } from "@/modules/demarches/demarches";
import {
  analysesRendues,
  codePrelevement,
  controlerConfier,
  controlerPrelevement,
  controlerResultat,
  ESSAIS_PAR_DEFAUT,
  etatAnalyse,
  lienAnalysePortail,
  prelevementsTermines,
  reponseEnRetard,
  schemaEmplacement,
  schemaEssais,
  type EtatAnalyse,
  type Resultat,
} from "@/modules/demarches/laboratoire-regles";
import { FROM_ANALYSE_PIECES, objetAnalyse, SELECT_ANALYSE_PIECES, type LigneAnalysePieces } from "@/modules/demarches/analyse-objet";
import { parametreEnVigueur } from "@/modules/demarches/parametrage";
import { chargerFiche, ouverteDe, type Fiche } from "@/modules/dossiers/fiche";
import { piecesDe, type Piece } from "@/modules/ged/pieces";

// Prélèvements du marché et analyses au laboratoire (lot 6, #6c ; MC, LT).
//
// Campagne de prélèvement : l'agent qui tient l'étape des prélèvements les
// inscrit, en retire un saisi par erreur, confie chacun au laboratoire (une
// demande d'analyse s'ouvre d'office, rattachée au prélèvement et à la
// campagne), puis clôt les prélèvements (déclencheur « prelevements_confies »).
// Quand chaque prélèvement a son résultat rendu, la campagne franchit
// d'elle-même le déclencheur « analyses_rendues ».
//
// Demande d'analyse : l'agent du laboratoire range les échantillons
// (échantillothèque), exécute l'analyse ou la confie à un laboratoire
// partenaire, dont les comptes du portail répondent (certificat joint en
// pièce). Le résultat s'inscrit une fois (« resultat_inscrit » ou
// « analyse_impossible ») ; l'agent le valide et le rend (« resultat_rendu »).
// Chaque geste écrit le journal en dernier, dans sa transaction.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

const DECL = {
  confies: "prelevements_confies",
  rendues: "analyses_rendues",
  inscrit: "resultat_inscrit",
  impossible: "analyse_impossible",
  rendu: "resultat_rendu",
  conforme: "analyse_conforme",
  nonConforme: "analyse_non_conforme",
} as const;

/** Le circuit attend-il ce déclencheur à l'étape ouverte ? Un circuit qui ne le connaît pas laisse le geste libre. */
function etapeAttend(f: Fiche, declencheur: string): boolean {
  if (f.statut !== "en_cours" || !f.ouverte) return false;
  const connu = f.definition.transitions.some((t) => t.declencheur === declencheur);
  return !connu || f.ouverte.transitions.some((t) => t.declencheur === declencheur);
}

function tientEtape(c: Compte, f: Fiche): boolean {
  return c.espace === "agents" && f.statut === "en_cours" && !!f.ouverte && peutAgirSurEtape(c, f.portee, f.ouverte.etape, ouverteDe(f.ouverte.ligne));
}

function suiteDe(f: Fiche, declencheur: string): { action: string; libelle: string; etape: string } | null {
  const t = f.ouverte?.transitions.find((x) => x.declencheur === declencheur);
  return t && f.ouverte ? { action: t.action, libelle: t.libelle, etape: f.ouverte.etape.code } : null;
}

/** Franchit la suite du déclencheur depuis l'étape ouverte, si le circuit l'y attend ; rien sinon. */
async function franchirSiAttendu(
  tx: Tx,
  ctx: Contexte,
  dossierId: string,
  declencheur: string,
  autoriser: Parameters<typeof franchirTx>[1]["autoriser"],
  etapeLue?: string,
): Promise<Evenement[]> {
  const [d] = await tx<{ numero: string }[]>`select numero from dossier where id = ${dossierId}`;
  const f = d ? await chargerFiche(tx as unknown as Sql, d.numero) : null;
  const s = f ? suiteDe(f, declencheur) : null;
  if (!s) return [];
  const r = await franchirTx(tx, { dossierId, action: s.action, declencheur, compteId: ctx.compte.id, jour: ctx.jour, adresseIp: ctx.adresseIp, etapeLue, autoriser });
  return r.evenements;
}

async function prevenir(tx: Tx, comptes: (string | null)[], sauf: string, dossierId: string | null, lien: string | null, titre: string): Promise<void> {
  for (const c of new Set(comptes)) {
    if (!c || c === sauf) continue;
    await tx`insert into notification (compte_id, dossier_id, type, titre, lien) values (${c}, ${dossierId}, 'laboratoire', ${titre.slice(0, 300)}, ${lien})`;
  }
}

const trace = (ctx: Contexte, dossierId: string, details: Record<string, unknown>): Evenement => ({
  action: "demarche",
  compteId: ctx.compte.id,
  entite: "dossier",
  entiteId: dossierId,
  adresseIp: ctx.adresseIp,
  details,
});

// ── Lecture : analyses ──────────────────────────────────────────────────

type LigneAnalyse = {
  id: string; dossier_id: string; numero: string; statut: string; origine_id: string | null;
  designation: string; lot: string | null; echantillons: number; essais: string; emplacement: string | null;
  laboratoire_id: string | null; labo_nom: string | null; confiee_le: string | null; reponse_attendue: string | null; confiee_par: string | null;
  resultat: Resultat | null; conclusion: string | null; resultat_le: Date | null; resultat_par: string | null;
  res_nom: string | null; res_prenom: string | null; res_espace: string | null;
  rendu_le: Date | null; rendu_par: string | null; cree_par: string; cree_le: Date;
};

const SELECT_ANALYSE = `
  a.id, a.dossier_id, d.numero, d.statut, a.origine_id, a.designation, a.lot, a.echantillons, a.essais, a.emplacement,
  a.laboratoire_id, coalesce(o.sigle, o.raison_sociale) as labo_nom, a.confiee_le, a.reponse_attendue, a.confiee_par,
  a.resultat, a.conclusion, a.resultat_le, a.resultat_par, r.nom as res_nom, r.prenom as res_prenom, r.espace as res_espace,
  a.rendu_le, a.rendu_par, a.cree_par, a.cree_le`;
const FROM_ANALYSE = `
  analyse_laboratoire a
  join dossier d on d.id = a.dossier_id
  left join organisation o on o.id = a.laboratoire_id
  left join compte r on r.id = a.resultat_par`;

export type AnalyseLue = {
  id: string;
  numero: string;
  designation: string;
  lot: string | null;
  echantillons: number;
  essais: string;
  emplacement: string | null;
  origine: { numero: string; objet: string; fonction: string } | null;
  prelevement: { code: string } | null;
  laboratoire: { id: string; nom: string } | null;
  confieeLe: string | null;
  reponseAttendue: string | null;
  enRetard: boolean;
  resultat: Resultat | null;
  conclusion: string | null;
  resultatLe: Date | null;
  /** Qui a inscrit le résultat : l'agent, ou le laboratoire partenaire. */
  resultatPar: { nom: string; partenaire: boolean } | null;
  renduLe: Date | null;
  etat: EtatAnalyse;
};

async function lireAnalyse(sql: Executeur, dossierId: string, jour: string): Promise<{ ligne: LigneAnalyse; lue: AnalyseLue } | null> {
  const [a] = await sql<LigneAnalyse[]>`select ${sql.unsafe(SELECT_ANALYSE)} from ${sql.unsafe(FROM_ANALYSE)} where a.dossier_id = ${dossierId}`;
  if (!a) return null;
  const [origine, prel] = await Promise.all([
    a.origine_id
      ? sql<{ numero: string; objet: string; fonction: string }[]>`select numero, objet, fonction from dossier where id = ${a.origine_id}`.then((r) => r[0] ?? null)
      : Promise.resolve(null),
    sql<{ rang: number }[]>`select rang from prelevement where analyse_id = ${a.id}`.then((r) => r[0] ?? null),
  ]);
  return { ligne: a, lue: versAnalyse(a, jour, origine, prel ? { code: codePrelevement(prel.rang) } : null) };
}

function versAnalyse(a: LigneAnalyse, jour: string, origine: AnalyseLue["origine"], prelevement: AnalyseLue["prelevement"]): AnalyseLue {
  return {
    id: a.id,
    numero: a.numero,
    designation: a.designation,
    lot: a.lot,
    echantillons: a.echantillons,
    essais: a.essais,
    emplacement: a.emplacement,
    origine,
    prelevement,
    laboratoire: a.laboratoire_id ? { id: a.laboratoire_id, nom: a.labo_nom ?? "" } : null,
    confieeLe: a.confiee_le,
    reponseAttendue: a.reponse_attendue,
    enRetard: reponseEnRetard(a, jour),
    resultat: a.resultat,
    conclusion: a.conclusion,
    resultatLe: a.resultat_le,
    resultatPar: a.resultat_par
      ? { nom: [a.res_prenom, a.res_nom].filter(Boolean).join(" "), partenaire: a.res_espace === "usagers" }
      : null,
    renduLe: a.rendu_le,
    etat: etatAnalyse(a),
  };
}

export type EtatAnalyseDossier = {
  analyse: AnalyseLue;
  /** Ranger les échantillons (échantillothèque). */
  ranger: boolean;
  /** Confier à un laboratoire partenaire : les laboratoires du référentiel. */
  confier: { laboratoires: { id: string; nom: string }[] } | null;
  /** Inscrire le résultat (laboratoire de l'agence). */
  inscrire: { etape: string | null } | null;
  /** Valider et rendre le résultat au dossier d'origine. */
  rendre: { etape: string | null; libelle: string } | null;
  /** Le geste attend une autre étape du circuit : laquelle franchir d'abord. */
  attente: string | null;
  /** Pièces déposées par le laboratoire partenaire. */
  certificats: number;
  /** Pièces de l'analyse (certificat du partenaire, pièces de l'agence). */
  pieces: Piece[];
  peutDeposer: boolean;
};

async function objetDe(sql: Executeur, c: Compte, analyseId: string) {
  const [x] = await sql<LigneAnalysePieces[]>`select ${sql.unsafe(SELECT_ANALYSE_PIECES)} from ${sql.unsafe(FROM_ANALYSE_PIECES)} where a.id = ${analyseId}`;
  return objetAnalyse(sql, c, x!);
}

async function laboratoiresPartenaires(sql: Executeur): Promise<{ id: string; nom: string }[]> {
  return sql<{ id: string; nom: string }[]>`
    select id, coalesce(sigle, raison_sociale) as nom from organisation
    where actif and types && array['laboratoire', 'partenaire']::text[]
    order by 2`;
}

async function piecesDuPartenaire(sql: Executeur, analyseId: string): Promise<number> {
  const [n] = await sql<{ n: number }[]>`
    select count(*)::int as n from piece
    where objet_type = 'analyse_laboratoire' and objet_id = ${analyseId} and origine = 'usagers' and retiree_le is null`;
  return n?.n ?? 0;
}

/** L'analyse d'une démarche du laboratoire (effet « analyse »), et les gestes ouverts au compte ; null sinon. */
export async function analyseDeLaDemarche(sql: Sql, c: Compte, e: EtatDemarche, jour: string): Promise<EtatAnalyseDossier | null> {
  if (e.type.effet !== "analyse") return null;
  const r = await lireAnalyse(sql, e.dossierId, jour);
  if (!r) return null;
  const { ligne: a, lue } = r;
  const f = e.fiche;
  const tient = tientEtape(c, f);
  const ouverte = a.rendu_le === null && f.statut === "en_cours";
  const objet = await objetDe(sql, c, a.id);
  const [labos, certificats, pieces] = await Promise.all([
    tient && ouverte && !a.laboratoire_id && !a.resultat && etapeAttend(f, DECL.inscrit) ? laboratoiresPartenaires(sql) : Promise.resolve(null),
    piecesDuPartenaire(sql, a.id),
    piecesDe(sql, c, objet),
  ]);
  const rendre = tient && ouverte && a.resultat && a.resultat !== "impossible" && etapeAttend(f, DECL.rendu);
  // Échantillons pas encore reçus : le résultat s'inscrit (ou l'analyse se confie) à l'étape suivante.
  const attendue = !a.resultat && !a.laboratoire_id ? DECL.inscrit : a.resultat && !a.rendu_le ? DECL.rendu : null;
  const source = attendue && ouverte && !etapeAttend(f, attendue) ? f.definition.transitions.find((t) => t.declencheur === attendue)?.de : null;
  const etapeSource = source ? f.definition.etapes.find((x) => x.code === source) : null;
  return {
    analyse: lue,
    ranger: tient && ouverte,
    confier: labos ? { laboratoires: labos } : null,
    inscrire: tient && ouverte && !a.laboratoire_id && !a.resultat && etapeAttend(f, DECL.inscrit) ? { etape: f.ouverte?.etape.code ?? null } : null,
    rendre: rendre ? { etape: f.ouverte?.etape.code ?? null, libelle: suiteDe(f, DECL.rendu)?.libelle ?? "Valider et rendre le résultat" } : null,
    attente:
      etapeSource && f.ouverte
        ? `${attendue === DECL.inscrit ? "Le résultat s'inscrit, ou l'analyse se confie," : "Le résultat se rend"} à l'étape «\u00a0${etapeSource.libelle}\u00a0» : franchissez d'abord l'étape en cours, «\u00a0${f.ouverte.etape.libelle}\u00a0».`
        : null,
    certificats,
    pieces,
    peutDeposer: objet.depose(c),
  };
}

// ── Lecture : campagnes ─────────────────────────────────────────────────

export type PrelevementLu = {
  id: string;
  code: string;
  designation: string;
  amm: string | null;
  lot: string;
  peremption: string | null;
  lieu: string;
  departement: string | null;
  quantite: number;
  preleveLe: string;
  scelle: string | null;
  observation: string | null;
  retire: boolean;
  analyse: { numero: string; etat: EtatAnalyse; resultat: Resultat | null; conclusion: string | null; laboratoire: string | null } | null;
};

export type EtatCampagne = {
  prelevements: PrelevementLu[];
  /** Le compte tient l'étape où l'on prélève : il inscrit, retire et confie. */
  saisie: boolean;
  /** Clore les prélèvements : la suite du circuit, et ce qui l'empêche encore. */
  terminer: { libelle: string; etape: string; bloque: string | null } | null;
  /** Le type de démarche qui s'ouvre au laboratoire, s'il existe. */
  typeAnalyse: string | null;
  essaisParDefaut: string;
  /** Résultats non conformes rendus : de quoi décider un retrait de lot. */
  nonConformes: number;
};

async function lirePrelevements(sql: Executeur, campagneId: string): Promise<(PrelevementLu & { confie: boolean })[]> {
  const l = await sql<{
    id: string; rang: number; designation: string; amm: string | null; lot: string; peremption: string | null;
    lieu: string | null; etab: string | null; departement: string | null; quantite: number; preleve_le: string;
    scelle: string | null; observation: string | null; retire_le: Date | null;
    a_numero: string | null; laboratoire_id: string | null; labo: string | null; resultat: Resultat | null; conclusion: string | null; rendu_le: Date | null;
  }[]>`
    select p.id, p.rang, p.designation, am.numero as amm, p.lot, p.peremption, p.lieu, e.nom as etab, p.departement,
           p.quantite, p.preleve_le, p.scelle, p.observation, p.retire_le,
           d.numero as a_numero, a.laboratoire_id, coalesce(o.sigle, o.raison_sociale) as labo,
           a.resultat, case when a.rendu_le is not null then a.conclusion end as conclusion, a.rendu_le
    from prelevement p
    left join autorisation am on am.id = p.autorisation_id
    left join etablissement e on e.id = p.etablissement_id
    left join analyse_laboratoire a on a.id = p.analyse_id
    left join dossier d on d.id = a.dossier_id
    left join organisation o on o.id = a.laboratoire_id
    where p.dossier_id = ${campagneId}
    order by p.rang`;
  return l.map((p) => ({
    id: p.id,
    code: codePrelevement(p.rang),
    designation: p.designation,
    amm: p.amm,
    lot: p.lot,
    peremption: p.peremption,
    lieu: p.etab ?? p.lieu ?? "",
    departement: p.departement,
    quantite: p.quantite,
    preleveLe: p.preleve_le,
    scelle: p.scelle,
    observation: p.observation,
    retire: p.retire_le !== null,
    confie: p.a_numero !== null,
    analyse: p.a_numero
      ? {
          numero: p.a_numero,
          etat: etatAnalyse(p),
          // Le résultat ne revient à la campagne qu'une fois validé et rendu.
          resultat: p.rendu_le ? p.resultat : null,
          conclusion: p.conclusion,
          laboratoire: p.labo,
        }
      : null,
  }));
}

async function typeAnalyseEnVigueur(sql: Executeur): Promise<{ code: string; libelle: string } | null> {
  const v = await parametreEnVigueur(sql);
  const t = v?.parametre.types.find((x) => x.fonction === "lt" && x.effet === "analyse");
  return t ? { code: t.code, libelle: t.libelle } : null;
}

/** Les prélèvements d'une campagne (effet « campagne_prelevement ») et les gestes ouverts au compte ; null sinon. */
export async function campagneDeLaDemarche(sql: Sql, c: Compte, e: EtatDemarche): Promise<EtatCampagne | null> {
  if (e.type.effet !== "campagne_prelevement") return null;
  const f = e.fiche;
  const [prelevements, type] = await Promise.all([lirePrelevements(sql, e.dossierId), typeAnalyseEnVigueur(sql)]);
  const saisie = tientEtape(c, f) && etapeAttend(f, DECL.confies);
  const s = tientEtape(c, f) ? suiteDe(f, DECL.confies) : null;
  return {
    prelevements: prelevements.map(({ confie: _, ...p }) => p),
    saisie,
    terminer: s ? { libelle: s.libelle, etape: s.etape, bloque: prelevementsTermines(prelevements) } : null,
    typeAnalyse: type?.libelle ?? null,
    essaisParDefaut: ESSAIS_PAR_DEFAUT,
    nonConformes: prelevements.filter((p) => !p.retire && p.analyse?.resultat === "non_conforme").length,
  };
}

// ── Gestes : campagne ───────────────────────────────────────────────────

async function campagneEnSaisie(ctx: Contexte, numero: string): Promise<EtatDemarche> {
  const e = await etatDemarche(ctx.sql, ctx.compte, numero);
  if (e.type.effet !== "campagne_prelevement" || !tientEtape(ctx.compte, e.fiche)) throw new Introuvable();
  if (!etapeAttend(e.fiche, DECL.confies)) throw new ErreurMetier("Le circuit n'attend pas de prélèvement à cette étape de la campagne.");
  return e;
}

/** Inscrit un prélèvement ; le numéro d'AMM déclaré est rapproché du référentiel. */
export async function ajouterPrelevement(ctx: Contexte, numero: string, brut: Record<string, unknown>): Promise<string> {
  const e = await campagneEnSaisie(ctx, numero);
  const r = controlerPrelevement(brut, ctx.jour);
  if (!r.ok) throw new ErreurMetier(r.erreur);
  const v = r.valeurs;
  return ctx.sql.begin(async (tx) => {
    await tx`select 1 from dossier where id = ${e.dossierId} for update`;
    let ammId: string | null = null;
    if (v.amm_numero) {
      const [a] = await tx<{ id: string }[]>`select id from autorisation where type = 'amm' and upper(numero) = upper(${v.amm_numero})`;
      if (!a) throw new ErreurMetier(`AMM ${v.amm_numero} introuvable au référentiel : vérifiez le numéro, ou laissez le champ vide.`);
      ammId = a.id;
    }
    if (v.etablissement_id) {
      const [x] = await tx`select 1 from etablissement where id = ${v.etablissement_id}`;
      if (!x) throw new ErreurMetier("Établissement introuvable : rechargez la page.");
    }
    const [n] = await tx<{ rang: number }[]>`select coalesce(max(rang), 0) + 1 as rang from prelevement where dossier_id = ${e.dossierId}`;
    const rang = n!.rang;
    await tx`
      insert into prelevement (dossier_id, rang, designation, autorisation_id, lot, peremption, etablissement_id, lieu, departement,
                               quantite, preleve_le, scelle, observation, cree_par)
      values (${e.dossierId}, ${rang}, ${v.designation}, ${ammId}, ${v.lot}, ${v.peremption}, ${v.etablissement_id}, ${v.lieu},
              ${v.departement}, ${v.quantite}, ${v.preleve_le}, ${v.scelle}, ${v.observation}, ${ctx.compte.id})`;
    const code = codePrelevement(rang);
    await journaliser(tx, trace(ctx, e.dossierId, { operation: "prelevement", numero: e.numero, prelevement: code, lot: v.lot, amm: v.amm_numero }));
    return code;
  });
}

/** Retire un prélèvement saisi par erreur, tant qu'il n'est pas confié au laboratoire. */
export async function retirerPrelevement(ctx: Contexte, numero: string, prelevementId: string): Promise<void> {
  const e = await campagneEnSaisie(ctx, numero);
  await ctx.sql.begin(async (tx) => {
    const [p] = await tx<{ rang: number; analyse_id: string | null; retire_le: Date | null }[]>`
      select rang, analyse_id, retire_le from prelevement where id = ${prelevementId} and dossier_id = ${e.dossierId} for update`;
    if (!p) throw new Introuvable();
    if (p.retire_le) throw new ErreurMetier("Ce prélèvement est déjà retiré : rechargez la page.");
    if (p.analyse_id) throw new ErreurMetier("Ce prélèvement est confié au laboratoire : il ne se retire plus.");
    await tx`update prelevement set retire_le = now(), retire_par = ${ctx.compte.id} where id = ${prelevementId}`;
    await journaliser(tx, trace(ctx, e.dossierId, { operation: "prelevement_retire", numero: e.numero, prelevement: codePrelevement(p.rang) }));
  });
}

/** Confie un prélèvement au laboratoire : une demande d'analyse s'ouvre d'office, rattachée à la campagne. */
export async function confierPrelevement(ctx: Contexte, numero: string, prelevementId: string, brut: Record<string, unknown>): Promise<string> {
  const e = await campagneEnSaisie(ctx, numero);
  const r = schemaEssais.safeParse(brut);
  if (!r.success) throw new ErreurMetier(r.error.issues[0]?.message ?? "Essais demandés : à préciser.");
  return ctx.sql.begin(async (tx) => {
    const [p] = await tx<{ rang: number; designation: string; lot: string; quantite: number; analyse_id: string | null; retire_le: Date | null; produit_id: string | null }[]>`
      select p.rang, p.designation, p.lot, p.quantite, p.analyse_id, p.retire_le, am.produit_id
      from prelevement p left join autorisation am on am.id = p.autorisation_id
      where p.id = ${prelevementId} and p.dossier_id = ${e.dossierId} for update of p`;
    if (!p || p.retire_le) throw new Introuvable();
    if (p.analyse_id) throw new ErreurMetier("Ce prélèvement est déjà confié au laboratoire : rechargez la page.");
    const type = await typeAnalyseEnVigueur(tx);
    if (!type) throw new ErreurMetier("Aucun type de démarche « analyse » au laboratoire dans les réglages des démarches : l'administrateur doit en publier un.");
    const code = codePrelevement(p.rang);
    const o = await ouvrirDemarcheTx(
      tx as Tx,
      ctx,
      {
        typeCode: type.code,
        produitId: p.produit_id,
        precision: `${code} · ${p.designation} · lot ${p.lot}`.slice(0, 200),
        formulaire: { origine: e.numero, echantillons: String(p.quantite), lot: p.lot, essais: r.data.essais },
      },
      { analyse: { origineId: e.dossierId, designation: p.designation, lot: p.lot } },
    );
    const [a] = await tx<{ id: string }[]>`select id from analyse_laboratoire where dossier_id = ${o.dossierId}`;
    await tx`update prelevement set analyse_id = ${a!.id} where id = ${prelevementId}`;
    await journaliser(tx, [
      ...o.evenements,
      trace(ctx, e.dossierId, { operation: "prelevement_confie", numero: e.numero, prelevement: code, analyse: o.numero }),
    ]);
    return o.numero;
  });
}

/** Clôt les prélèvements : chacun est confié au laboratoire ; la campagne franchit la suite. */
export async function terminerPrelevements(ctx: Contexte, numero: string, etapeLue?: string): Promise<void> {
  const e = await campagneEnSaisie(ctx, numero);
  const s = suiteDe(e.fiche, DECL.confies);
  if (!s) throw new ErreurMetier("Le circuit de cette campagne ne prévoit pas de clore les prélèvements à cette étape.");
  await ctx.sql.begin(async (tx) => {
    await tx`select 1 from dossier where id = ${e.dossierId} for update`;
    const prelevements = await lirePrelevements(tx, e.dossierId);
    const bloque = prelevementsTermines(prelevements);
    if (bloque) throw new ErreurMetier(bloque);
    const t = await franchirTx(tx as Tx, {
      dossierId: e.dossierId,
      action: s.action,
      declencheur: DECL.confies,
      compteId: ctx.compte.id,
      jour: ctx.jour,
      adresseIp: ctx.adresseIp,
      etapeLue,
      autoriser: ({ etape, ouverte }) => peutAgirSurEtape(ctx.compte, e.fiche.portee, etape, ouverte),
    });
    // Des résultats déjà tous rendus : la campagne passe aussitôt aux conclusions.
    const rendues = analysesRendues(prelevements.map((p) => ({ retire: p.retire, etat: p.analyse?.etat ?? null })));
    const suite = rendues ? await franchirSiAttendu(tx as Tx, ctx, e.dossierId, DECL.rendues, () => true) : [];
    await journaliser(tx, [
      trace(ctx, e.dossierId, { operation: "prelevements_termines", numero: e.numero, prelevements: prelevements.filter((p) => !p.retire).length }),
      ...t.evenements,
      ...suite,
    ]);
  });
}

/**
 * Après un résultat rendu (ou une analyse impossible) : si la campagne
 * d'origine attend les résultats et que chaque prélèvement a le sien, elle
 * franchit « analyses_rendues ». SIRI franchit au rythme du travail du
 * laboratoire : le contrôle des droits est celui du geste qui l'a provoqué.
 */
async function avancerCampagne(tx: Tx, ctx: Contexte, origineId: string | null): Promise<Evenement[]> {
  if (!origineId) return [];
  const [x] = await tx`select 1 from prelevement where dossier_id = ${origineId} limit 1`;
  if (!x) return [];
  await tx`select 1 from dossier where id = ${origineId} for update`;
  const prelevements = await lirePrelevements(tx, origineId);
  if (!analysesRendues(prelevements.map((p) => ({ retire: p.retire, etat: p.analyse?.etat ?? null })))) return [];
  return franchirSiAttendu(tx, ctx, origineId, DECL.rendues, () => true);
}

// ── Gestes : analyse (agence) ───────────────────────────────────────────

async function analyseDuLaboratoire(ctx: Contexte, numero: string): Promise<{ e: EtatDemarche; a: LigneAnalyse }> {
  const e = await etatDemarche(ctx.sql, ctx.compte, numero);
  if (e.type.effet !== "analyse" || !tientEtape(ctx.compte, e.fiche)) throw new Introuvable();
  const r = await lireAnalyse(ctx.sql, e.dossierId, ctx.jour);
  if (!r) throw new Introuvable();
  if (r.ligne.rendu_le) throw new ErreurMetier("Le résultat de cette analyse est rendu : elle ne change plus.");
  return { e, a: r.ligne };
}

async function verrouAnalyse(tx: Tx, id: string): Promise<LigneAnalyse> {
  await tx`select 1 from analyse_laboratoire where id = ${id} for update`;
  const [a] = await tx<LigneAnalyse[]>`select ${tx.unsafe(SELECT_ANALYSE)} from ${tx.unsafe(FROM_ANALYSE)} where a.id = ${id}`;
  if (!a) throw new Introuvable();
  return a;
}

/** Range les échantillons (échantillothèque) : l'emplacement se tient à jour jusqu'au résultat rendu. */
export async function rangerEchantillons(ctx: Contexte, numero: string, brut: Record<string, unknown>): Promise<void> {
  const { e, a } = await analyseDuLaboratoire(ctx, numero);
  const r = schemaEmplacement.safeParse(brut);
  if (!r.success) throw new ErreurMetier(r.error.issues[0]?.message ?? "Emplacement : à préciser.");
  await ctx.sql.begin(async (tx) => {
    const x = await verrouAnalyse(tx as Tx, a.id);
    if (x.rendu_le) throw new ErreurMetier("Le résultat de cette analyse vient d'être rendu : rechargez la page.");
    await tx`update analyse_laboratoire set emplacement = ${r.data.emplacement} where id = ${a.id}`;
    await journaliser(tx, trace(ctx, e.dossierId, { operation: "echantillons_ranges", numero: e.numero, emplacement: r.data.emplacement, avant: x.emplacement }));
  });
}

/** Confie l'analyse à un laboratoire partenaire ; ses représentants au portail sont prévenus. */
export async function confierAnalyse(ctx: Contexte, numero: string, brut: Record<string, unknown>): Promise<void> {
  const { e, a } = await analyseDuLaboratoire(ctx, numero);
  if (!etapeAttend(e.fiche, DECL.inscrit)) throw new ErreurMetier("Le circuit ne prévoit pas de confier l'analyse à cette étape.");
  const r = controlerConfier(brut, ctx.jour);
  if (!r.ok) throw new ErreurMetier(r.erreur);
  await ctx.sql.begin(async (tx) => {
    const x = await verrouAnalyse(tx as Tx, a.id);
    if (x.laboratoire_id) throw new ErreurMetier("Cette analyse est déjà confiée : rechargez la page.");
    if (x.resultat) throw new ErreurMetier("Le résultat de cette analyse est inscrit : elle ne se confie plus.");
    const [labo] = await tx<{ id: string; nom: string }[]>`
      select id, coalesce(sigle, raison_sociale) as nom from organisation
      where id = ${r.valeurs.laboratoire_id} and actif and types && array['laboratoire', 'partenaire']::text[]`;
    if (!labo) throw new ErreurMetier("Choisir un laboratoire partenaire du référentiel (organisation de type laboratoire ou partenaire).");
    await tx`
      update analyse_laboratoire set laboratoire_id = ${labo.id}, confiee_le = ${ctx.jour}, reponse_attendue = ${r.valeurs.reponse_attendue},
             confiee_par = ${ctx.compte.id}
      where id = ${a.id}`;
    const representants = await tx<{ compte_id: string }[]>`
      select distinct compte_id from representation where organisation_id = ${labo.id} and debut <= now() and (fin is null or fin > now())`;
    await prevenir(
      tx as Tx,
      representants.map((x) => x.compte_id),
      ctx.compte.id,
      null,
      lienAnalysePortail(e.numero),
      `Demande d'analyse ${e.numero} : ${x.designation}${x.lot ? `, lot ${x.lot}` : ""}`,
    );
    await journaliser(
      tx,
      trace(ctx, e.dossierId, { operation: "analyse_confiee", numero: e.numero, laboratoire: labo.id, reponse_attendue: r.valeurs.reponse_attendue, prevenus: representants.length }),
    );
  });
}

/** Inscrit le résultat d'une analyse faite au laboratoire de l'agence. */
export async function inscrireResultat(ctx: Contexte, numero: string, brut: Record<string, unknown>, etapeLue?: string): Promise<void> {
  const { e, a } = await analyseDuLaboratoire(ctx, numero);
  if (a.laboratoire_id) throw new ErreurMetier("Cette analyse est confiée à un laboratoire partenaire : c'est lui qui répond.");
  if (!etapeAttend(e.fiche, DECL.inscrit)) throw new ErreurMetier("Le circuit n'attend pas de résultat à cette étape.");
  const r = controlerResultat(brut, { partenaire: false, certificatJoint: false });
  if (!r.ok) throw new ErreurMetier(r.erreur);
  await ctx.sql.begin(async (tx) => {
    const ev = await inscrireTx(tx as Tx, ctx, a.id, r.valeurs, etapeLue, ({ etape, ouverte }) => peutAgirSurEtape(ctx.compte, e.fiche.portee, etape, ouverte));
    await journaliser(tx, ev);
  });
}

async function inscrireTx(
  tx: Tx,
  ctx: Contexte,
  analyseId: string,
  v: { resultat: Resultat; conclusion: string },
  etapeLue: string | undefined,
  autoriser: Parameters<typeof franchirTx>[1]["autoriser"],
): Promise<Evenement[]> {
  const x = await verrouAnalyse(tx, analyseId);
  if (x.resultat) throw new ErreurMetier("Un résultat est déjà inscrit pour cette analyse : rechargez la page.");
  if (x.statut !== "en_cours") throw new ErreurMetier("Cette demande d'analyse est close.");
  const impossible = v.resultat === "impossible";
  await tx`
    update analyse_laboratoire set resultat = ${v.resultat}, conclusion = ${v.conclusion}, resultat_le = now(), resultat_par = ${ctx.compte.id},
           rendu_le = ${impossible ? tx`now()` : null}, rendu_par = ${impossible ? ctx.compte.id : null}
    where id = ${analyseId}`;
  const franchi = await franchirSiAttendu(tx, ctx, x.dossier_id, impossible ? DECL.impossible : DECL.inscrit, autoriser, etapeLue);
  const campagne = impossible ? await avancerCampagne(tx, ctx, x.origine_id) : [];
  return [
    trace(ctx, x.dossier_id, { operation: "resultat", numero: x.numero, resultat: v.resultat, partenaire: ctx.compte.espace === "usagers" }),
    ...franchi,
    ...campagne,
  ];
}

/** Valide le résultat et le rend au dossier d'origine ; la campagne avance si c'était le dernier. */
export async function rendreResultat(ctx: Contexte, numero: string, etapeLue?: string): Promise<void> {
  const { e, a } = await analyseDuLaboratoire(ctx, numero);
  if (!a.resultat) throw new ErreurMetier("Aucun résultat à rendre : inscrivez-le d'abord.");
  if (!etapeAttend(e.fiche, DECL.rendu)) throw new ErreurMetier("Le circuit n'attend pas la validation du résultat à cette étape.");
  await ctx.sql.begin(async (tx) => {
    const x = await verrouAnalyse(tx as Tx, a.id);
    if (x.rendu_le) throw new ErreurMetier("Ce résultat vient d'être rendu : rechargez la page.");
    await tx`update analyse_laboratoire set rendu_le = now(), rendu_par = ${ctx.compte.id} where id = ${a.id}`;
    const franchi = await franchirSiAttendu(tx as Tx, ctx, e.dossierId, DECL.rendu, ({ etape, ouverte }) => peutAgirSurEtape(ctx.compte, e.fiche.portee, etape, ouverte), etapeLue);
    const campagne = await avancerCampagne(tx as Tx, ctx, x.origine_id);
    // Libération d'un lot (#6e) : le dossier d'origine suit le résultat, si son circuit l'attend.
    const origine =
      x.origine_id && (x.resultat === "conforme" || x.resultat === "non_conforme")
        ? await franchirSiAttendu(tx as Tx, ctx, x.origine_id, x.resultat === "conforme" ? DECL.conforme : DECL.nonConforme, () => true)
        : [];
    if (x.origine_id) {
      await prevenir(tx as Tx, [x.cree_par], ctx.compte.id, x.origine_id, null, `Résultat d'analyse rendu (${e.numero}) : ${x.designation}`);
    }
    await journaliser(tx, [trace(ctx, e.dossierId, { operation: "resultat_rendu", numero: e.numero, resultat: x.resultat }), ...franchi, ...campagne, ...origine]);
  });
}

// ── Libération d'un lot : l'analyse demandée au laboratoire (#6e) ──────

export type AnalyseLot = { numero: string; etat: EtatAnalyse; resultat: Resultat | null; rendue: boolean };
export type EtatLotDossier = {
  analyses: AnalyseLot[];
  /** Le compte peut demander l'analyse du lot maintenant (il tient l'étape, aucune analyse n'est attendue). */
  demander: boolean;
  /** Une analyse est attendue : le résultat rendu fera avancer le dossier. */
  attendue: boolean;
};

const attendueDe = (l: readonly AnalyseLot[]) => l.some((a) => !a.rendue && a.resultat !== "impossible");

async function analysesDuLot(sql: Executeur, dossierId: string, jour: string): Promise<AnalyseLot[]> {
  const l = await sql<LigneAnalyse[]>`
    select ${sql.unsafe(SELECT_ANALYSE)} from ${sql.unsafe(FROM_ANALYSE)}
    where a.origine_id = ${dossierId} and d.statut <> 'abandonne'
    order by a.cree_le`;
  return l.map((a) => ({ numero: a.numero, etat: versAnalyse(a, jour, null, null).etat, resultat: a.resultat, rendue: a.rendu_le !== null }));
}

/** Les analyses d'un lot à libérer (effet « liberation_lot ») et le geste ouvert au compte ; null sinon. */
export async function lotDeLaDemarche(sql: Sql, c: Compte, e: EtatDemarche, jour: string): Promise<EtatLotDossier | null> {
  if (e.type.effet !== "liberation_lot" || c.espace !== "agents") return null;
  const analyses = await analysesDuLot(sql, e.dossierId, jour);
  const attendue = attendueDe(analyses);
  const f = e.fiche;
  const demander = !attendue && tientEtape(c, f) && f.definition.transitions.some((t) => t.declencheur === DECL.conforme) && etapeAttend(f, DECL.conforme);
  return { analyses, demander, attendue };
}

/**
 * Demande l'analyse d'un lot à libérer : une demande d'analyse s'ouvre
 * d'office au laboratoire, rattachée au dossier ; son résultat rendu fait
 * avancer le dossier (« analyse_conforme » ou « analyse_non_conforme »).
 * Réservé à qui tient l'étape où le circuit attend l'analyse.
 */
export async function demanderAnalyseLot(ctx: Contexte, numero: string, brut: Record<string, unknown>): Promise<string> {
  const e = await etatDemarche(ctx.sql, ctx.compte, numero);
  const l = await lotDeLaDemarche(ctx.sql, ctx.compte, e, ctx.jour);
  if (!l) throw new Introuvable();
  if (l.attendue) throw new ErreurMetier("Une analyse de ce lot est déjà demandée : attendre son résultat.");
  if (!l.demander) throw new ErreurMetier("Le circuit n'attend pas l'analyse du lot à cette étape, ou vous ne tenez pas l'étape.");
  const r = schemaEssais.safeParse(brut);
  if (!r.success) throw new ErreurMetier(r.error.issues[0]?.message ?? "Essais demandés : à préciser.");
  const n = Number(brut.echantillons ?? 1);
  if (!Number.isInteger(n) || n < 1 || n > 1000) throw new ErreurMetier("Échantillons : un nombre entier, de 1 à 1 000.");
  const lot = String(e.formulaire.lot ?? "").trim().slice(0, 60) || null;
  const designation = e.produit?.nom ?? e.fiche.objet;
  return ctx.sql.begin(async (tx) => {
    await tx`select 1 from dossier where id = ${e.dossierId} for update`;
    if (attendueDe(await analysesDuLot(tx as Tx, e.dossierId, ctx.jour))) throw new ErreurMetier("Une analyse de ce lot vient d'être demandée : rechargez la page.");
    const type = await typeAnalyseEnVigueur(tx);
    if (!type) throw new ErreurMetier("Aucun type de démarche « analyse » au laboratoire dans les réglages des démarches : l'administrateur doit en publier un.");
    const o = await ouvrirDemarcheTx(
      tx as Tx,
      ctx,
      {
        typeCode: type.code,
        produitId: e.produit?.id ?? null,
        precision: `${lot ? `Lot ${lot} · ` : ""}${designation}`.slice(0, 200),
        formulaire: { origine: e.numero, echantillons: String(n), ...(lot ? { lot } : {}), essais: r.data.essais },
      },
      { analyse: { origineId: e.dossierId, designation, lot } },
    );
    await journaliser(tx, [...o.evenements, trace(ctx, e.dossierId, { operation: "analyse_demandee", numero: e.numero, analyse: o.numero, lot })]);
    return o.numero;
  });
}

// ── Portail du laboratoire partenaire ──────────────────────────────────

export type AnalyseRecue = {
  numero: string;
  laboratoire: string;
  designation: string;
  lot: string | null;
  echantillons: number;
  essais: string;
  confieeLe: string;
  reponseAttendue: string | null;
  enRetard: boolean;
  resultat: Resultat | null;
  conclusion: string | null;
  resultatLe: Date | null;
  /** Le compte peut encore répondre. */
  repondre: boolean;
  certificats: number;
  pieces: Piece[];
  peutDeposer: boolean;
};

type LigneRecue = LigneAnalyse & { rep_compte: string; rep_debut: Date; rep_fin: Date | null };

async function recues(sql: Executeur, c: Compte, numero?: string): Promise<LigneRecue[]> {
  if (c.espace !== "usagers") return [];
  const l = await sql<LigneRecue[]>`
    select ${sql.unsafe(SELECT_ANALYSE)}, rp.compte_id as rep_compte, rp.debut as rep_debut, rp.fin as rep_fin
    from ${sql.unsafe(FROM_ANALYSE)}
    join lateral (
      select compte_id, debut, fin from representation
      where organisation_id = a.laboratoire_id and compte_id = ${c.id} and debut <= now() and (fin is null or fin > now())
      order by debut limit 1
    ) rp on true
    where a.laboratoire_id is not null ${numero ? sql`and d.numero = ${numero}` : sql``}
    order by a.confiee_le desc, d.numero desc
    limit 500`;
  const maintenant = new Date();
  return l.filter((x) => peutRepondrePourLaboratoire(c, { compte_id: x.rep_compte, debut: x.rep_debut, fin: x.rep_fin }, maintenant));
}

function versRecue(a: LigneRecue, jour: string, certificats: number, pieces: Piece[] = [], peutDeposer = false): AnalyseRecue {
  return {
    numero: a.numero,
    laboratoire: a.labo_nom ?? "",
    designation: a.designation,
    lot: a.lot,
    echantillons: a.echantillons,
    essais: a.essais,
    confieeLe: a.confiee_le ?? "",
    reponseAttendue: a.reponse_attendue,
    enRetard: reponseEnRetard(a, jour),
    resultat: a.resultat,
    conclusion: a.conclusion,
    resultatLe: a.resultat_le,
    repondre: !a.resultat && a.statut === "en_cours",
    certificats,
    pieces,
    peutDeposer,
  };
}

/** Les demandes d'analyse confiées aux laboratoires que le compte représente. */
export async function analysesRecues(sql: Sql, c: Compte, jour: string): Promise<AnalyseRecue[]> {
  const l = await recues(sql, c);
  return l.map((a) => versRecue(a, jour, 0));
}

/** Une demande d'analyse reçue ; introuvable pour qui ne représente pas son laboratoire. */
export async function analyseRecue(sql: Sql, c: Compte, numero: string, jour: string): Promise<AnalyseRecue> {
  const [a] = await recues(sql, c, numero);
  if (!a) throw new Introuvable();
  const objet = await objetDe(sql, c, a.id);
  const [n, pieces] = await Promise.all([piecesDuPartenaire(sql, a.id), piecesDe(sql, c, objet)]);
  return versRecue(a, jour, n, pieces, objet.depose(c));
}

/**
 * Pour le menu du portail : le compte représente-t-il un laboratoire
 * partenaire, et combien de demandes d'analyse attendent sa réponse.
 */
export async function resumeAnalysesPortail(sql: Sql, c: Compte): Promise<{ acces: boolean; aFaire: number }> {
  if (c.espace !== "usagers") return { acces: false, aFaire: 0 };
  const [r] = await sql<{ labos: number; a_faire: number }[]>`
    with labos as (
      select o.id from representation rp join organisation o on o.id = rp.organisation_id
      where rp.compte_id = ${c.id} and rp.debut <= now() and (rp.fin is null or rp.fin > now())
        and o.types && array['laboratoire', 'partenaire']::text[])
    select (select count(*) from labos)::int as labos,
      (select count(*) from analyse_laboratoire a join dossier d on d.id = a.dossier_id
        where a.laboratoire_id in (select id from labos) and a.resultat is null and d.statut = 'en_cours')::int as a_faire`;
  return { acces: (r?.labos ?? 0) > 0, aFaire: r?.a_faire ?? 0 };
}

/** Le laboratoire partenaire répond : résultat, conclusion, certificat joint (sauf analyse impossible). */
export async function repondreAnalyse(ctx: Contexte, numero: string, brut: Record<string, unknown>): Promise<void> {
  const [a] = await recues(ctx.sql, ctx.compte, numero);
  if (!a) throw new Introuvable();
  if (a.resultat) throw new ErreurMetier("Votre réponse est déjà enregistrée.");
  if (a.statut !== "en_cours") throw new ErreurMetier("Cette demande d'analyse est close.");
  const r = controlerResultat(brut, { partenaire: true, certificatJoint: (await piecesDuPartenaire(ctx.sql, a.id)) > 0 });
  if (!r.ok) throw new ErreurMetier(r.erreur);
  await ctx.sql.begin(async (tx) => {
    // Le contrôle du droit est fait (représentation en cours du laboratoire à qui
    // l'analyse est confiée) ; SIRI franchit la suite au rythme de sa réponse.
    const [o] = await tx<{ attribue_a: string | null }[]>`
      select e.attribue_a from etape_dossier e where e.dossier_id = ${a.dossier_id} and e.sortie_le is null order by e.entree_le desc limit 1`;
    const ev = await inscrireTx(tx as Tx, ctx, a.id, r.valeurs, undefined, () => true);
    await prevenir(tx as Tx, [a.confiee_par, o?.attribue_a ?? null], ctx.compte.id, a.dossier_id, null, `Réponse du laboratoire ${a.labo_nom ?? ""} : ${numero}`);
    await journaliser(tx, ev);
  });
}

// ── Échantillothèque ────────────────────────────────────────────────────

export type LigneEchantillotheque = {
  source: "analyse" | "homologation";
  numero: string;
  designation: string;
  lot: string | null;
  emplacement: string | null;
  origine: string | null;
  recuLe: string | null;
  etat: string;
  ton: "ok" | "crit" | "warn" | "info" | "neutre";
};

/** Échantillons tenus par l'agence : demandes d'analyse et échantillons reçus à l'homologation. */
export async function echantillotheque(sql: Sql, c: Compte): Promise<LigneEchantillotheque[] | null> {
  if (!peutVoirFonction(c, "lt")) return null;
  const [analyses, homologation] = await Promise.all([
    sql<{ numero: string; designation: string; lot: string | null; emplacement: string | null; origine: string | null; recu: string;
      laboratoire_id: string | null; resultat: Resultat | null; rendu_le: Date | null; labo: string | null }[]>`
      select d.numero, a.designation, a.lot, a.emplacement, o.numero as origine, to_char(a.cree_le at time zone 'UTC', 'YYYY-MM-DD') as recu,
             a.laboratoire_id, a.resultat, a.rendu_le, coalesce(g.sigle, g.raison_sociale) as labo
      from analyse_laboratoire a
      join dossier d on d.id = a.dossier_id
      left join dossier o on o.id = a.origine_id
      left join organisation g on g.id = a.laboratoire_id
      order by a.cree_le desc limit 300`,
    peut(c, "dossiers.lire_tous") || peut(c, "laboratoire.lire") || peut(c, "laboratoire.ouvrir")
      ? sql<{ numero: string; objet: string; lots: string; emplacement: string | null; recu_le: string; conforme: boolean }[]>`
          select d.numero, d.objet, e.lots, e.emplacement, e.recu_le, e.conforme
          from echantillon_homologation e join dossier d on d.id = e.dossier_id
          where e.recu_le is not null order by e.recu_le desc limit 300`
      : Promise.resolve([]),
  ]);
  const TONS = { a_faire: "info", confiee: "warn", a_valider: "warn", rendue: "ok", impossible: "neutre" } as const;
  return [
    ...analyses.map((a): LigneEchantillotheque => {
      const etat = etatAnalyse(a);
      const resultat = a.rendu_le && a.resultat && a.resultat !== "impossible" ? (a.resultat === "conforme" ? "Conforme" : "Non conforme") : null;
      return {
        source: "analyse",
        numero: a.numero,
        designation: a.designation,
        lot: a.lot,
        emplacement: a.emplacement,
        origine: a.origine,
        recuLe: a.recu,
        etat: resultat ?? (etat === "confiee" ? `Confiée : ${a.labo ?? ""}` : LIBELLES_ETAT[etat]),
        ton: resultat ? (a.resultat === "conforme" ? "ok" : "crit") : TONS[etat],
      };
    }),
    ...homologation.map((h): LigneEchantillotheque => ({
      source: "homologation",
      numero: h.numero,
      designation: h.objet,
      lot: h.lots,
      emplacement: h.emplacement,
      origine: h.numero,
      recuLe: h.recu_le,
      etat: h.conforme ? "Reçus, conformes" : "Reçus, non conformes",
      ton: h.conforme ? "ok" : "crit",
    })),
  ];
}

const LIBELLES_ETAT: Record<EtatAnalyse, string> = {
  a_faire: "À analyser",
  confiee: "Confiée",
  a_valider: "Résultat à valider",
  rendue: "Résultat rendu",
  impossible: "Analyse impossible",
};

// ── Retrait de lot : une alerte qualité préremplie ─────────────────────

/**
 * Ce qu'un prélèvement non conforme, au résultat rendu, propose à la
 * rédaction d'une alerte qualité (retrait de lot) : produit, lot, constat,
 * origine. Null pour qui ne lit pas la campagne ou si le résultat n'est pas
 * un non-conforme rendu.
 */
export async function prelevementPourAlerte(
  sql: Sql,
  c: Compte,
  campagne: string,
  code: string,
): Promise<{ designation: string; produitId: string | null; lot: string; description: string; precision: string } | null> {
  const m = /^P-(\d{1,3})$/.exec(code);
  if (!m) return null;
  const f = await chargerFiche(sql, campagne);
  if (!f || f.fonction !== "mc") return null;
  try {
    await etatDemarche(sql, c, campagne);
  } catch {
    return null;
  }
  const [p] = await sql<{ designation: string; produit_id: string | null; lot: string; conclusion: string; analyse: string }[]>`
    select p.designation, am.produit_id, p.lot, a.conclusion, d.numero as analyse
    from prelevement p
    join analyse_laboratoire a on a.id = p.analyse_id and a.resultat = 'non_conforme' and a.rendu_le is not null
    join dossier d on d.id = a.dossier_id
    left join autorisation am on am.id = p.autorisation_id
    where p.dossier_id = ${f.id} and p.rang = ${Number(m[1])}`;
  if (!p) return null;
  return {
    designation: p.designation,
    produitId: p.produit_id,
    lot: p.lot,
    description: p.conclusion,
    precision: `Campagne ${campagne}, prélèvement ${code}, analyse ${p.analyse}`.slice(0, 300),
  };
}
