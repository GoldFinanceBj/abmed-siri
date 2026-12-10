import "server-only";
import type postgres from "postgres";
import {
  peutDeposerPourTitulaire,
  peutLireDossier,
  peutOuvrirDemarche,
  peutPreparerDemarche,
  peutVoirFonction,
  type CanalDemande,
  type Compte,
  type PorteeRepresentation,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser, type Evenement } from "@/lib/journal";
import { schemaDefinition, type Definition } from "@/modules/circuits/definition";
import { franchirTx, preparerDossier } from "@/modules/circuits/moteur";
import { parametreEnVigueur, parametreVersion } from "@/modules/demarches/parametrage";
import {
  circuitPret,
  DECLENCHEUR_DEPOT,
  ECRANS,
  estFonctionDemarche,
  manquesAuDepot,
  modeOuverture,
  objetDeLaDemarche,
  type FonctionDemarche,
  type Parametre,
  type Presence,
  type TypeDemarche,
} from "@/modules/demarches/regles";
import { ESSAIS_PAR_DEFAUT } from "@/modules/demarches/laboratoire-regles";
import { chargerFiche, type Fiche } from "@/modules/dossiers/fiche";
import { controlerFormulaire, piecesAttendues, type EtatPiece, type ValeursFormulaire } from "@/modules/homologation/depot-regles";

// Démarches des six autres fonctions (lot 6, #6a ; FON-01, PAR-09). Un type
// de démarche, réglé sans code (Paramétrage → Démarches), dit sa fonction,
// son circuit, ce sur quoi elle porte, son formulaire et ses pièces. Au
// portail, l'usager l'ouvre en son nom ou sous une représentation d'une
// organisation, la complète puis la dépose : le déclencheur
// « demarche_deposee » fait franchir l'étape initiale. À l'agence, un agent
// qui tient le droit d'ouverture de la fonction l'ouvre pour un demandeur
// (reçue hors plateforme, même chemin) ou d'office, quand l'étape initiale
// est à l'agence : la démarche part aussitôt. Au portail, on ne désigne que
// les établissements et produits de l'organisation représentée.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export type Contexte = { sql: Sql; compte: Compte; jour: string; adresseIp?: string | null };

// ── Types ouverts ───────────────────────────────────────────────────────

async function circuitDuType(sql: Executeur, t: TypeDemarche): Promise<{ code: string; definition: Definition } | string> {
  if (!t.circuit) return "aucun circuit";
  const [v] = await sql<{ definition: unknown; fonction: string }[]>`
    select cv.definition, c.fonction from circuit c join circuit_version cv on cv.circuit_id = c.id
    where c.code = ${t.circuit} and cv.statut = 'publiee'`;
  if (!v) return "son circuit n'a pas de version publiée";
  const def = schemaDefinition.parse(v.definition);
  return circuitPret(def, v.fonction, t) ?? { code: t.circuit, definition: def };
}

export type TypeOuvert = {
  type: TypeDemarche;
  /** « depot » : se complète puis se dépose ; « office » : part dès son ouverture (agence seulement). */
  mode: "depot" | "office" | null;
  /** Raison pour laquelle on ne peut pas l'ouvrir ; nulle : ouvert. */
  ferme: string | null;
};

/**
 * Types de la version en vigueur qu'un compte peut ouvrir : au portail, ceux
 * qui se déposent en ligne ; à l'agence, ceux des fonctions dont il tient le
 * droit d'ouverture (une seule si `fonction` est donnée).
 */
export async function typesOuverts(sql: Executeur, c: Compte, fonction?: FonctionDemarche): Promise<{ version: { id: string; numero: number } | null; types: TypeOuvert[] }> {
  const v = await parametreEnVigueur(sql);
  if (!v) return { version: null, types: [] };
  const portail = c.espace === "usagers";
  const types: TypeOuvert[] = [];
  for (const t of v.parametre.types) {
    if (fonction && t.fonction !== fonction) continue;
    if (portail ? !t.en_ligne : !peutOuvrirDemarche(c, t.fonction)) continue;
    const ci = await circuitDuType(sql, t);
    types.push(
      typeof ci === "string"
        ? { type: t, mode: null, ferme: `l'agence n'a pas fini de la régler (${ci})` }
        : { type: t, mode: modeOuverture(ci.definition), ferme: null },
    );
  }
  return { version: { id: v.id, numero: v.numero }, types };
}

