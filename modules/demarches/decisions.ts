import "server-only";
import type postgres from "postgres";
import { peutAgirSurEtape, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser, type Evenement } from "@/lib/journal";
import { franchirTx } from "@/modules/circuits/moteur";
import {
  controlerDecision,
  etatLigne,
  NATURES_TEXTE,
  schemaLigne,
  terme,
  valeursProposees,
  type DecisionArretee,
  type EtatAmm,
  type ValeursDecision,
} from "@/modules/demarches/decision-regles";
import { etatDemarche, type Contexte, type EtatDemarche } from "@/modules/demarches/demarches";
import { acteDuType, DECLENCHEUR_DECISION, effetApplique, LIBELLES_PARTIE, partiesExigees, type EffetApplique, type Partie } from "@/modules/demarches/regles";
import { chargerFiche, ouverteDe, type Fiche } from "@/modules/dossiers/fiche";
import { numeroAutorisation } from "@/modules/homologation/actes-regles";

// Décision favorable d'une démarche (lot 6, #6b ; LI) : l'agent qui tient
// l'étape où le circuit attend la décision (suite qui suit le déclencheur
// « decision_accordee ») arrête ce qui est délivré, prérempli depuis le
// formulaire du demandeur, et délivre. Dans la même transaction : le
// référentiel change (établissement inscrit, transféré, fermé ; licence,
// agrément ou autorisation d'importation délivrés ; autorisations
// remplacées retirées), la décision s'inscrit une fois, l'histoire des
// autorisations s'écrit, le circuit franchit la suite, le journal en dernier.
//
// Autorisation d'importation : le demandeur déclare ses produits avant le
// dépôt ; chaque ligne est rapprochée d'une AMM du référentiel, et l'agent
// retient ou écarte chaque ligne en délivrant.
//
// Essais cliniques (#6d) : l'autorisation, ordinaire ou en urgence, inscrit
// l'essai au registre ; une modification substantielle ou le rapport final
// (essai terminé et archivé) s'inscrivent dans son histoire. Libération de
// lots (#6e) : le certificat s'inscrit, une fois par lot, et pas contre une
// analyse non conforme ou attendue. Système réglementaire (#6f) : le texte
// s'inscrit au répertoire, et abroge au besoin un texte en vigueur.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export type LigneImport = {
  id: string;
  rang: number;
  designation: string;
  ammNumero: string | null;
  quantite: string;
  amm: { produit: string | null; titulaire: string | null } | null;
  etat: EtatAmm;
  libelle: string;
  conforme: boolean;
  retenue: boolean | null;
  motifEcart: string | null;
};

export type DecisionPrise = {
  le: string;
  par: string;
  effet: EffetApplique;
  autorisation: { numero: string; libelle: string; expireLe: string | null } | null;
  etablissement: { id: string; nom: string } | null;
  details: Record<string, unknown>;
};

export type Choix = { code: string; libelle: string };

export type AnalyseDuLot = { numero: string; resultat: "conforme" | "non_conforme" | "impossible" | null; rendue: boolean };

export type EtatDecision = {
  effet: EffetApplique;
  acte: ReturnType<typeof acteDuType>;
  prise: DecisionPrise | null;
  /** Le compte peut délivrer maintenant : la suite que le geste fait franchir et les valeurs proposées. */
  possible: { action: string; libelle: string; etape: string; valeurs: ValeursDecision } | null;
  /** Produits à importer (autorisation d'importation), sinon null. */
  lignes: LigneImport[] | null;
  /** Ce que l'agent choisit : essai en cours du promoteur (modification, rapport final), texte abrogé. */
  choix: { essais: Choix[]; textes: Choix[] };
  /** Analyses demandées au laboratoire pour ce lot (libération), sinon null. */
  analyses: AnalyseDuLot[] | null;
};

// ── Lecture ─────────────────────────────────────────────────────────────

async function lireLignes(sql: Executeur, dossierId: string, jour: string): Promise<LigneImport[]> {
  const lignes = await sql<{
    id: string; rang: number; designation: string; amm_numero: string | null; quantite: string;
    retenue: boolean | null; motif_ecart: string | null;
    amm_statut: string | null; amm_expire_le: string | null; produit: string | null; titulaire: string | null;
  }[]>`
    select l.id, l.rang, l.designation, l.amm_numero, l.quantite, l.retenue, l.motif_ecart,
           a.statut as amm_statut, a.expire_le as amm_expire_le, p.nom as produit, coalesce(o.sigle, o.raison_sociale) as titulaire
    from ligne_importation l
    left join autorisation a on a.id = l.amm_id
    left join produit p on p.id = a.produit_id
    left join organisation o on o.id = a.organisation_id
    where l.dossier_id = ${dossierId}
    order by l.rang`;
  return lignes.map((l) => {
    const amm = l.amm_statut ? { statut: l.amm_statut, expire_le: l.amm_expire_le } : null;
    const e = etatLigne(l, amm, jour);
    return {
      id: l.id,
      rang: l.rang,
      designation: l.designation,
      ammNumero: l.amm_numero,
      quantite: l.quantite,
      amm: amm ? { produit: l.produit, titulaire: l.titulaire } : null,
      ...e,
      retenue: l.retenue,
      motifEcart: l.motif_ecart,
    };
  });
}

