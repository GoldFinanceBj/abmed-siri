import "server-only";
import { accesParDesignation, peutAgirSurEtape, peutSignerActeHomologation, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { formatDate } from "@/lib/format";
import { journaliser, type Evenement } from "@/lib/journal";
import type { CodePays } from "@/lib/pays";
import { demanderDocument, modelesAbsents } from "@/modules/documents/documents";
import type { Champ } from "@/modules/documents/gabarit";
import { chargerFiche, ouverteDe, type Fiche } from "@/modules/dossiers/fiche";
import {
  ceQueDelivre,
  controlerPreparation,
  dureeSuspensionEnClair,
  finSuspension,
  LIBELLES_NATURE_ACTE,
  MODELES_ACTES,
  natureDeLaDemande,
  numeroAutorisation,
  periodeDelivrance,
  periodeRenouvellement,
  schemaPublication,
  schemaRetraitActe,
  schemaSignature,
  validiteEnClair,
  type NatureActe,
  type StatutActe,
} from "@/modules/homologation/actes-regles";
import { schemaProduitDeclare, type ProduitDeclare } from "@/modules/homologation/depot-regles";
import {
  avancer,
  cadre,
  evenementInstruction,
  exigerAgentDeLEtape,
  ligneDemande,
  nom,
  prevenirRepresentants,
  quiDe,
  reglagesDe,
  type Cadre,
  type ContexteInstruction,
  type Resultat,
  type Tx,
} from "@/modules/homologation/instruction";
import { gesteDeLEtape } from "@/modules/homologation/instruction-regles";
import { montantEnClair, STATUTS_DE_LA_MESURE, type Famille, type NatureMesure, type Parametre, type TypeDemande } from "@/modules/homologation/regles";
import { STATUTS_AUTORISATION, type StatutAutorisation } from "@/modules/referentiels/referentiels";

// Actes de l'homologation (lot 3, #53e) : après l'avis favorable de
// l'instance, l'agent de l'étape « Édition des actes » prépare l'acte depuis
// le dossier — rien n'est ressaisi (HOM-07) : le produit déclaré, l'avis et
// la séance, ce que délivre le type, le numéro réservé. Le document part au
// parapheur ; le signataire le lit, atteste sa signature manuscrite datée (ou
// renvoie l'acte au rédacteur, avec un motif) ; l'acte prend effet à la
// signature :
// - délivrance : le produit entre au référentiel, l'autorisation naît (une
//   seule fois par dossier), valable à compter de la signature ;
// - renouvellement : la période suivante s'ouvre (sans interruption si la
//   signature précède l'échéance) ;
// - variation : inscrite dans la vie de l'autorisation, avec sa nature ;
// - prix : nouvelle valeur datée, l'ancienne reste dans l'histoire ;
// - suspension : l'autorisation est suspendue à compter de la signature,
//   jusqu'à sa levée ou pour la durée fixée (elle prend fin d'elle-même) ;
// - retrait : l'autorisation est retirée, définitivement ;
// - levée : la suspension cesse, l'autorisation retrouve son statut.
// Puis l'acte est notifié au titulaire et l'autorisation inscrite au
// répertoire public ; le demandeur ne lit l'acte qu'à ce moment-là.
// Chaque geste fait franchir la suite du circuit qui suit son déclencheur.

export type ContexteActes = ContexteInstruction & { pays: CodePays; origine: string };
type Executeur = Sql | Tx;

// ── Lecture ─────────────────────────────────────────────────────────────

export type ActeLu = {
  id: string;
  nature: NatureActe;
  statut: StatutActe;
  libelle: string | null;
  sigle: string | null;
  numero: string | null;
  validiteMois: number | null;
  natureVariation: string | null;
  prix: number | null;
  /** Suspension : durée fixée (nulle : jusqu'à sa levée). */
  dureeMois: number | null;
  origine: string | null;
  observations: string;
  document: { id: string; numero: string; etat: string; annule: boolean };
  prepare: { le: string; par: string };
  signe: { le: string; par: string } | null;
  effet: { du: string; au: string | null } | null;
  publie: { le: string; par: string } | null;
  retrait: { le: Date; par: string; motif: string } | null;
};

export type AutorisationVisee = {
  id: string;
  numero: string;
  libelle: string;
  sigle: string;
  statut: string;
  delivreeLe: string | null;
  expireLe: string | null;
  publieeLe: string | null;
  produit: string | null;
};

export type EtatActes = {
  nature: NatureActe;
  libelleNature: string;
  /** Geste de l'étape ouverte, s'il porte sur l'acte. */
  geste: "edition" | "signature" | "publication" | null;
  peutAgir: boolean;
  courant: ActeLu | null;
  retires: ActeLu[];
  /** L'autorisation visée (renouvellement, variation, prix), ou née de la délivrance. */
  autorisation: AutorisationVisee | null;
  /** Délivrance, renouvellement : ce que délivre le type et pour combien de temps. */
  delivre: { libelle: string; sigle: string; validite: string } | null;
  /** Numéro déjà réservé à ce dossier (acte retiré puis préparé de nouveau). */
  numeroReserve: string | null;
  naturesVariation: Parametre["natures_variation"];
  natureVariation: string | null;
  prixDemande: number | null;
  prixActuel: { montant: number; du: string } | null;
  avis: { instance: string; sigle: string; date: string; avis: string } | null;
  /** Mesure : d'où elle vient. */
  origine: string | null;
  /** Mesure : l'autorisation n'a plus le statut auquel elle s'applique (une autre décision est intervenue). */
  mesureCaduque: string | null;
  modeleManquant: string | null;
};

type LigneActe = {
  id: string; nature: NatureActe; statut: StatutActe; libelle: string | null; sigle: string | null; numero: string | null;
  validite_mois: number | null; nature_variation: string | null; prix: number | null; duree_mois: number | null; origine: string | null;
  observations: string; document_id: string; document_numero: string; document_etat: string; document_annule: boolean;
  prepare_le: string; prep_prenom: string | null; prep_nom: string;
  signe_le: string | null; sig_prenom: string | null; sig_nom: string | null; effet_du: string | null; effet_au: string | null;
  publie_le: string | null; pub_prenom: string | null; pub_nom: string | null;
  retire_le: Date | null; ret_prenom: string | null; ret_nom: string | null; motif_retrait: string | null;
  autorisation_id: string | null;
};

async function actesDu(sql: Executeur, dossierId: string): Promise<(ActeLu & { autorisationId: string | null })[]> {
  const l = await sql<LigneActe[]>`
    select a.id, a.nature, a.statut, a.libelle, a.sigle, a.numero, a.validite_mois, a.nature_variation, a.prix, a.duree_mois, a.origine,
           a.observations, d.id as document_id, d.numero as document_numero, d.etat as document_etat, d.annule_le is not null as document_annule,
           a.prepare_le, cp.prenom as prep_prenom, cp.nom as prep_nom,
           a.signe_le, cs.prenom as sig_prenom, cs.nom as sig_nom, a.effet_du, a.effet_au,
           a.publie_le, cu.prenom as pub_prenom, cu.nom as pub_nom,
           a.retire_le, cr.prenom as ret_prenom, cr.nom as ret_nom, a.motif_retrait, a.autorisation_id
    from acte_homologation a
    join document d on d.id = a.document_id
    join compte cp on cp.id = a.cree_par
    left join compte cs on cs.id = a.signe_par
    left join compte cu on cu.id = a.publie_par
    left join compte cr on cr.id = a.retire_par
    where a.dossier_id = ${dossierId}
    order by a.cree_le desc`;
  return l.map((x) => ({
    id: x.id,
    nature: x.nature,
    statut: x.statut,
    libelle: x.libelle,
    sigle: x.sigle,
    numero: x.numero,
    validiteMois: x.validite_mois,
    natureVariation: x.nature_variation,
    prix: x.prix,
    dureeMois: x.duree_mois,
    origine: x.origine,
    observations: x.observations,
    document: { id: x.document_id, numero: x.document_numero, etat: x.document_etat, annule: x.document_annule },
    prepare: { le: x.prepare_le, par: nom(x.prep_prenom, x.prep_nom)! },
    signe: x.signe_le ? { le: x.signe_le, par: nom(x.sig_prenom, x.sig_nom) ?? "" } : null,
    effet: x.effet_du ? { du: x.effet_du, au: x.effet_au } : null,
    publie: x.publie_le ? { le: x.publie_le, par: nom(x.pub_prenom, x.pub_nom) ?? "" } : null,
    retrait: x.retire_le ? { le: x.retire_le, par: nom(x.ret_prenom, x.ret_nom) ?? "", motif: x.motif_retrait ?? "" } : null,
    autorisationId: x.autorisation_id,
  }));
}

type LigneDemandeActe = {
  famille: Famille; autorisation_id: string | null; produit: unknown; formulaire: Record<string, unknown>;
  nature_variation: string | null; organisation_id: string | null; produit_id: string | null; origine: string | null;
};

async function demandeDe(sql: Executeur, dossierId: string): Promise<LigneDemandeActe> {
  const [d] = await sql<LigneDemandeActe[]>`
    select h.famille, h.autorisation_id, h.produit, h.formulaire, h.nature_variation, d.organisation_id, d.produit_id, h.origine
    from demande_homologation h join dossier d on d.id = h.dossier_id
    where h.dossier_id = ${dossierId}`;
  if (!d) throw new Introuvable();
  return d;
}

async function autorisationVisee(sql: Executeur, id: string, verrou = false): Promise<AutorisationVisee> {
  const [a] = verrou
    ? await sql<LigneAutorisation[]>`
        select a.id, a.numero, a.libelle, a.sigle, a.statut, a.delivree_le, a.expire_le, a.publiee_le, null::text as produit
        from autorisation a where a.id = ${id} for update`
    : await sql<LigneAutorisation[]>`
        select a.id, a.numero, a.libelle, a.sigle, a.statut, a.delivree_le, a.expire_le, a.publiee_le, p.nom as produit
        from autorisation a left join produit p on p.id = a.produit_id where a.id = ${id}`;
  if (!a) throw new Introuvable();
  return {
    id: a.id,
    numero: a.numero,
    libelle: a.libelle ?? "Autorisation de mise sur le marché",
    sigle: a.sigle ?? "AMM",
    statut: a.statut,
    delivreeLe: a.delivree_le,
    expireLe: a.expire_le,
    publieeLe: a.publiee_le,
    produit: a.produit,
  };
}
type LigneAutorisation = {
  id: string; numero: string; libelle: string | null; sigle: string | null; statut: string; delivree_le: string | null;
  expire_le: string | null; publiee_le: string | null; produit: string | null;
};

/** Prix grossiste hors taxe en vigueur au jour dit (le plus récent, à date égale le dernier inscrit). */
export async function prixEnVigueur(sql: Executeur, autorisationId: string, jour: string): Promise<{ montant: number; du: string } | null> {
  const [p] = await sql<{ montant: number; du: string }[]>`
    select montant, du from prix_autorisation where autorisation_id = ${autorisationId} and du <= ${jour}
    order by du desc, cree_le desc limit 1`;
  return p ?? null;
}

/** L'avis qui fonde l'acte : le dernier avis favorable appliqué au dossier, sinon le dernier appliqué. */
async function avisRetenu(sql: Executeur, dossierId: string, p: Parametre): Promise<EtatActes["avis"]> {
  const [a] = await sql<{ instance: string; sigle: string; date: string; avis: string }[]>`
    select i.libelle as instance, i.sigle, s.date::text as date, x.avis
    from point_seance x join seance s on s.id = x.seance_id join instance i on i.id = s.instance_id
    where x.dossier_id = ${dossierId} and x.traite_le is not null
    order by (x.issue = 'favorable') desc, x.traite_le desc limit 1`;
  if (!a) return null;
  return { ...a, avis: p.avis.find((v) => v.code === a.avis)?.libelle ?? a.avis };
}

/** Prix demandé : le premier champ « nombre » du formulaire d'une demande de prix. */
function prixDemande(t: TypeDemande, formulaire: Record<string, unknown>): number | null {
  if (t.famille !== "prix") return null;
  const c = t.champs.find((x) => x.nature === "nombre");
  const v = c ? Number(formulaire[c.code]) : Number.NaN;
  return Number.isInteger(v) && v > 0 ? v : null;
}

/** Objet d'une variation : le premier texte long du formulaire, sinon l'objet du dossier. */
function objetDeLaVariation(t: TypeDemande, formulaire: Record<string, unknown>, objet: string): string {
  const c = t.champs.find((x) => x.nature === "texte_long" || x.nature === "texte");
  const v = c ? formulaire[c.code] : null;
  return typeof v === "string" && v.trim() ? v.trim() : objet;
}

const GESTES_ACTE = new Set(["edition", "signature", "publication"]);

const statutEnClair = (s: string) => (STATUTS_AUTORISATION[s as StatutAutorisation] ?? s).toLowerCase();

/** Raison pour laquelle une mesure ne s'applique plus à l'autorisation (son statut a changé) ; nulle : elle s'applique. */
function mesureInapplicable(m: NatureMesure, a: Pick<AutorisationVisee, "numero" | "statut">): string | null {
  return STATUTS_DE_LA_MESURE[m].includes(a.statut) ? null : `L'AMM ${a.numero} est ${statutEnClair(a.statut)} : cette mesure ne s'y applique plus.`;
}

/** Ce que la fiche d'un dossier d'homologation montre de ses actes, à un agent qui le lit (pas à un expert désigné). */
export async function etatActes(sql: Sql, c: Compte, f: Fiche, jour: string): Promise<EtatActes | null> {
  if (f.fonction !== "rs" || c.espace !== "agents" || accesParDesignation(c, f.portee)) return null;
  const h = await ligneDemande(sql, f.id);
  if (!h || !h.depose_le) return null;
  const g = f.ouverte ? gesteDeLEtape(f.definition, f.etapeCode) : null;
  const geste = g && GESTES_ACTE.has(g) ? (g as EtatActes["geste"]) : null;
  const actes = await actesDu(sql, f.id);
  if (!geste && !actes.length) return null;
  const { parametre, type } = await reglagesDe(sql, h);
  const d = await demandeDe(sql, f.id);
  const nature = natureDeLaDemande(type.famille, type.mesure);
  const courant = actes.find((a) => a.statut !== "retire") ?? null;
  const autorisationId = courant?.autorisationId ?? d.autorisation_id;
  const delivre = ceQueDelivre(type);
  const peutAgir =
    !!geste &&
    !!f.ouverte &&
    peutAgirSurEtape(c, f.portee, f.ouverte.etape, ouverteDe(f.ouverte.ligne)) &&
    (geste !== "signature" || peutSignerActeHomologation(c));
  const modele = MODELES_ACTES[nature];
  const autorisation = autorisationId ? await autorisationVisee(sql, autorisationId) : null;
  return {
    nature,
    libelleNature: LIBELLES_NATURE_ACTE[nature],
    geste,
    peutAgir,
    courant,
    retires: actes.filter((a) => a.statut === "retire"),
    autorisation,
    delivre: delivre ? { libelle: delivre.libelle, sigle: delivre.sigle, validite: validiteEnClair(delivre.validite_mois) } : null,
    numeroReserve: actes.find((a) => a.nature === "delivrance")?.numero ?? null,
    naturesVariation: parametre.natures_variation,
    natureVariation: d.nature_variation,
    prixDemande: prixDemande(type, d.formulaire),
    prixActuel: d.autorisation_id ? await prixEnVigueur(sql, d.autorisation_id, jour) : null,
    avis: await avisRetenu(sql, f.id, parametre),
    origine: d.origine,
    mesureCaduque: type.mesure && autorisation && !courant?.signe ? mesureInapplicable(type.mesure, autorisation) : null,
    modeleManquant: geste === "edition" && (await modelesAbsents(sql, [modele])).length ? modele : null,
  };
}

// ── Gestes ──────────────────────────────────────────────────────────────

/** Le numéro d'une délivrance : celui déjà réservé au dossier (s'il est encore libre), sinon le suivant de l'année. */
async function numeroReserve(tx: Tx, pays: CodePays, dossierId: string, sigle: string, jour: string): Promise<string> {
  const libre = async (n: string) => {
    const [pris] = await tx`
      select 1 from autorisation where type = 'amm' and numero = ${n}
      union all select 1 from acte_homologation where sigle = ${sigle} and numero = ${n} and dossier_id <> ${dossierId}`;
    return !pris;
  };
  const [deja] = await tx<{ numero: string }[]>`
    select numero from acte_homologation where dossier_id = ${dossierId} and nature = 'delivrance' and sigle = ${sigle}
    order by cree_le desc limit 1`;
  if (deja && (await libre(deja.numero))) return deja.numero;
  const annee = Number(jour.slice(0, 4));
  for (let i = 0; i < 50; i++) {
    const [c] = await tx<{ dernier: number }[]>`
      insert into compteur_autorisation (sigle, annee, dernier) values (${sigle}, ${annee}, 1)
      on conflict (sigle, annee) do update set dernier = compteur_autorisation.dernier + 1
      returning dernier`;
    const n = numeroAutorisation(pays, sigle, annee, c!.dernier);
    if (await libre(n)) return n;
  }
  throw new Error("Numérotation des autorisations : cinquante numéros déjà pris d'affilée.");
}

const dosage = (s: { dci: string; dosage: number | string | null; unite: string | null }) =>
  [s.dci, s.dosage === null ? null : String(s.dosage).replace(".", ","), s.unite].filter(Boolean).join(" ");

/** Champs produit.* d'un produit déclaré (pas encore au référentiel), et fabricant et présentations d'un produit inscrit. */
async function valeursProduit(tx: Tx, d: LigneDemandeActe): Promise<Partial<Record<Champ, string>>> {
  if (!d.produit_id) {
    const p = schemaProduitDeclare.safeParse(d.produit);
    if (!p.success) return {};
    return {
      "produit.nom": p.data.nom,
      "produit.forme": p.data.forme,
      "produit.voie": p.data.voie,
      "produit.code_atc": p.data.code_atc,
      "produit.substances": p.data.substances.map((s) => dosage({ dci: s.dci, dosage: s.dosage, unite: s.unite || null })).join(" ; "),
      "produit.fabricant": [`${p.data.fabricant.raison_sociale} (${p.data.fabricant.pays})`, p.data.fabricant.site].filter(Boolean).join(", "),
      "produit.presentations": p.data.presentations.join("\n"),
    };
  }
  const fab = await tx<{ raison_sociale: string; pays: string; adresse: string | null }[]>`
    select o.raison_sociale, o.pays, o.adresse from produit_fabricant f join organisation o on o.id = f.organisation_id
    where f.produit_id = ${d.produit_id} and f.operation = 'fabrication' order by o.raison_sociale`;
  const pres = await tx<{ libelle: string }[]>`select libelle from presentation where produit_id = ${d.produit_id} and statut = 'active' order by cree_le`;
  return {
    "produit.fabricant": fab.map((o) => [`${o.raison_sociale} (${o.pays})`, o.adresse].filter(Boolean).join(", ")).join(" ; "),
    "produit.presentations": pres.map((x) => x.libelle).join("\n"),
  };
}

/**
 * Prépare l'acte de la demande accordée, depuis le dossier : document au
 * parapheur, numéro réservé pour une délivrance ; la suite « acte préparé »
 * du circuit est franchie.
 */
export async function preparerActe(ctx: ContexteActes, numero: string, etapeLue: string, brut: unknown): Promise<Resultat<{ acte: string }>> {
  return ctx.sql.begin(async (tx): Promise<Resultat<{ acte: string }>> => {
    const k = await cadre(tx, ctx.compte, numero, etapeLue, ["edition"]);
    exigerAgentDeLEtape(ctx.compte, k);
    const d = await demandeDe(tx, k.f.id);
    const nature = natureDeLaDemande(d.famille, k.type.mesure);
    const [vivant] = await tx`select 1 from acte_homologation where dossier_id = ${k.f.id} and statut <> 'retire'`;
    if (vivant) throw new ErreurMetier("Un acte est déjà préparé pour ce dossier : rechargez la page.");
    const modele = MODELES_ACTES[nature];
    if ((await modelesAbsents(tx, [modele])).length) {
      throw new ErreurMetier(`Modèle de document manquant (${modele}) : publiez-le dans Paramétrage → Modèles de documents, fonction Homologation, puis recommencez.`);
    }
    const r = controlerPreparation(nature, k.parametre, brut, { nature_variation: d.nature_variation, prix_demande: prixDemande(k.type, d.formulaire) });
    if (!r.ok) return { ok: false, erreurs: { _: r.erreur } };
    const s = r.saisie;
    const a = d.autorisation_id ? await autorisationVisee(tx, d.autorisation_id) : null;
    if (nature !== "delivrance" && !a) throw new Error("Demande sur autorisation sans autorisation visée.");
    if (a && (a.statut === "retiree" || a.statut === "refusee")) throw new ErreurMetier(`L'autorisation ${a.numero} est retirée : aucun acte ne s'y applique plus.`);
    const caduque = k.type.mesure && a ? mesureInapplicable(k.type.mesure, a) : null;
    if (caduque) throw new ErreurMetier(caduque);

    const delivre = ceQueDelivre(k.type);
    if ((nature === "delivrance" || nature === "renouvellement") && !delivre) {
      throw new ErreurMetier("Le type de cette demande ne dit pas ce qu'il délivre ni pour combien de temps : l'agence doit compléter ses réglages (Paramétrage → Homologation).");
    }
    const numeroAut = nature === "delivrance" ? await numeroReserve(tx, ctx.pays, k.f.id, delivre!.sigle, ctx.jour) : null;
    const avis = await avisRetenu(tx, k.f.id, k.parametre);
    const prixActuel = a ? await prixEnVigueur(tx, a.id, ctx.jour) : null;
    const natureVar = s.nature_variation ? k.parametre.natures_variation.find((n) => n.code === s.nature_variation) : null;

    const complements: Partial<Record<Champ, string>> = { ...(await valeursProduit(tx, d)), "acte.observations": s.observations };
    if (nature === "delivrance") {
      Object.assign(complements, { "acte.autorisation": delivre!.libelle, "acte.sigle": delivre!.sigle, "acte.numero": numeroAut! });
    } else if (a) {
      Object.assign(complements, {
        "acte.autorisation": a.libelle,
        "acte.sigle": a.sigle,
        "acte.numero": a.numero,
        "acte.delivree_le": formatDate(a.delivreeLe),
        "acte.expire_le": formatDate(a.expireLe),
      });
    }
    if (delivre && (nature === "delivrance" || nature === "renouvellement")) complements["acte.validite"] = validiteEnClair(delivre.validite_mois);
    if (avis) Object.assign(complements, { "acte.instance": `${avis.instance} (${avis.sigle})`, "acte.seance": formatDate(avis.date), "acte.avis": avis.avis });
    if (natureVar) Object.assign(complements, { "acte.variation": natureVar.libelle, "acte.objet": objetDeLaVariation(k.type, d.formulaire, k.f.objet) });
    if (s.prix) {
      Object.assign(complements, { "acte.prix": montantEnClair(s.prix), "acte.prix_precedent": prixActuel ? montantEnClair(prixActuel.montant) : "non enregistré" });
    }
    if (k.type.mesure) {
      Object.assign(complements, { "acte.origine": d.origine ?? "", "acte.objet": objetDeLaVariation(k.type, d.formulaire, k.f.objet) });
      if (nature === "suspension") complements["acte.mesure_duree"] = dureeSuspensionEnClair(s.duree_mois);
    }

    const doc = await demanderDocument(tx, {
      pays: ctx.pays,
      origine: ctx.origine,
      dossierId: k.f.id,
      modeleCode: modele,
      compteId: ctx.compte.id,
      jour: ctx.jour,
      etapeDossierId: k.f.ouverte!.ligne.id,
      decision: LIBELLES_NATURE_ACTE[nature],
      motif: s.observations || null,
      complements,
    });
    const [x] = await tx<{ id: string }[]>`
      insert into acte_homologation (dossier_id, nature, autorisation_id, libelle, sigle, numero, validite_mois, nature_variation, prix,
                                     duree_mois, origine, observations, document_id, statut, prepare_le, cree_par)
      values (${k.f.id}, ${nature}, ${nature === "delivrance" ? null : a!.id},
              ${nature === "delivrance" ? delivre!.libelle : null}, ${nature === "delivrance" ? delivre!.sigle : null}, ${numeroAut},
              ${nature === "delivrance" || nature === "renouvellement" ? delivre!.validite_mois : null},
              ${s.nature_variation}, ${s.prix}, ${s.duree_mois}, ${k.type.mesure ? (d.origine ?? "Agence") : null},
              ${s.observations}, ${doc.id}, 'prepare', ${ctx.jour}, ${ctx.compte.id})
      returning id`;
    if (nature === "variation" && !d.nature_variation) {
      await tx`update demande_homologation set nature_variation = ${s.nature_variation} where dossier_id = ${k.f.id}`;
    }
    const qui = quiDe(ctx);
    const av = await avancer(tx, k, "acte_prepare", qui, null);
    await journaliser(tx, [
      doc.evenement,
      ...av.evenements,
      evenementInstruction(qui, k, {
        operation: "acte_prepare",
        nature,
        document: doc.numero,
        ...(numeroAut ? { autorisation: numeroAut } : a ? { autorisation: a.numero } : {}),
        ...(s.nature_variation ? { nature_variation: s.nature_variation } : {}),
        ...(s.prix ? { prix: s.prix } : {}),
        ...(nature === "suspension" ? { duree_mois: s.duree_mois } : {}),
      }),
    ]);
    return { ok: true, documents: [doc.id, ...av.documents], acte: x!.id };
  });
}

type ActeVerrouille = {
  id: string; nature: NatureActe; statut: StatutActe; autorisation_id: string | null; libelle: string | null; sigle: string | null;
  numero: string | null; validite_mois: number | null; nature_variation: string | null; prix: number | null; document_id: string;
  prepare_le: string; signe_le: string | null; duree_mois: number | null; origine: string | null;
};

async function acteVivant(tx: Tx, dossierId: string, attendus: readonly StatutActe[]): Promise<ActeVerrouille> {
  const [x] = await tx<ActeVerrouille[]>`
    select id, nature, statut, autorisation_id, libelle, sigle, numero, validite_mois, nature_variation, prix, document_id, prepare_le, signe_le,
           duree_mois, origine
    from acte_homologation where dossier_id = ${dossierId} and statut <> 'retire' for update`;
  if (!x || !attendus.includes(x.statut)) throw new ErreurMetier("L'acte a changé entre-temps : rechargez la page avant d'agir.");
  return x;
}

function exigerSignataire(c: Compte, k: Cadre): void {
  if (!peutSignerActeHomologation(c)) throw new Introuvable();
  exigerAgentDeLEtape(c, k);
}

/** Inscrit le produit déclaré au référentiel : substances, fabricant (repris s'il existe déjà), présentations. */
async function inscrireProduit(tx: Tx, p: ProduitDeclare, titulaireId: string | null, compteId: string): Promise<string> {
  const [x] = await tx<{ id: string }[]>`
    insert into produit (nom, categorie, titulaire_id, forme, voie, code_atc, cree_par)
    values (${p.nom}, 'medicament', ${titulaireId}, ${p.forme}, ${p.voie || null}, ${p.code_atc || null}, ${compteId})
    returning id`;
  for (const [i, s] of p.substances.entries()) {
    await tx`insert into produit_substance (produit_id, rang, dci, dosage, unite) values (${x!.id}, ${i + 1}, ${s.dci}, ${s.dosage}, ${s.unite || null})`;
  }
  const [o] = await tx<{ id: string; fabricant: boolean }[]>`
    select id, 'fabricant' = any(types) as fabricant from organisation
    where lower(raison_sociale) = lower(${p.fabricant.raison_sociale}) and pays = ${p.fabricant.pays}
    order by cree_le limit 1`;
  let fabricantId = o?.id;
  if (!fabricantId) {
    const [n] = await tx<{ id: string }[]>`
      insert into organisation (types, raison_sociale, pays, adresse, cree_par)
      values (${["fabricant"]}, ${p.fabricant.raison_sociale}, ${p.fabricant.pays}, ${p.fabricant.site || null}, ${compteId})
      returning id`;
    fabricantId = n!.id;
  } else if (!o!.fabricant) {
    await tx`update organisation set types = array_append(types, 'fabricant') where id = ${fabricantId}`;
  }
  await tx`insert into produit_fabricant (produit_id, organisation_id, operation) values (${x!.id}, ${fabricantId}, 'fabrication') on conflict do nothing`;
  for (const l of p.presentations) await tx`insert into presentation (produit_id, libelle) values (${x!.id}, ${l})`;
  return x!.id;
}

type Effet = { autorisationId: string; effet: { du: string; au: string | null } | null; details: Record<string, unknown> };

/**
 * L'acte prend effet à sa signature : l'autorisation naît, est renouvelée,
 * voit sa variation ou son prix inscrits, est suspendue, retirée, ou sa
 * suspension levée.
 */
async function appliquer(tx: Tx, ctx: ContexteActes, k: Cadre, x: ActeVerrouille, le: string): Promise<Effet> {
  const vie = async (autorisationId: string, statut: string, expire: string | null, details: Record<string, unknown>) => {
    await tx`
      insert into vie_autorisation (autorisation_id, nature, le, statut, expire_le, acte_id, dossier_id, details, cree_par)
      values (${autorisationId}, ${x.nature}, ${le}, ${statut}, ${expire}, ${x.id}, ${k.f.id}, ${tx.json(details as never)}, ${ctx.compte.id})`;
  };
  if (x.nature === "delivrance") {
    const d = await demandeDe(tx, k.f.id);
    let produitId = d.produit_id;
    if (!produitId) {
      const p = schemaProduitDeclare.safeParse(d.produit);
      if (!p.success) throw new ErreurMetier("L'identification du produit déclarée est incomplète : l'acte ne peut pas prendre effet.");
      produitId = await inscrireProduit(tx, p.data, d.organisation_id, ctx.compte.id);
      await tx`update dossier set produit_id = ${produitId} where id = ${k.f.id}`;
    }
    const [pris] = await tx`select 1 from autorisation where type = 'amm' and numero = ${x.numero}`;
    if (pris) throw new ErreurMetier(`Le numéro ${x.numero} a été saisi entre-temps au référentiel : renvoyez l'acte au rédacteur, qui le préparera sous un autre numéro.`);
    const p = periodeDelivrance(le, x.validite_mois!);
    const [a] = await tx<{ id: string }[]>`
      insert into autorisation (type, numero, libelle, sigle, organisation_id, produit_id, dossier_id, statut, delivree_le, expire_le, cree_par)
      values ('amm', ${x.numero}, ${x.libelle}, ${x.sigle}, ${d.organisation_id}, ${produitId}, ${k.f.id}, 'valide', ${p.du}, ${p.au}, ${ctx.compte.id})
      returning id`;
    const details = { numero: x.numero, du: p.du, au: p.au };
    await vie(a!.id, "valide", p.au, details);
    return { autorisationId: a!.id, effet: p, details };
  }
  const a = await autorisationVisee(tx, x.autorisation_id!, true);
  if (a.statut === "retiree" || a.statut === "refusee") throw new ErreurMetier(`L'autorisation ${a.numero} a été retirée entre-temps : cet acte ne peut plus prendre effet.`);
  if (x.nature === "renouvellement") {
    const p = periodeRenouvellement(le, a.expireLe, x.validite_mois!);
    const statut = a.statut === "expiree" ? "valide" : a.statut;
    await tx`update autorisation set expire_le = ${p.au}, statut = ${statut} where id = ${a.id}`;
    const details = { numero: a.numero, du: p.du, au: p.au, precedente: a.expireLe };
    await vie(a.id, statut, p.au, details);
    return { autorisationId: a.id, effet: p, details };
  }
  if (x.nature === "variation") {
    const n = k.parametre.natures_variation.find((v) => v.code === x.nature_variation);
    const d = await demandeDe(tx, k.f.id);
    const details = { numero: a.numero, nature: x.nature_variation, libelle: n?.libelle ?? x.nature_variation, majeure: n?.majeure ?? null, objet: objetDeLaVariation(k.type, d.formulaire, k.f.objet) };
    await vie(a.id, a.statut, a.expireLe, details);
    return { autorisationId: a.id, effet: null, details };
  }
  if (x.nature === "prix") {
    const precedent = await prixEnVigueur(tx, a.id, le);
    await tx`insert into prix_autorisation (autorisation_id, montant, du, acte_id, cree_par) values (${a.id}, ${x.prix}, ${le}, ${x.id}, ${ctx.compte.id})`;
    const details = { numero: a.numero, montant: x.prix, precedent: precedent?.montant ?? null };
    await vie(a.id, a.statut, a.expireLe, details);
    return { autorisationId: a.id, effet: null, details };
  }
  const caduque = mesureInapplicable(x.nature as NatureMesure, a);
  if (caduque) throw new ErreurMetier(`${caduque} Renvoyez l'acte au rédacteur.`);
  if (x.nature === "suspension") {
    const jusquau = finSuspension(le, x.duree_mois);
    await tx`update autorisation set statut = 'suspendue', suspension_fin = ${jusquau} where id = ${a.id}`;
    const details = { numero: a.numero, du: le, jusquau, duree_mois: x.duree_mois, origine: x.origine };
    await vie(a.id, "suspendue", a.expireLe, details);
    return { autorisationId: a.id, effet: { du: le, au: jusquau }, details };
  }
  if (x.nature === "retrait") {
    await tx`update autorisation set statut = 'retiree', suspension_fin = null where id = ${a.id}`;
    const details = { numero: a.numero, avant: a.statut, origine: x.origine };
    await vie(a.id, "retiree", a.expireLe, details);
    return { autorisationId: a.id, effet: null, details };
  }
  // Levée : l'autorisation retrouve sa validité, ou expire si son terme est passé pendant la suspension.
  const statut = a.expireLe && a.expireLe < le ? "expiree" : "valide";
  await tx`update autorisation set statut = ${statut}, suspension_fin = null where id = ${a.id}`;
  const details = { numero: a.numero, statut, origine: x.origine };
  await vie(a.id, statut, a.expireLe, details);
  return { autorisationId: a.id, effet: null, details };
}

/** Le signataire atteste sa signature manuscrite de l'acte, à sa date : l'acte prend effet. */
export async function signerActe(ctx: ContexteActes, numero: string, etapeLue: string, brut: unknown): Promise<Resultat> {
  const s = schemaSignature.safeParse(brut);
  if (!s.success) return { ok: false, erreurs: { le: s.error.issues[0]!.message } };
  if (s.data.le > ctx.jour) return { ok: false, erreurs: { le: "La date de signature ne peut pas être dans le futur." } };
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadre(tx, ctx.compte, numero, etapeLue, ["signature"]);
    exigerSignataire(ctx.compte, k);
    const x = await acteVivant(tx, k.f.id, ["prepare"]);
    if (s.data.le < x.prepare_le) return { ok: false, erreurs: { le: "La signature ne peut pas précéder la préparation de l'acte." } };
    const [doc] = await tx<{ etat: string; numero: string }[]>`select etat, numero from document where id = ${x.document_id}`;
    if (doc?.etat !== "pret") throw new ErreurMetier("Le document de l'acte n'est pas encore produit : lisez-le avant de signer, dans un instant.");
    const e = await appliquer(tx, ctx, k, x, s.data.le);
    await tx`
      update acte_homologation set statut = 'signe', signe_le = ${s.data.le}, signe_par = ${ctx.compte.id},
        effet_du = ${e.effet?.du ?? null}, effet_au = ${e.effet?.au ?? null}, autorisation_id = ${e.autorisationId}
      where id = ${x.id}`;
    const qui = quiDe(ctx);
    const av = await avancer(tx, k, "acte_signe", qui, null);
    await journaliser(tx, [
      ...av.evenements,
      evenementInstruction(qui, k, { operation: "acte_signe", nature: x.nature, document: doc.numero, le: s.data.le, ...e.details }),
    ]);
    return { ok: true, documents: av.documents };
  });
}