// ── Ce sur quoi porte la démarche ───────────────────────────────────────

type RepresentationLue = PorteeRepresentation & { id: string; organisation_id: string; produits: string[] | null };

async function representation(sql: Executeur, id: string): Promise<RepresentationLue | null> {
  const [r] = await sql<RepresentationLue[]>`
    select id, organisation_id, compte_id, qualite, produits, debut, fin from representation where id = ${id}`;
  return r ?? null;
}

export type ChoixDemarche = {
  organisations: { id: string; libelle: string }[];
  etablissements: { id: string; libelle: string; organisation_id: string | null }[];
  produits: { id: string; libelle: string; organisation_id: string | null }[];
};

/**
 * Ce qu'un compte peut désigner en ouvrant une démarche : à l'agence, tout le
 * référentiel actif ; au portail, les organisations qu'il représente, leurs
 * établissements et leurs produits (titulaire, ou AMM détenue), dans le
 * périmètre de sa représentation.
 */
export async function choixDemarche(sql: Executeur, c: Compte): Promise<ChoixDemarche> {
  if (c.espace === "agents") {
    const [organisations, etablissements, produits] = await Promise.all([
      sql<{ id: string; libelle: string }[]>`
        select id, raison_sociale || coalesce(' (' || sigle || ')', '') as libelle from organisation where actif order by lower(raison_sociale) limit 5000`,
      sql<{ id: string; libelle: string; organisation_id: string | null }[]>`
        select id, nom || coalesce(' · ' || commune, '') as libelle, organisation_id from etablissement
        where statut <> 'ferme' order by lower(nom) limit 5000`,
      sql<{ id: string; libelle: string; organisation_id: string | null }[]>`
        select id, nom || coalesce(' · ' || forme, '') as libelle, titulaire_id as organisation_id from produit order by lower(nom), forme limit 5000`,
    ]);
    return { organisations, etablissements, produits };
  }
  const reps = await sql<{ id: string; organisation_id: string; libelle: string; produits: string[] | null }[]>`
    select r.id, r.organisation_id, coalesce(o.sigle, o.raison_sociale) as libelle, r.produits
    from representation r join organisation o on o.id = r.organisation_id
    where r.compte_id = ${c.id} and r.debut <= now() and (r.fin is null or r.fin > now()) and o.actif
    order by o.raison_sociale`;
  if (!reps.length) return { organisations: [], etablissements: [], produits: [] };
  const orgs = reps.map((r) => r.organisation_id);
  const [etablissements, produits] = await Promise.all([
    sql<{ id: string; libelle: string; organisation_id: string | null }[]>`
      select id, nom || coalesce(' · ' || commune, '') as libelle, organisation_id from etablissement
      where organisation_id in ${sql(orgs)} and statut <> 'ferme' order by lower(nom)`,
    sql<{ id: string; libelle: string; organisation_id: string }[]>`
      select distinct p.id, p.nom || coalesce(' · ' || p.forme, '') as libelle, o.id as organisation_id, lower(p.nom) as tri
      from produit p join organisation o on o.id in ${sql(orgs)}
      where p.titulaire_id = o.id
         or exists (select 1 from autorisation a where a.produit_id = p.id and a.type = 'amm' and a.organisation_id = o.id)
      order by tri`,
  ]);
  const perimetre = new Map(reps.map((r) => [r.organisation_id, r.produits]));
  return {
    // Au portail, une organisation se désigne par la représentation sous laquelle on agit.
    organisations: reps.map((r) => ({ id: r.id, libelle: r.libelle })),
    etablissements,
    produits: produits
      .filter((p) => {
        const l = perimetre.get(p.organisation_id);
        return !l || l.includes(p.id);
      })
      .map(({ id, libelle, organisation_id }) => ({ id, libelle, organisation_id })),
  };
}

// ── Ouverture ───────────────────────────────────────────────────────────

export type OuvertureDemarche = {
  typeCode: string;
  /** Au portail : la représentation sous laquelle le compte agit (absente : en son nom). */
  representationId?: string | null;
  /** À l'agence : l'organisation demanderesse. */
  organisationId?: string | null;
  etablissementId?: string | null;
  produitId?: string | null;
  /** Précision portée par l'objet du dossier (« Pharmacie du Lac », « Lot 24A118 »…). */
  precision?: string | null;
  formulaire?: Record<string, unknown>;
};