async function lirePrise(sql: Executeur, dossierId: string): Promise<DecisionPrise | null> {
  const [d] = await sql<{
    le: string; effet: string; details: Record<string, unknown>; par_nom: string; par_prenom: string | null;
    numero: string | null; libelle: string | null; expire_le: string | null; etab_id: string | null; etab_nom: string | null;
  }[]>`
    select d.le, d.effet, d.details, c.nom as par_nom, c.prenom as par_prenom,
           a.numero, a.libelle, a.expire_le, e.id as etab_id, e.nom as etab_nom
    from decision_demarche d
    join compte c on c.id = d.cree_par
    left join autorisation a on a.id = d.autorisation_id
    left join etablissement e on e.id = d.etablissement_id
    where d.dossier_id = ${dossierId}`;
  if (!d || !effetApplique(d.effet as never)) return null;
  return {
    le: d.le,
    par: [d.par_prenom, d.par_nom].filter(Boolean).join(" "),
    effet: d.effet as EffetApplique,
    autorisation: d.numero ? { numero: d.numero, libelle: d.libelle ?? "", expireLe: d.expire_le } : null,
    etablissement: d.etab_id ? { id: d.etab_id, nom: d.etab_nom ?? "" } : null,
    details: d.details,
  };
}

const EFFETS_ESSAI_EXISTANT = new Set<EffetApplique>(["modification_essai", "rapport_final_essai"]);

/** Les essais en cours (ou suspendus) d'un promoteur : ceux qu'une modification ou un rapport final peut viser. */
async function essaisDuPromoteur(sql: Executeur, organisationId: string | null): Promise<{ id: string; numero: string; titre: string }[]> {
  if (!organisationId) return [];
  return sql<{ id: string; numero: string; titre: string }[]>`
    select id, numero, titre from essai_clinique
    where promoteur_id = ${organisationId} and statut in ('en_cours', 'suspendu')
    order by numero`;
}

/** Les textes en vigueur (non abrogés) : ceux qu'un nouveau texte peut abroger. */
async function textesEnVigueur(sql: Executeur): Promise<{ id: string; nature: string; reference: string; titre: string }[]> {
  return sql<{ id: string; nature: string; reference: string; titre: string }[]>`
    select id, nature, reference, titre from texte_reglementaire
    where abroge_par_id is null
    order by publie_le desc, reference
    limit 500`;
}

/** Les analyses demandées au laboratoire pour un dossier (libération d'un lot), hors demandes abandonnées. */
async function analysesDuLot(sql: Executeur, dossierId: string): Promise<AnalyseDuLot[]> {
  const l = await sql<{ numero: string; resultat: AnalyseDuLot["resultat"]; rendu_le: Date | null }[]>`
    select d.numero, a.resultat, a.rendu_le
    from analyse_laboratoire a join dossier d on d.id = a.dossier_id
    where a.origine_id = ${dossierId} and d.statut <> 'abandonne'
    order by a.cree_le`;
  return l.map((a) => ({ numero: a.numero, resultat: a.resultat, rendue: a.rendu_le !== null }));
}

/** Ce que l'ouverture a précisé : l'objet du dossier, sans le libellé du type (« Libellé — précision »). */
function precisionDe(e: EtatDemarche): string | null {
  const prefixe = `${e.type.libelle} — `;
  return e.fiche.objet.startsWith(prefixe) ? e.fiche.objet.slice(prefixe.length) : null;
}

/** La suite que la décision fait franchir depuis l'étape ouverte, si le compte tient cette étape. */
function suiteDecision(c: Compte, f: Fiche): { action: string; libelle: string; etape: string } | null {
  if (f.statut !== "en_cours" || !f.ouverte || c.espace !== "agents") return null;
  const t = f.ouverte.transitions.find((x) => x.declencheur === DECLENCHEUR_DECISION);
  if (!t || !peutAgirSurEtape(c, f.portee, f.ouverte.etape, ouverteDe(f.ouverte.ligne))) return null;
  return { action: t.action, libelle: t.libelle, etape: f.ouverte.etape.code };
}

