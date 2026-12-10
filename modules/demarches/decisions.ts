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
  schemaLigne,
  terme,
  valeursProposees,
  type DecisionArretee,
  type EtatAmm,
  type ValeursDecision,
} from "@/modules/demarches/decision-regles";
import { etatDemarche, type Contexte, type EtatDemarche } from "@/modules/demarches/demarches";
import { acteDuType, DECLENCHEUR_DECISION, effetApplique, type EffetApplique } from "@/modules/demarches/regles";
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

export type EtatDecision = {
  effet: EffetApplique;
  acte: ReturnType<typeof acteDuType>;
  prise: DecisionPrise | null;
  /** Le compte peut délivrer maintenant : la suite que le geste fait franchir et les valeurs proposées. */
  possible: { action: string; libelle: string; etape: string; valeurs: ValeursDecision } | null;
  /** Produits à importer (autorisation d'importation), sinon null. */
  lignes: LigneImport[] | null;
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
  const [prise, lignes] = await Promise.all([
    lirePrise(sql, e.dossierId),
    effet === "autorisation_importation" ? lireLignes(sql, e.dossierId, jour) : Promise.resolve(null),
  ]);
  const suite = prise ? null : suiteDecision(c, e.fiche);
  return {
    effet,
    acte: acteDuType(e.type),
    prise,
    possible: suite ? { ...suite, valeurs: valeursProposees(effet, e.formulaire, jour, lignes ?? []) } : null,
    lignes,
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

/** Le numéro suivant d'une autorisation délivrée par SIRI, pour ce sigle et cette année. */
async function numeroSuivant(tx: Tx, pays: string, nature: string, sigle: string, le: string): Promise<string> {
  const annee = Number(le.slice(0, 4));
  for (let i = 0; i < 50; i++) {
    const [c] = await tx<{ dernier: number }[]>`
      insert into compteur_autorisation (sigle, annee, dernier) values (${sigle}, ${annee}, 1)
      on conflict (sigle, annee) do update set dernier = compteur_autorisation.dernier + 1
      returning dernier`;
    const n = numeroAutorisation(pays, sigle, annee, c!.dernier);
    const [pris] = await tx`select 1 from autorisation where type = ${nature} and numero = ${n}`;
    if (!pris) return n;
  }
  throw new Error("Numérotation des autorisations : cinquante numéros déjà pris d'affilée.");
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
    const numero = await numeroSuivant(tx, ctx.compte.pays, acte.nature, acte.sigle, d.le);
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
  }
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
    if (["transfert_etablissement", "fermeture_etablissement", "licence_responsable"].includes(effet) && !e.etablissement) {
      throw new ErreurMetier("La démarche ne désigne aucun établissement : la décision ne peut pas s'appliquer.");
    }
    if (["ouverture_etablissement", "autorisation_importation"].includes(effet) && !e.organisation) {
      throw new ErreurMetier("La démarche ne désigne aucune organisation demanderesse : la décision ne peut pas s'appliquer.");
    }
    const lignes = effet === "autorisation_importation"
      ? (await tx<{ id: string }[]>`select id from ligne_importation where dossier_id = ${e.dossierId}`).map((l) => l.id)
      : [];
    const r = controlerDecision(effet, brut, ctx.jour, lignes);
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
    return { autorisation: typeof a.details.autorisation === "string" ? a.details.autorisation : null };
  });
}