async function listesDuType(sql: Executeur, t: Pick<TypeDemarche, "champs">): Promise<Map<string, Set<string>>> {
  const noms = [...new Set(t.champs.flatMap((c) => (c.liste ? [c.liste] : [])))];
  const m = new Map<string, Set<string>>(noms.map((n) => [n, new Set<string>()]));
  if (!noms.length) return m;
  const l = await sql<{ liste: string; code: string }[]>`select liste, code from nomenclature where liste in ${sql(noms)} and actif`;
  for (const x of l) m.get(x.liste)!.add(x.code);
  return m;
}

const premiereErreur = (e: Record<string, string>) => Object.values(e)[0] ?? "Formulaire incomplet.";

function exiger(presence: Presence, valeur: string | null, message: string): void {
  if (presence === "requise" && !valeur) throw new ErreurMetier(message);
}

/**
 * Ouvre une démarche : contrôles, dossier à l'étape initiale du circuit du
 * type, démarche rattachée. D'office (étape initiale à l'agence), elle est
 * déposée à son ouverture, son formulaire complet ; les pièces se joignent
 * ensuite au dossier.
 */
export async function ouvrirDemarche(ctx: Contexte, o: OuvertureDemarche): Promise<{ numero: string; mode: "depot" | "office" }> {
  return ctx.sql.begin(async (tx) => {
    const r = await ouvrirDemarcheTx(tx as Tx, ctx, o);
    await journaliser(tx, r.evenements);
    return { numero: r.numero, mode: r.mode };
  });
}

/** Ce qu'une demande d'analyse ouverte par une autre fonction reçoit d'elle (prélèvement d'une campagne). */
export type AnalyseDemandee = { origineId: string; designation: string; lot: string | null };

/**
 * Ouverture dans la transaction de l'appelant, qui écrit les événements rendus
 * avec les siens, en dernier. `office` : ouverte par le geste d'une autre
 * fonction, qui a contrôlé son propre droit (un prélèvement confié au
 * laboratoire par l'agent de la campagne) ; le type doit alors s'ouvrir d'office.
 */