/** La décision d'une démarche dont l'effet s'applique par SIRI ; null sinon. */
export async function decisionDeLaDemarche(sql: Sql, c: Compte, e: EtatDemarche, jour: string): Promise<EtatDecision | null> {
  const effet = e.type.effet;
  if (!effetApplique(effet)) return null;
  const [prise, lignes, analyses] = await Promise.all([
    lirePrise(sql, e.dossierId),
    effet === "autorisation_importation" ? lireLignes(sql, e.dossierId, jour) : Promise.resolve(null),
    effet === "liberation_lot" ? analysesDuLot(sql, e.dossierId) : Promise.resolve(null),
  ]);
  const suite = prise ? null : suiteDecision(c, e.fiche);
  const [essais, textes] = await Promise.all([
    suite && EFFETS_ESSAI_EXISTANT.has(effet) ? essaisDuPromoteur(sql, e.organisation?.id ?? null) : Promise.resolve([]),
    suite && effet === "texte_reglementaire" ? textesEnVigueur(sql) : Promise.resolve([]),
  ]);
  return {
    effet,
    acte: acteDuType(e.type),
    prise,
    possible: suite
      ? { ...suite, valeurs: valeursProposees(effet, e.formulaire, jour, { lignes: lignes ?? [], essais, precision: precisionDe(e) }) }
      : null,
    lignes,
    choix: {
      essais: essais.map((x) => ({ code: x.id, libelle: `${x.numero} — ${x.titre}`.slice(0, 160) })),
      textes: textes.map((x) => ({ code: x.id, libelle: `${NATURES_TEXTE[x.nature as keyof typeof NATURES_TEXTE] ?? x.nature} ${x.reference} — ${x.titre}`.slice(0, 160) })),
    },
    analyses,
  };
}

// ── Produits à importer (avant le dépôt) ────────────────────────────────

async function demarcheAImporter(ctx: Contexte, numero: string): Promise<EtatDemarche> {
  const e = await etatDemarche(ctx.sql, ctx.compte, numero);
  if (e.type.effet !== "autorisation_importation") throw new Introuvable();
  if (!e.modifiable) {
    if (e.deposeeLe) throw new ErreurMetier("Cette démarche est déjà déposée : ses produits ne changent plus.");
    throw new Introuvable();
  }
  return e;
}

/** Ajoute un produit à importer ; le numéro d'AMM déclaré est rapproché du référentiel. */
export async function ajouterLigne(ctx: Contexte, numero: string, brut: Record<string, unknown>): Promise<void> {
  const e = await demarcheAImporter(ctx, numero);
  const r = schemaLigne.safeParse(brut);
  if (!r.success) throw new ErreurMetier(r.error.issues[0]!.message);
  const l = r.data;
  await ctx.sql.begin(async (tx) => {
    const [m] = await tx<{ deposee_le: Date | null }[]>`select deposee_le from demarche where dossier_id = ${e.dossierId} for update`;
    if (m?.deposee_le) throw new ErreurMetier("Cette démarche vient d'être déposée : rechargez la page.");
    const [a] = l.amm
      ? await tx<{ id: string; numero: string }[]>`
          select id, numero from autorisation where type = 'amm' and upper(numero) = upper(${l.amm}) limit 1`
      : [];
    const [rang] = await tx<{ n: number }[]>`select coalesce(max(rang), 0)::int + 1 as n from ligne_importation where dossier_id = ${e.dossierId}`;
    if (rang!.n > 100) throw new ErreurMetier("Cent produits au plus par demande : en déposer une seconde.");
    await tx`
      insert into ligne_importation (dossier_id, rang, designation, amm_numero, amm_id, quantite)
      values (${e.dossierId}, ${rang!.n}, ${l.designation}, ${a?.numero ?? l.amm}, ${a?.id ?? null}, ${l.quantite})`;
    await journaliser(tx, {
      action: "demarche",
      compteId: ctx.compte.id,
      entite: "dossier",
      entiteId: e.dossierId,
      adresseIp: ctx.adresseIp,
      details: { operation: "ligne_ajoutee", numero: e.numero, rang: rang!.n, amm: a?.numero ?? l.amm, rapprochee: !!a },
    });
  });
}