/** Le signataire renvoie l'acte au rédacteur, avec un motif : l'acte est retiré, son document annulé. */
export async function renvoyerActe(ctx: ContexteActes, numero: string, etapeLue: string, brut: unknown): Promise<Resultat> {
  const s = schemaRetraitActe.safeParse(brut);
  if (!s.success) return { ok: false, erreurs: { motif: s.error.issues[0]!.message } };
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadre(tx, ctx.compte, numero, etapeLue, ["signature"]);
    exigerSignataire(ctx.compte, k);
    const x = await acteVivant(tx, k.f.id, ["prepare"]);
    const [doc] = await tx<{ etat: string; numero: string }[]>`select etat, numero from document where id = ${x.document_id} for update`;
    if (doc?.etat === "en_preparation") throw new ErreurMetier("Le document est encore en préparation : réessayez dans un instant.");
    if (doc?.etat === "pret") {
      await tx`
        update document set annule_le = now(), annule_par = ${ctx.compte.id}, motif_annulation = ${`Acte renvoyé au rédacteur : ${s.data.motif}`}
        where id = ${x.document_id} and annule_le is null`;
    }
    await tx`update acte_homologation set statut = 'retire', retire_le = now(), retire_par = ${ctx.compte.id}, motif_retrait = ${s.data.motif} where id = ${x.id}`;
    const qui = quiDe(ctx);
    const av = await avancer(tx, k, "acte_renvoye", qui, s.data.motif);
    await journaliser(tx, [...av.evenements, evenementInstruction(qui, k, { operation: "acte_renvoye", nature: x.nature, document: doc?.numero, motif: s.data.motif })]);
    return { ok: true, documents: av.documents };
  });
}