export async function ouvrirDemarcheTx(
  tx: Tx,
  ctx: Contexte,
  o: OuvertureDemarche,
  office?: { analyse: AnalyseDemandee },
): Promise<{ numero: string; mode: "depot" | "office"; dossierId: string; evenements: Evenement[] }> {
  const portail = ctx.compte.espace === "usagers";
  {
    const v = await parametreEnVigueur(tx);
    if (!v) throw new ErreurMetier("L'agence n'a pas encore publié ses réglages des démarches : aucune démarche ne peut être ouverte.");
    const t = v.parametre.types.find((x) => x.code === o.typeCode);
    if (!t) throw new ErreurMetier("Ce type de démarche n'existe plus : rechargez la page.");
    if (office) {
      if (portail || t.effet !== "analyse") throw new Introuvable();
    } else if (portail ? !t.en_ligne : !peutOuvrirDemarche(ctx.compte, t.fonction)) throw new Introuvable();
    const circuit = await circuitDuType(tx, t);
    if (typeof circuit === "string") throw new ErreurMetier(`« ${t.libelle} » ne peut pas encore être ouverte : ${circuit}.`);
    const mode = modeOuverture(circuit.definition);
    if (office && mode !== "office") throw new ErreurMetier(`« ${t.libelle} » ne s'ouvre pas d'office : son circuit commence par le dépôt d'un demandeur.`);

    // L'organisation demanderesse : au portail, celle de la représentation ; à l'agence, celle choisie.
    let rep: RepresentationLue | null = null;
    let organisationId: string | null = null;
    if (t.organisation !== "aucune") {
      if (portail) {
        if (o.representationId) {
          rep = await representation(tx, o.representationId);
          if (!rep || !peutDeposerPourTitulaire(ctx.compte, rep, new Date())) throw new Introuvable();
          organisationId = rep.organisation_id;
        }
      } else if (o.organisationId) {
        const [org] = await tx<{ id: string }[]>`select id from organisation where id = ${o.organisationId} and actif`;
        if (!org) throw new ErreurMetier("Organisation introuvable : rechargez la page.");
        organisationId = org.id;
      } else if (o.etablissementId && t.etablissement !== "aucune") {
        // À l'agence, l'organisation se déduit de l'établissement choisi.
        const [x] = await tx<{ organisation_id: string | null }[]>`
          select e.organisation_id from etablissement e join organisation g on g.id = e.organisation_id
          where e.id = ${o.etablissementId} and g.actif`;
        organisationId = x?.organisation_id ?? null;
      }
    }
    exiger(t.organisation, organisationId, portail ? "Choisir l'organisation pour laquelle vous agissez." : "Choisir l'organisation demanderesse.");

    // L'établissement visé : au portail, un établissement de l'organisation représentée.
    let etablissement: { id: string; nom: string; organisation_id: string | null } | null = null;
    if (t.etablissement !== "aucune" && o.etablissementId) {
      const [x] = await tx<{ id: string; nom: string; organisation_id: string | null }[]>`
        select id, nom, organisation_id from etablissement where id = ${o.etablissementId} and statut <> 'ferme'`;
      etablissement = x ?? null;
      if (!etablissement || (portail && (!organisationId || etablissement.organisation_id !== organisationId))) {
        throw new ErreurMetier("Choisir l'établissement visé parmi ceux de l'organisation.");
      }
      if (!portail && organisationId && etablissement.organisation_id && etablissement.organisation_id !== organisationId) {
        throw new ErreurMetier("Cet établissement n'appartient pas à l'organisation demanderesse.");
      }
    }
    exiger(t.etablissement, etablissement?.id ?? null, "Choisir l'établissement visé.");

    // Le produit visé : au portail, un produit de l'organisation (titulaire ou AMM détenue), dans le périmètre de la représentation.
    let produit: { id: string; nom: string } | null = null;
    if (t.produit !== "aucune" && o.produitId) {
      const [x] = await tx<{ id: string; nom: string }[]>`
        select p.id, p.nom from produit p where p.id = ${o.produitId}
          and (${!portail} or (p.titulaire_id = ${organisationId}::uuid
               or exists (select 1 from autorisation a where a.produit_id = p.id and a.type = 'amm' and a.organisation_id = ${organisationId}::uuid)))`;
      produit = x ?? null;
      if (!produit || (portail && rep?.produits && !rep.produits.includes(produit.id))) {
        throw new ErreurMetier("Choisir le produit visé parmi ceux de l'organisation.");
      }
    }
    exiger(t.produit, produit?.id ?? null, "Choisir le produit visé.");

    // Une même démarche ne s'instruit pas deux fois en même temps sur le même établissement.
    if (etablissement) {
      const [deja] = await tx<{ numero: string }[]>`
        select d.numero from demarche m join dossier d on d.id = m.dossier_id
        where m.type_code = ${t.code} and d.etablissement_id = ${etablissement.id} and d.statut = 'en_cours' limit 1`;
      if (deja) throw new ErreurMetier(`Une démarche « ${t.libelle} » est déjà en cours pour cet établissement (${deja.numero}).`);
    }

    const f = controlerFormulaire(t, o.formulaire ?? {}, await listesDuType(tx, t), mode === "office");
    if (Object.keys(f.erreurs).length) throw new ErreurMetier(premiereErreur(f.erreurs));

    let precision = o.precision?.trim() || null;
    if (!precision) {
      if (etablissement) precision = etablissement.nom;
      else if (produit) precision = produit.nom;
      else if (organisationId) {
        const [org] = await tx<{ nom: string }[]>`select coalesce(sigle, raison_sociale) as nom from organisation where id = ${organisationId}`;
        precision = org?.nom ?? null;
      }
    }
    const canal: CanalDemande = portail ? "portail" : mode === "office" ? "office" : "hors_plateforme";
    const d = await preparerDossier(tx, {
      circuitCode: circuit.code,
      objet: objetDeLaDemarche(t, precision),
      demandeurId: portail ? ctx.compte.id : null,
      organisationId,
      etablissementId: etablissement?.id ?? null,
      produitId: produit?.id ?? null,
      dateDepot: ctx.jour,
      compteId: ctx.compte.id,
      adresseIp: ctx.adresseIp,
    });
    await tx`
      insert into demarche (dossier_id, parametre_id, type_code, fonction, canal, representation_id, formulaire, deposee_le)
      values (${d.id}, ${v.id}, ${t.code}, ${t.fonction}, ${canal}, ${rep?.id ?? null},
              ${tx.json(f.valeurs as postgres.JSONValue)}, ${canal === "office" ? tx`now()` : null})`;
    if (t.effet === "analyse") {
      // La demande d'analyse naît avec ce qui est analysé : du prélèvement qui la
      // demande, sinon de son formulaire (dossier d'origine désigné par son numéro).
      const valeur = (k: string) => {
        const x = f.valeurs[k];
        return typeof x === "string" && x.trim() ? x.trim() : typeof x === "number" ? String(x) : null;
      };
      let origineId = office?.analyse.origineId ?? null;
      const origine = valeur("origine");
      if (!origineId && origine) {
        const [x] = await tx<{ id: string }[]>`select id from dossier where numero = ${origine.toUpperCase()}`;
        if (!x) throw new ErreurMetier(`Dossier d'origine ${origine} introuvable : vérifiez son numéro, ou laissez le champ vide.`);
        origineId = x.id;
      }
      const echantillons = Math.min(Math.max(Math.trunc(Number(valeur("echantillons") ?? 1)) || 1, 1), 1000);
      await tx`
        insert into analyse_laboratoire (dossier_id, origine_id, designation, lot, echantillons, essais, cree_par)
        values (${d.id}, ${origineId}, ${(office?.analyse.designation ?? produit?.nom ?? precision ?? t.libelle).slice(0, 300)},
                ${(office ? office.analyse.lot : valeur("lot"))?.slice(0, 60) ?? null}, ${echantillons},
                ${(valeur("essais") ?? ESSAIS_PAR_DEFAUT).slice(0, 2000)}, ${ctx.compte.id})`;
    }
    const evenements: Evenement[] = [
      d.evenement,
      {
        action: "demarche",
        compteId: ctx.compte.id,
        entite: "dossier",
        entiteId: d.id,
        adresseIp: ctx.adresseIp,
        details: {
          operation: "ouverture",
          numero: d.numero,
          fonction: t.fonction,
          type: t.code,
          canal,
          organisation: organisationId,
          representation: rep?.id ?? null,
          etablissement: etablissement?.id ?? null,
          produit: produit?.id ?? null,
          reglages: v.numero,
        },
      },
    ];
    return { numero: d.numero, mode, dossierId: d.id, evenements };
  }
}