/** Retire un produit d'une demande pas encore déposée (brouillon). */
export async function retirerLigne(ctx: Contexte, numero: string, ligneId: string): Promise<void> {
  const e = await demarcheAImporter(ctx, numero);
  await ctx.sql.begin(async (tx) => {
    const [m] = await tx<{ deposee_le: Date | null }[]>`select deposee_le from demarche where dossier_id = ${e.dossierId} for update`;
    if (m?.deposee_le) throw new ErreurMetier("Cette démarche vient d'être déposée : rechargez la page.");
    const [l] = await tx<{ rang: number }[]>`delete from ligne_importation where id = ${ligneId} and dossier_id = ${e.dossierId} returning rang`;
    if (!l) throw new ErreurMetier("Ce produit a déjà été retiré : rechargez la page.");
    await journaliser(tx, {
      action: "demarche",
      compteId: ctx.compte.id,
      entite: "dossier",
      entiteId: e.dossierId,
      adresseIp: ctx.adresseIp,
      details: { operation: "ligne_retiree", numero: e.numero, rang: l.rang },
    });
  });
}

// ── Délivrer ────────────────────────────────────────────────────────────

type Delivrance = { autorisationId: string | null; etablissementId: string | null; details: Record<string, unknown>; vies: Vie[] };
type Vie = { autorisationId: string; nature: "delivrance" | "retrait"; statut: "valide" | "retiree"; expireLe: string | null; details: Record<string, unknown>; motif?: string | null };

/**
 * Le numéro suivant de ce que délivre SIRI (autorisation, essai, certificat
 * de libération), pour ce sigle et cette année : PAYS-SIGLE-AAAA-NNNN.
 * `pris` dit si un numéro est déjà porté (repris d'un stock, par exemple).
 */
async function numeroSuivant(tx: Tx, pays: string, sigle: string, le: string, pris: (n: string) => Promise<boolean>): Promise<string> {
  const annee = Number(le.slice(0, 4));
  for (let i = 0; i < 50; i++) {
    const [c] = await tx<{ dernier: number }[]>`
      insert into compteur_autorisation (sigle, annee, dernier) values (${sigle}, ${annee}, 1)
      on conflict (sigle, annee) do update set dernier = compteur_autorisation.dernier + 1
      returning dernier`;
    const n = numeroAutorisation(pays, sigle, annee, c!.dernier);
    if (!(await pris(n))) return n;
  }
  throw new Error("Numérotation : cinquante numéros déjà pris d'affilée.");
}

/** Retire les autorisations en vigueur d'un établissement, d'une nature (remplacées ou établissement fermé). */
async function retirerEnVigueur(tx: Tx, etablissementId: string, natures: readonly string[], motif: string): Promise<Vie[]> {
  const retirees = await tx<{ id: string; numero: string; expire_le: string | null }[]>`
    update autorisation set statut = 'retiree'
    where etablissement_id = ${etablissementId} and type in ${tx(natures as string[])} and statut in ('valide', 'suspendue')
    returning id, numero, expire_le`;
  return retirees.map((a) => ({ autorisationId: a.id, nature: "retrait", statut: "retiree", expireLe: a.expire_le, details: { numero: a.numero }, motif }));
}