/** Notifie l'acte signé au titulaire et inscrit l'autorisation au répertoire public. */
export async function publierActe(ctx: ContexteActes, numero: string, etapeLue: string, brut: unknown): Promise<Resultat> {
  const s = schemaPublication.safeParse(brut);
  if (!s.success) return { ok: false, erreurs: { le: s.error.issues[0]!.message } };
  if (s.data.le > ctx.jour) return { ok: false, erreurs: { le: "La date de notification ne peut pas être dans le futur." } };
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadre(tx, ctx.compte, numero, etapeLue, ["publication"]);
    exigerAgentDeLEtape(ctx.compte, k);
    const x = await acteVivant(tx, k.f.id, ["signe"]);
    if (s.data.le < x.signe_le!) return { ok: false, erreurs: { le: "La notification ne peut pas précéder la signature." } };
    await tx`update acte_homologation set statut = 'publie', publie_le = ${s.data.le}, publie_par = ${ctx.compte.id} where id = ${x.id}`;
    const [a] = await tx<{ numero: string; inscrite: boolean }[]>`
      update autorisation set publiee_le = coalesce(publiee_le, ${s.data.le}) where id = ${x.autorisation_id}
      returning numero, publiee_le = ${s.data.le} as inscrite`;
    const [doc] = await tx<{ numero: string }[]>`select numero from document where id = ${x.document_id}`;
    const titre = `${LIBELLES_NATURE_ACTE[x.nature]} · ${a!.numero} · ${k.f.numero}`;
    await tx`
      insert into notification (compte_id, dossier_id, type, titre)
      select demandeur_id, id, 'document', ${titre} from dossier where id = ${k.f.id} and demandeur_id is not null`;
    await prevenirRepresentants(tx, k, "document", titre);
    const qui = quiDe(ctx);
    const av = await avancer(tx, k, "acte_publie", qui, null);
    const evenements: Evenement[] = [
      ...av.evenements,
      evenementInstruction(qui, k, { operation: "acte_publie", nature: x.nature, document: doc!.numero, autorisation: a!.numero, le: s.data.le, repertoire: a!.inscrite }),
    ];
    await journaliser(tx, evenements);
    return { ok: true, documents: av.documents };
  });
}