// ── État d'une démarche ─────────────────────────────────────────────────

export type EtatDemarche = {
  fiche: Fiche;
  dossierId: string;
  numero: string;
  fonction: FonctionDemarche;
  type: TypeDemarche;
  canal: CanalDemande;
  reglages: { id: string; numero: number; parametre: Parametre };
  organisation: { id: string; nom: string } | null;
  etablissement: { id: string; nom: string } | null;
  produit: { id: string; nom: string } | null;
  formulaire: ValeursFormulaire;
  erreursFormulaire: Record<string, string>;
  deposeeLe: Date | null;
  pieces: EtatPiece[];
  /** Ce qui manque pour déposer ; vide : le dépôt est possible. */
  manques: string[];
  /** Le compte peut-il encore la compléter (formulaire, pièces, dépôt) ? */
  modifiable: boolean;
};

type LigneDemarche = {
  parametre_id: string; type_code: string; fonction: string; canal: CanalDemande; formulaire: Record<string, unknown>;
  deposee_le: Date | null; etape_initiale: boolean;
  organisation_id: string | null; org_nom: string | null; etablissement_id: string | null; etab_nom: string | null;
  produit_id: string | null; produit_nom: string | null;
};

async function lireDemarche(sql: Executeur, f: Fiche, c: Compte | null): Promise<EtatDemarche> {
  const [m] = await sql<LigneDemarche[]>`
    select m.parametre_id, m.type_code, m.fonction, m.canal, m.formulaire, m.deposee_le,
           d.etape_code = (cv.definition->>'initiale') as etape_initiale,
           d.organisation_id, coalesce(o.sigle, o.raison_sociale) as org_nom,
           d.etablissement_id, e.nom as etab_nom, d.produit_id, p.nom as produit_nom
    from demarche m
    join dossier d on d.id = m.dossier_id
    join circuit_version cv on cv.id = d.circuit_version_id
    left join organisation o on o.id = d.organisation_id
    left join etablissement e on e.id = d.etablissement_id
    left join produit p on p.id = d.produit_id
    where m.dossier_id = ${f.id}`;
  if (!m || !estFonctionDemarche(m.fonction)) throw new Introuvable();
  const reglages = await parametreVersion(sql, m.parametre_id);
  if (!reglages) throw new Error("Démarche sans version de réglages lisible.");
  const t = reglages.parametre.types.find((x) => x.code === m.type_code);
  if (!t) throw new Error(`Type ${m.type_code} absent de la version ${reglages.numero} des réglages des démarches.`);
  const [lignes, listes, produits] = await Promise.all([
    sql<{ libelle: string; etat: string }[]>`
      select p.libelle, v.etat_analyse as etat
      from piece p
      join lateral (select etat_analyse from piece_version where piece_id = p.id order by numero desc limit 1) v on true
      where p.objet_type = 'dossier' and p.objet_id = ${f.id} and p.retiree_le is null and p.visibilite = 'dossier'`,
    listesDuType(sql, t),
    // Autorisation d'importation : les produits déclarés (modules/demarches/decisions.ts).
    t.effet === "autorisation_importation"
      ? sql<{ n: number }[]>`select count(*)::int as n from ligne_importation where dossier_id = ${f.id}`.then((r) => r[0]?.n ?? 0)
      : Promise.resolve(null),
  ]);
  const pieces = piecesAttendues(t, lignes.map((l) => ({ libelle: l.libelle, saine_ou_en_attente: l.etat !== "infectee", infectee: l.etat === "infectee" })));
  const form = controlerFormulaire(t, m.formulaire, listes, true);
  const ouverte = m.deposee_le === null && m.etape_initiale && f.statut === "en_cours";
  return {
    fiche: f,
    dossierId: f.id,
    numero: f.numero,
    fonction: m.fonction,
    type: t,
    canal: m.canal,
    reglages,
    organisation: m.organisation_id ? { id: m.organisation_id, nom: m.org_nom ?? "" } : null,
    etablissement: m.etablissement_id ? { id: m.etablissement_id, nom: m.etab_nom ?? "" } : null,
    produit: m.produit_id ? { id: m.produit_id, nom: m.produit_nom ?? "" } : null,
    formulaire: form.valeurs,
    erreursFormulaire: form.erreurs,
    deposeeLe: m.deposee_le,
    pieces,
    manques: manquesAuDepot({ erreursFormulaire: form.erreurs, pieces, lignes: produits }),
    modifiable: ouverte && c !== null && peutPreparerDemarche(c, f.portee, m.canal, m.fonction),
  };
}