async function appliquer(
  tx: Tx,
  ctx: Contexte,
  e: EtatDemarche,
  effet: EffetApplique,
  d: DecisionArretee,
): Promise<Delivrance> {
  const acte = acteDuType(e.type);
  const delivrer = async (o: { organisationId: string | null; etablissementId: string | null; conditions: string | null }) => {
    if (!acte) throw new Error(`L'effet ${effet} ne dit pas ce qu'il délivre.`);
    const numero = await numeroSuivant(tx, ctx.compte.pays, acte.sigle, d.le, async (n) => (await tx`select 1 from autorisation where type = ${acte.nature} and numero = ${n}`).length > 0);
    const expire = terme(d.le, acte.validite_mois);
    const [a] = await tx<{ id: string }[]>`
      insert into autorisation (type, numero, organisation_id, etablissement_id, statut, delivree_le, expire_le, conditions,
                                cree_par, dossier_id, libelle, sigle)
      values (${acte.nature}, ${numero}, ${o.organisationId}, ${o.etablissementId}, 'valide', ${d.le}, ${expire}, ${o.conditions},
              ${ctx.compte.id}, ${e.dossierId}, ${acte.libelle}, ${acte.sigle})
      returning id`;
    const vie: Vie = { autorisationId: a!.id, nature: "delivrance", statut: "valide", expireLe: expire, details: { numero, libelle: acte.libelle } };
    return { id: a!.id, numero, expire, vie };
  };
  const organisationId = e.organisation?.id ?? null;
  const motif = `Décision ${e.numero}`;

  switch (effet) {
    case "ouverture_etablissement": {
      const x = d as DecisionArretee<"ouverture_etablissement">;
      const [cat] = await tx<{ actif: boolean }[]>`select actif from nomenclature where liste = 'categorie_etablissement' and code = ${x.categorie}`;
      if (!cat) throw new ErreurMetier("Catégorie inconnue : la choisir dans la liste.");
      if (!cat.actif) throw new ErreurMetier("Catégorie retirée de la liste : en choisir une autre.");
      const [etab] = await tx<{ id: string }[]>`
        insert into etablissement (organisation_id, nom, categorie, adresse, commune, departement, responsable_nom, responsable_qualite, cree_par)
        values (${organisationId}, ${x.nom}, ${x.categorie}, ${x.adresse}, ${x.commune}, ${x.departement}, ${x.responsable},
                ${x.responsable ? "Pharmacien responsable" : null}, ${ctx.compte.id})
        returning id`;
      const lic = await delivrer({ organisationId, etablissementId: etab!.id, conditions: x.conditions });
      return {
        autorisationId: lic.id,
        etablissementId: etab!.id,
        details: { etablissement: { nom: x.nom, categorie: x.categorie, adresse: x.adresse, commune: x.commune }, autorisation: lic.numero },
        vies: [lic.vie],
      };
    }
    case "transfert_etablissement": {
      const x = d as DecisionArretee<"transfert_etablissement">;
      const etabId = e.etablissement!.id;
      const [avant] = await tx<{ adresse: string | null; commune: string | null; departement: string | null; statut: string }[]>`
        select adresse, commune, departement, statut from etablissement where id = ${etabId} for update`;
      if (!avant) throw new Introuvable();
      if (avant.statut === "ferme") throw new ErreurMetier("Cet établissement est fermé : il ne se transfère plus.");
      await tx`update etablissement set adresse = ${x.adresse}, commune = ${x.commune}, departement = ${x.departement ?? avant.departement} where id = ${etabId}`;
      const retraits = await retirerEnVigueur(tx, etabId, ["licence"], `${motif} : transfert, licence remplacée`);
      const lic = await delivrer({ organisationId, etablissementId: etabId, conditions: x.conditions });
      return {
        autorisationId: lic.id,
        etablissementId: etabId,
        details: {
          avant: { adresse: avant.adresse, commune: avant.commune },
          apres: { adresse: x.adresse, commune: x.commune },
          autorisation: lic.numero,
          remplacees: retraits.map((r) => r.details.numero),
        },
        vies: [...retraits, lic.vie],
      };
    }
    case "fermeture_etablissement": {
      const x = d as DecisionArretee<"fermeture_etablissement">;
      const etabId = e.etablissement!.id;
      const [avant] = await tx<{ statut: string }[]>`select statut from etablissement where id = ${etabId} for update`;
      if (!avant) throw new Introuvable();
      if (avant.statut === "ferme") throw new ErreurMetier("Cet établissement est déjà fermé.");
      await tx`update etablissement set statut = 'ferme' where id = ${etabId}`;
      const retraits = await retirerEnVigueur(tx, etabId, ["licence", "agrement", "autorisation_importation"], x.motif ?? `${motif} : fermeture`);
      return {
        autorisationId: null,
        etablissementId: etabId,
        details: { avant: { statut: avant.statut }, retirees: retraits.map((r) => r.details.numero), ...(x.motif ? { motif: x.motif } : {}) },
        vies: retraits,
      };
    }
    case "licence_responsable": {
      const x = d as DecisionArretee<"licence_responsable">;
      const etabId = e.etablissement!.id;
      const [avant] = await tx<{ responsable_nom: string | null; statut: string; organisation_id: string | null }[]>`
        select responsable_nom, statut, organisation_id from etablissement where id = ${etabId} for update`;
      if (!avant) throw new Introuvable();
      if (avant.statut === "ferme") throw new ErreurMetier("Cet établissement est fermé : aucune licence ne s'y délivre.");
      await tx`update etablissement set responsable_nom = ${x.responsable}, responsable_qualite = ${x.qualite ?? "Pharmacien responsable"} where id = ${etabId}`;
      const retraits = await retirerEnVigueur(tx, etabId, ["agrement"], `${motif} : nouveau pharmacien responsable`);
      const agr = await delivrer({ organisationId: organisationId ?? avant.organisation_id, etablissementId: etabId, conditions: x.conditions });
      return {
        autorisationId: agr.id,
        etablissementId: etabId,
        details: { avant: { responsable: avant.responsable_nom }, apres: { responsable: x.responsable }, autorisation: agr.numero, remplacees: retraits.map((r) => r.details.numero) },
        vies: [...retraits, agr.vie],
      };
    }
    case "autorisation_importation": {
      const x = d as DecisionArretee<"autorisation_importation">;
      const retenues = new Set(x.retenues);
      const lignes = await tx<{ id: string; rang: number }[]>`select id, rang from ligne_importation where dossier_id = ${e.dossierId} order by rang`;
      for (const l of lignes) {
        const garde = retenues.has(l.id);
        await tx`update ligne_importation set retenue = ${garde}, motif_ecart = ${garde ? null : x.motif_ecart} where id = ${l.id}`;
      }
      const ai = await delivrer({ organisationId, etablissementId: e.etablissement?.id ?? null, conditions: x.conditions });
      return {
        autorisationId: ai.id,
        etablissementId: e.etablissement?.id ?? null,
        details: {
          autorisation: ai.numero,
          retenues: lignes.filter((l) => retenues.has(l.id)).map((l) => l.rang),
          ecartees: lignes.filter((l) => !retenues.has(l.id)).map((l) => l.rang),
          ...(x.motif_ecart ? { motif_ecart: x.motif_ecart } : {}),
        },
        vies: [ai.vie],
      };
    }
    case "autorisation_essai":
    case "essai_urgence": {
      const x = d as DecisionArretee<"autorisation_essai">;
      const urgence = effet === "essai_urgence";
      const numero = await numeroSuivant(tx, ctx.compte.pays, SIGLE_ESSAI, x.le, async (n) => (await tx`select 1 from essai_clinique where numero = ${n}`).length > 0);
      const [essai] = await tx<{ id: string }[]>`
        insert into essai_clinique (numero, dossier_id, urgence, promoteur_id, titre, titre_public, phase, produit, pathologie,
                                    participants, sites, investigateur, autorise_le, fin_prevue, conditions, cree_par)
        values (${numero}, ${e.dossierId}, ${urgence}, ${organisationId}, ${x.titre}, ${x.titre_public}, ${x.phase}, ${x.produit},
                ${x.pathologie}, ${x.participants}, ${x.sites}, ${x.investigateur}, ${x.le}, ${x.fin_prevue}, ${x.conditions}, ${ctx.compte.id})
        returning id`;
      await tx`
        insert into evenement_essai (essai_id, nature, le, dossier_id, details, cree_par)
        values (${essai!.id}, 'autorisation', ${x.le}, ${e.dossierId}, ${tx.json({ urgence, phase: x.phase })}, ${ctx.compte.id})`;
      return { autorisationId: null, etablissementId: null, details: { essai: numero, titre: x.titre, phase: x.phase, urgence }, vies: [] };
    }
    case "modification_essai": {
      const x = d as DecisionArretee<"modification_essai">;
      const avant = await essaiEnCours(tx, x.essai, organisationId);
      const apres = {
        sites: x.sites ?? avant.sites,
        participants: x.participants ?? avant.participants,
        fin_prevue: x.fin_prevue ?? avant.fin_prevue,
      };
      if (avant.urgence && !apres.fin_prevue) throw new ErreurMetier("Un essai autorisé en urgence garde un terme.");
      const change = (k: keyof typeof apres) => apres[k] !== avant[k];
      const champs = (["sites", "participants", "fin_prevue"] as const).filter(change);
      await tx`update essai_clinique set sites = ${apres.sites}, participants = ${apres.participants}, fin_prevue = ${apres.fin_prevue} where id = ${avant.id}`;
      const details = {
        objet: x.objet,
        ...(champs.length
          ? { avant: Object.fromEntries(champs.map((k) => [k, avant[k]])), apres: Object.fromEntries(champs.map((k) => [k, apres[k]])) }
          : {}),
      };
      await tx`
        insert into evenement_essai (essai_id, nature, le, dossier_id, details, cree_par)
        values (${avant.id}, 'modification', ${x.le}, ${e.dossierId}, ${tx.json(details as postgres.JSONValue)}, ${ctx.compte.id})`;
      return { autorisationId: null, etablissementId: null, details: { essai: avant.numero, ...details }, vies: [] };
    }
    case "rapport_final_essai": {
      const x = d as DecisionArretee<"rapport_final_essai">;
      const avant = await essaiEnCours(tx, x.essai, organisationId);
      if (x.termine_le < avant.autorise_le) throw new ErreurMetier("La fin de l'essai ne peut pas précéder son autorisation.");
      await tx`
        update essai_clinique set statut = 'termine', termine_le = ${x.termine_le}, resultats = ${x.resultats}, archive_le = ${x.le}
        where id = ${avant.id}`;
      await tx`
        insert into evenement_essai (essai_id, nature, le, dossier_id, details, cree_par)
        values (${avant.id}, 'rapport_final', ${x.le}, ${e.dossierId}, ${tx.json({ termine_le: x.termine_le, avant: avant.statut })}, ${ctx.compte.id})`;
      return { autorisationId: null, etablissementId: null, details: { essai: avant.numero, termine_le: x.termine_le }, vies: [] };
    }
    case "liberation_lot": {
      const x = d as DecisionArretee<"liberation_lot">;
      const produitId = e.produit!.id;
      const analyses = await analysesDuLot(tx, e.dossierId);
      if (analyses.some((a) => a.resultat === "non_conforme")) throw new ErreurMetier("L'analyse de ce lot est non conforme : il ne se libère pas.");
      if (analyses.some((a) => !a.rendue && a.resultat !== "impossible")) {
        throw new ErreurMetier("Une analyse de ce lot est attendue du laboratoire : la libération attend son résultat.");
      }
      const [deja] = await tx<{ certificat: string }[]>`
        select certificat from lot_libere where produit_id = ${produitId} and upper(btrim(lot)) = upper(btrim(${x.lot}))`;
      if (deja) throw new ErreurMetier(`Ce lot est déjà libéré (certificat ${deja.certificat}).`);
      const certificat = await numeroSuivant(tx, ctx.compte.pays, SIGLE_LIBERATION, x.le, async (n) => (await tx`select 1 from lot_libere where certificat = ${n}`).length > 0);
      const apresAnalyse = analyses.some((a) => a.resultat === "conforme" && a.rendue);
      await tx`
        insert into lot_libere (certificat, dossier_id, produit_id, organisation_id, lot, fabrique_le, perime_le, doses, apres_analyse,
                                libere_le, conditions, cree_par)
        values (${certificat}, ${e.dossierId}, ${produitId}, ${organisationId}, ${x.lot}, ${x.fabrique_le}, ${x.perime_le}, ${x.doses},
                ${apresAnalyse}, ${x.le}, ${x.conditions}, ${ctx.compte.id})`;
      return {
        autorisationId: null,
        etablissementId: null,
        details: { certificat, lot: x.lot, perime_le: x.perime_le, apres_analyse: apresAnalyse, ...(x.doses ? { doses: x.doses } : {}) },
        vies: [],
      };
    }
    case "texte_reglementaire": {
      const x = d as DecisionArretee<"texte_reglementaire">;
      const [deja] = await tx`select 1 from texte_reglementaire where nature = ${x.nature} and upper(btrim(reference)) = upper(btrim(${x.reference}))`;
      if (deja) throw new ErreurMetier("Un texte de même nature porte déjà cette référence : la corriger.");
      const abroge = x.abroge
        ? (await tx<{ id: string; reference: string; abroge_par_id: string | null }[]>`
            select id, reference, abroge_par_id from texte_reglementaire where id = ${x.abroge} for update`)[0]
        : null;
      if (x.abroge && (!abroge || abroge.abroge_par_id)) throw new ErreurMetier("Le texte abrogé n'est plus en vigueur : rechargez la page.");
      const [t] = await tx<{ id: string }[]>`
        insert into texte_reglementaire (dossier_id, nature, reference, titre, resume, domaine, signe_le, publie_le, diffusion, abroge_id, cree_par)
        values (${e.dossierId}, ${x.nature}, ${x.reference}, ${x.titre}, ${x.resume}, ${x.domaine}, ${x.signe_le}, ${x.le}, ${x.diffusion},
                ${abroge?.id ?? null}, ${ctx.compte.id})
        returning id`;
      if (abroge) await tx`update texte_reglementaire set abroge_par_id = ${t!.id}, abroge_le = ${x.le} where id = ${abroge.id}`;
      return {
        autorisationId: null,
        etablissementId: null,
        details: { reference: x.reference, nature: x.nature, diffusion: x.diffusion, ...(abroge ? { abroge: abroge.reference } : {}) },
        vies: [],
      };
    }
  }
}