// ── Parapheur ───────────────────────────────────────────────────────────

export type ActeAuParapheur = {
  id: string;
  dossier: string;
  etape: string;
  nature: NatureActe;
  /** Produit et titulaire. */
  objet: string;
  autorisation: string | null;
  document: { id: string; numero: string; etat: string };
  prepareLe: Date;
  signe: { le: string; par: string } | null;
};

/**
 * Actes de l'homologation au parapheur du signataire : ceux qu'il peut signer
 * maintenant (étape de signature ouverte, qui lui revient), puis ceux signés
 * depuis `depuis`.
 */
export async function actesAuParapheur(sql: Sql, c: Compte, depuis: string): Promise<ActeAuParapheur[]> {
  if (c.espace !== "agents" || !peutSignerActeHomologation(c)) return [];
  const l = await sql<{
    id: string; statut: StatutActe; nature: NatureActe; numero_acte: string | null; dossier: string; objet: string; organisation: string | null;
    autorisation: string | null; document_id: string; document_numero: string; document_etat: string; cree_le: Date;
    signe_le: string | null; sig_prenom: string | null; sig_nom: string | null;
  }[]>`
    select a.id, a.statut, a.nature, a.numero as numero_acte, d.numero as dossier, d.objet, o.raison_sociale as organisation,
           coalesce(a.numero, z.numero) as autorisation, x.id as document_id, x.numero as document_numero, x.etat as document_etat,
           a.cree_le, a.signe_le, s.prenom as sig_prenom, s.nom as sig_nom
    from acte_homologation a
    join dossier d on d.id = a.dossier_id
    join document x on x.id = a.document_id
    left join organisation o on o.id = d.organisation_id
    left join autorisation z on z.id = a.autorisation_id
    left join compte s on s.id = a.signe_par
    where a.statut = 'prepare' or (a.statut in ('signe', 'publie') and a.signe_le >= ${depuis})
    order by a.cree_le`;
  const r: ActeAuParapheur[] = [];
  for (const x of l) {
    let etape = "";
    if (x.statut === "prepare") {
      // Seuls les actes dont l'étape de signature est ouverte et revient au compte.
      const f = await chargerFiche(sql, x.dossier);
      if (!f?.ouverte || gesteDeLEtape(f.definition, f.etapeCode) !== "signature") continue;
      if (!peutAgirSurEtape(c, f.portee, f.ouverte.etape, ouverteDe(f.ouverte.ligne))) continue;
      etape = f.etapeCode;
    }
    r.push({
      id: x.id,
      dossier: x.dossier,
      etape,
      nature: x.nature,
      objet: [x.objet, x.organisation].filter(Boolean).join(" · "),
      autorisation: x.autorisation,
      document: { id: x.document_id, numero: x.document_numero, etat: x.document_etat },
      prepareLe: x.cree_le,
      signe: x.signe_le ? { le: x.signe_le, par: nom(x.sig_prenom, x.sig_nom) ?? "" } : null,
    });
  }
  return r;
}