/** La démarche d'un dossier, si le compte voit le dossier ; sinon Introuvable. */
export async function etatDemarche(sql: Sql, c: Compte, numero: string): Promise<EtatDemarche> {
  const f = await chargerFiche(sql, numero);
  if (!f || !estFonctionDemarche(f.fonction) || !peutLireDossier(c, f.portee)) throw new Introuvable();
  return lireDemarche(sql, f, c);
}

/** La démarche d'une fiche déjà lue (page du dossier), ou null si le dossier n'en porte pas. */
export async function demarcheDeLaFiche(sql: Sql, c: Compte, f: Fiche): Promise<EtatDemarche | null> {
  if (!estFonctionDemarche(f.fonction)) return null;
  const [m] = await sql`select 1 from demarche where dossier_id = ${f.id}`;
  return m ? lireDemarche(sql, f, c) : null;
}

// ── Avant le dépôt : formulaire, puis dépôt ─────────────────────────────

async function demarcheModifiable(ctx: Contexte, numero: string): Promise<EtatDemarche> {
  const e = await etatDemarche(ctx.sql, ctx.compte, numero);
  if (!e.modifiable) {
    if (e.deposeeLe) throw new ErreurMetier("Cette démarche est déjà déposée : ce qui change passe par les échanges et les pièces.");
    throw new Introuvable();
  }
  return e;
}