/** Sigles des numéros du registre des essais et des certificats de libération. */
const SIGLE_ESSAI = "EC";
const SIGLE_LIBERATION = "CL";

/** L'essai visé, verrouillé : en cours ou suspendu, et du promoteur de la démarche. */
async function essaiEnCours(tx: Tx, id: string, promoteurId: string | null) {
  const [x] = await tx<{
    id: string; numero: string; statut: string; urgence: boolean; promoteur_id: string; autorise_le: string;
    sites: string; participants: number; fin_prevue: string | null;
  }[]>`
    select id, numero, statut, urgence, promoteur_id, autorise_le, sites, participants, fin_prevue
    from essai_clinique where id = ${id} for update`;
  if (!x || x.promoteur_id !== promoteurId) throw new ErreurMetier("Cet essai n'est pas un essai du promoteur : rechargez la page.");
  if (!["en_cours", "suspendu"].includes(x.statut)) throw new ErreurMetier(`L'essai ${x.numero} est ${x.statut === "termine" ? "terminé" : "retiré"} : il ne change plus.`);
  return x;
}

/**
 * Délivre : applique la décision favorable au référentiel, l'inscrit, puis
 * fait franchir la suite du circuit qui suit « decision_accordee ». Réservé
 * à qui tient l'étape où la décision est attendue (sinon Introuvable).
 */