/** Enregistre le formulaire d'une démarche pas encore déposée (incomplet permis). */
export async function enregistrerDemarche(ctx: Contexte, numero: string, formulaire: Record<string, unknown>): Promise<void> {
  const e = await demarcheModifiable(ctx, numero);
  const f = controlerFormulaire(e.type, formulaire, await listesDuType(ctx.sql, e.type), false);
  if (Object.keys(f.erreurs).length) throw new ErreurMetier(premiereErreur(f.erreurs));
  await ctx.sql.begin(async (tx) => {
    const [m] = await tx<{ deposee_le: Date | null }[]>`select deposee_le from demarche where dossier_id = ${e.dossierId} for update`;
    if (m?.deposee_le) throw new ErreurMetier("Cette démarche vient d'être déposée : rechargez la page.");
    await tx`update demarche set formulaire = ${tx.json(f.valeurs as postgres.JSONValue)} where dossier_id = ${e.dossierId}`;
    await journaliser(tx, {
      action: "demarche",
      compteId: ctx.compte.id,
      entite: "dossier",
      entiteId: e.dossierId,
      adresseIp: ctx.adresseIp,
      details: { operation: "formulaire", numero: e.numero, champs: Object.keys(f.valeurs).length },
    });
  });
}

/**
 * Dépose une démarche complète : SIRI recalcule ce qui manque sous verrou,
 * inscrit le dépôt, puis franchit l'étape initiale par le déclencheur
 * « demarche_deposee ».
 */
export async function deposerDemarche(ctx: Contexte, numero: string): Promise<void> {
  const e = await demarcheModifiable(ctx, numero);
  if (e.manques.length) throw new ErreurMetier(e.manques[0]!);
  await ctx.sql.begin(async (tx) => {
    const [m] = await tx<{ deposee_le: Date | null }[]>`
      select m.deposee_le from demarche m join dossier d on d.id = m.dossier_id where m.dossier_id = ${e.dossierId} for update of d, m`;
    if (!m) throw new Introuvable();
    if (m.deposee_le) return;
    const f = await chargerFiche(tx as unknown as Sql, numero);
    const relue = await lireDemarche(tx, f!, ctx.compte);
    if (!relue.modifiable) throw new Introuvable();
    if (relue.manques.length) throw new ErreurMetier(relue.manques[0]!);
    const t = relue.fiche.definition.transitions.find((x) => x.de === relue.fiche.etapeCode && x.declencheur === DECLENCHEUR_DEPOT);
    if (!t) throw new ErreurMetier("Le circuit de cette démarche ne permet plus de la déposer : l'agence doit le corriger.");
    await tx`update demarche set deposee_le = now() where dossier_id = ${e.dossierId}`;
    const r = await franchirTx(tx, {
      dossierId: e.dossierId,
      action: t.action,
      declencheur: DECLENCHEUR_DEPOT,
      compteId: ctx.compte.id,
      jour: ctx.jour,
      adresseIp: ctx.adresseIp,
      autoriser: () => true,
    });
    const evenements: Evenement[] = [
      {
        action: "demarche",
        compteId: ctx.compte.id,
        entite: "dossier",
        entiteId: e.dossierId,
        adresseIp: ctx.adresseIp,
        details: { operation: "depot", numero: e.numero, fonction: e.fonction, type: e.type.code, pieces: relue.pieces.filter((p) => p.deposee).length },
      },
      ...r.evenements,
    ];
    await journaliser(tx, evenements);
  });
}

// ── Écran d'une fonction ────────────────────────────────────────────────

export type ResumeFonction = { enCours: number; aDeposer: number; terminees30j: number };

/** Compteurs de l'écran d'une fonction, sur les dossiers que le compte voit. */
export async function resumeFonction(sql: Sql, c: Compte, f: FonctionDemarche): Promise<ResumeFonction | null> {
  if (!peutVoirFonction(c, f)) return null;
  const [r] = await sql<ResumeFonction[]>`
    select count(*) filter (where d.statut = 'en_cours')::int as "enCours",
           count(*) filter (where d.statut = 'en_cours' and m.deposee_le is null)::int as "aDeposer",
           count(*) filter (where d.statut <> 'en_cours' and d.clos_le >= now() - interval '30 days')::int as "terminees30j"
    from dossier d left join demarche m on m.dossier_id = d.id
    where d.fonction = ${f}`;
  return r ?? { enCours: 0, aDeposer: 0, terminees30j: 0 };
}

export const titreFonction = (f: FonctionDemarche) => ECRANS[f].titre;