export async function deciderDemarche(ctx: Contexte, numero: string, brut: Record<string, unknown>, etapeLue?: string): Promise<{ autorisation: string | null }> {
  return ctx.sql.begin(async (tx) => {
    const [verrou] = await tx<{ id: string }[]>`select id from dossier where numero = ${numero} for update`;
    if (!verrou) throw new Introuvable();
    const f = await chargerFiche(tx as unknown as Sql, numero);
    if (!f) throw new Introuvable();
    const e = await etatDemarche(tx as unknown as Sql, ctx.compte, numero);
    const effet = e.type.effet;
    const suite = suiteDecision(ctx.compte, f);
    if (!effetApplique(effet) || !suite) throw new Introuvable();
    if (etapeLue && etapeLue !== f.etapeCode) throw new ErreurMetier("Le dossier a changé d'étape entre-temps : rechargez la page avant d'agir.");
    const [deja] = await tx`select 1 from decision_demarche where dossier_id = ${e.dossierId}`;
    if (deja) throw new ErreurMetier("La décision est déjà inscrite : rechargez la page.");
    if (!e.deposeeLe) throw new ErreurMetier("La démarche n'est pas déposée : elle ne se décide pas encore.");
    for (const partie of Object.keys(partiesExigees(effet)) as Partie[]) {
      if (!e[partie]) throw new ErreurMetier(`La démarche ne désigne pas ${LIBELLES_PARTIE[partie]} : la décision ne peut pas s'appliquer.`);
    }
    const [lignes, essais, textes] = await Promise.all([
      effet === "autorisation_importation"
        ? tx<{ id: string }[]>`select id from ligne_importation where dossier_id = ${e.dossierId}`.then((l) => l.map((x) => x.id))
        : [],
      EFFETS_ESSAI_EXISTANT.has(effet) ? essaisDuPromoteur(tx as Tx, e.organisation?.id ?? null).then((l) => l.map((x) => x.id)) : [],
      effet === "texte_reglementaire" && brut.abroge ? textesEnVigueur(tx as Tx).then((l) => l.map((x) => x.id)) : [],
    ]);
    const r = controlerDecision(effet, brut, ctx.jour, { lignes, essais, textes });
    if (!r.ok) throw new ErreurMetier(Object.values(r.erreurs)[0]!);

    const a = await appliquer(tx as Tx, ctx, e, effet, r.decision);
    await tx`
      insert into decision_demarche (dossier_id, effet, le, autorisation_id, etablissement_id, details, cree_par)
      values (${e.dossierId}, ${effet}, ${r.decision.le}, ${a.autorisationId}, ${a.etablissementId}, ${tx.json(a.details as postgres.JSONValue)}, ${ctx.compte.id})`;
    for (const v of a.vies) {
      await tx`
        insert into vie_autorisation (autorisation_id, nature, le, statut, expire_le, dossier_id, decision_id, details, motif, cree_par)
        values (${v.autorisationId}, ${v.nature}, ${r.decision.le}, ${v.statut}, ${v.expireLe}, ${e.dossierId}, ${e.dossierId},
                ${tx.json(v.details as postgres.JSONValue)}, ${v.motif ?? null}, ${ctx.compte.id})`;
    }
    const t = await franchirTx(tx as Tx, {
      dossierId: e.dossierId,
      action: suite.action,
      declencheur: DECLENCHEUR_DECISION,
      compteId: ctx.compte.id,
      jour: ctx.jour,
      adresseIp: ctx.adresseIp,
      autoriser: ({ etape, ouverte }) => peutAgirSurEtape(ctx.compte, f.portee, etape, ouverte),
    });
    const evenements: Evenement[] = [
      {
        action: "demarche",
        compteId: ctx.compte.id,
        entite: "dossier",
        entiteId: e.dossierId,
        adresseIp: ctx.adresseIp,
        details: { operation: "decision", numero: e.numero, effet, le: r.decision.le, ...a.details },
      },
      ...t.evenements,
    ];
    await journaliser(tx, evenements);
    const ref = a.details.autorisation ?? a.details.essai ?? a.details.certificat ?? a.details.reference;
    return { autorisation: typeof ref === "string" ? ref : null };
  });
}
