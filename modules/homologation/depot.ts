import "server-only";
import type postgres from "postgres";
import {
  peutDeposerPourTitulaire,
  peutEnregistrerQuittance,
  peutLireDossier,
  peutOuvrirDemandeHorsPlateforme,
  peutPreparerDemande,
  peutPrendreMesureAutorisation,
  type CanalDemande,
  type Compte,
  type PorteeRepresentation,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser, type Evenement } from "@/lib/journal";
import { schemaDefinition, type Definition } from "@/modules/circuits/definition";
import { franchirTx, preparerDossier } from "@/modules/circuits/moteur";
import { chargerFiche, type Fiche } from "@/modules/dossiers/fiche";
import {
  circuitPretAuDepot,
  controlerFormulaire,
  DECLENCHEUR_DEPOT,
  controlerProduit,
  manquesAuDepot,
  objetDeLaDemande,
  piecesAttendues,
  referencePaiement,
  ressemble,
  statutsVises,
  surAutorisation,
  type EtatPiece,
  type ProduitDeclare,
  type ValeursFormulaire,
} from "@/modules/homologation/depot-regles";
import { parametreEnVigueur, parametreVersion } from "@/modules/homologation/parametrage";
import { sessionDe, type Famille, type Parametre, type TypeDemande } from "@/modules/homologation/regles";
import { estUuid, STATUTS_AUTORISATION, type StatutAutorisation } from "@/modules/referentiels/referentiels";
import { transmettreMesure } from "@/modules/vigilance/signaux";

// Dépôt d'une demande d'homologation (lot 3, #53b). Le demandeur ouvre sa
// demande au portail, sous une représentation du titulaire : le dossier naît
// à l'étape initiale du circuit du type (à sa main, horloge arrêtée), avec son
// numéro. Il y joint les pièces attendues (GED du dossier), complète le
// formulaire, puis paie et dépose : SIRI franchit alors l'étape initiale par
// le déclencheur « demande_deposee », et l'examen de complétude commence.
// Une demande reçue sur papier suit le même chemin, ouverte par un agent
// (canal hors plateforme), la redevance réglée à l'agence (quittance).
// Une mesure sur une autorisation (suspension, retrait, levée) s'ouvre aussi
// d'office, par l'agence (canal « office ») : ni demandeur ni redevance, elle
// est déposée à son ouverture.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export type Contexte = { sql: Sql; compte: Compte; jour: string; adresseIp?: string | null };

// ── Représentations ─────────────────────────────────────────────────────

export type Representation = PorteeRepresentation & {
  id: string;
  organisation_id: string;
  organisation: string;
  produits: string[] | null;
  reference: string | null;
};

type LigneRepresentation = {
  id: string; organisation_id: string; organisation: string; compte_id: string; qualite: Representation["qualite"];
  produits: string[] | null; reference: string | null; debut: Date; fin: Date | null;
};

/** Représentations en cours d'un compte du portail, par titulaire. */
export async function representationsDuCompte(sql: Executeur, compteId: string): Promise<Representation[]> {
  return sql<LigneRepresentation[]>`
    select r.id, r.organisation_id, coalesce(o.sigle, o.raison_sociale) as organisation, r.compte_id, r.qualite,
           r.produits, r.reference, r.debut, r.fin
    from representation r join organisation o on o.id = r.organisation_id
    where r.compte_id = ${compteId} and r.debut <= now() and (r.fin is null or r.fin > now())
    order by o.raison_sociale`;
}

async function representation(sql: Executeur, id: string): Promise<Representation | null> {
  const [r] = await sql<LigneRepresentation[]>`
    select r.id, r.organisation_id, coalesce(o.sigle, o.raison_sociale) as organisation, r.compte_id, r.qualite,
           r.produits, r.reference, r.debut, r.fin
    from representation r join organisation o on o.id = r.organisation_id
    where r.id = ${id}`;
  return r ?? null;
}

// ── Types de demande au dépôt ───────────────────────────────────────────

async function circuitDuType(sql: Executeur, t: TypeDemande): Promise<{ code: string; definition: Definition } | string> {
  if (!t.circuit) return "aucun circuit";
  const [v] = await sql<{ definition: unknown; fonction: string }[]>`
    select cv.definition, c.fonction from circuit c join circuit_version cv on cv.circuit_id = c.id
    where c.code = ${t.circuit} and cv.statut = 'publiee'`;
  if (!v) return "son circuit n'a pas de version publiée";
  const def = schemaDefinition.parse(v.definition);
  return circuitPretAuDepot(def, v.fonction) ?? { code: t.circuit, definition: def };
}

export type TypeAuDepot = {
  type: TypeDemande;
  /** Raison pour laquelle on ne peut pas l'ouvrir ; nulle : ouvert. */
  ferme: string | null;
  session: ReturnType<typeof sessionDe> | null;
};

/** Types de demande de la version en vigueur, avec ce qui empêche d'en ouvrir une. */
export async function typesAuDepot(sql: Executeur, jour: string, canal: "portail" | "hors_plateforme"): Promise<{ version: { id: string; numero: number; parametre: Parametre } | null; types: TypeAuDepot[] }> {
  const v = await parametreEnVigueur(sql);
  if (!v) return { version: null, types: [] };
  const types: TypeAuDepot[] = [];
  for (const t of v.parametre.types) {
    // Une mesure prise d'office par l'agence n'a rien à faire au portail.
    if (canal === "portail" && t.famille === "mesure" && !t.en_ligne) continue;
    const c = await circuitDuType(sql, t);
    const ferme = canal === "portail" && !t.en_ligne ? "il se dépose à l'agence" : typeof c === "string" ? `l'agence n'a pas fini de le régler (${c})` : null;
    types.push({ type: t, ferme, session: t.sessions ? sessionDe(v.parametre, jour) : null });
  }
  return { version: v, types };
}

// ── Autorisations du titulaire et doublons ──────────────────────────────

export type AutorisationTitulaire = {
  id: string; numero: string; statut: string; produit_id: string | null; produit: string | null; forme: string | null;
  delivree_le: string | null; expire_le: string | null;
};

/** AMM du titulaire que la représentation couvre (renouvellement, variation, prix). */
export async function autorisationsDuTitulaire(sql: Executeur, r: Pick<Representation, "organisation_id" | "produits">): Promise<AutorisationTitulaire[]> {
  return sql<AutorisationTitulaire[]>`
    select a.id, a.numero, a.statut, a.produit_id, p.nom as produit, p.forme, a.delivree_le, a.expire_le
    from autorisation a left join produit p on p.id = a.produit_id
    where a.type = 'amm' and a.organisation_id = ${r.organisation_id}
      and (${r.produits}::uuid[] is null or a.produit_id = any (${r.produits}::uuid[]))
    order by p.nom, a.numero`;
}

export type Doublons = {
  autorisations: { numero: string; produit: string; titulaire: string | null; statut: string }[];
  demandes: { numero: string; objet: string }[];
};

/** AMM et demandes en cours qui ressemblent au produit déclaré (même nom, ou même composition et même forme). */
export async function doublons(sql: Executeur, p: Pick<ProduitDeclare, "nom" | "forme" | "substances">, exclure?: string): Promise<Doublons> {
  const dcis = p.substances.map((s) => s.dci.trim().toLowerCase());
  const produits = await sql<{ id: string; nom: string; forme: string | null; titulaire: string | null }[]>`
    select distinct pr.id, pr.nom, pr.forme, coalesce(o.sigle, o.raison_sociale) as titulaire
    from produit pr
    left join organisation o on o.id = pr.titulaire_id
    left join produit_substance ps on ps.produit_id = pr.id
    where lower(pr.nom) = ${p.nom.trim().toLowerCase()} or lower(ps.dci) in ${sql(dcis.length ? dcis : [""])}
    limit 200`;
  const subst = produits.length
    ? await sql<{ produit_id: string; dci: string; dosage: string | null; unite: string | null }[]>`
        select produit_id, dci, dosage, unite from produit_substance where produit_id in ${sql(produits.map((x) => x.id))}`
    : [];
  const proches = produits.filter((x) =>
    ressemble(p, {
      nom: x.nom,
      forme: x.forme,
      substances: subst.filter((s) => s.produit_id === x.id).map((s) => ({ dci: s.dci, dosage: s.dosage === null ? null : Number(s.dosage), unite: s.unite ?? "" })),
    }),
  );
  const autorisations = proches.length
    ? await sql<{ numero: string; produit: string; titulaire: string | null; statut: string }[]>`
        select a.numero, pr.nom as produit, coalesce(o.sigle, o.raison_sociale) as titulaire, a.statut
        from autorisation a join produit pr on pr.id = a.produit_id left join organisation o on o.id = a.organisation_id
        where a.type = 'amm' and a.produit_id in ${sql(proches.map((x) => x.id))} and a.statut in ('valide', 'suspendue')
        order by a.numero`
    : [];
  const enCours = await sql<{ numero: string; objet: string; produit: unknown }[]>`
    select d.numero, d.objet, h.produit
    from demande_homologation h join dossier d on d.id = h.dossier_id
    where d.statut = 'en_cours' and h.famille in ('initiale', 'temporaire') and d.id is distinct from ${exclure ?? null}::uuid`;
  const demandes = enCours
    .filter((x) => {
      const r = controlerProduit(x.produit);
      return r.ok && ressemble(p, r.produit);
    })
    .map(({ numero, objet }) => ({ numero, objet }));
  return { autorisations, demandes };
}

// ── Ouverture ───────────────────────────────────────────────────────────

export type Ouverture = {
  typeCode: string;
  /** Au portail : la représentation sous laquelle le compte agit. */
  representationId?: string;
  /** Hors plateforme : le titulaire, choisi par l'agent. */
  organisationId?: string;
  autorisationId?: string | null;
  produit?: unknown;
  formulaire?: Record<string, unknown>;
};

async function listesDuType(sql: Executeur, t: Pick<TypeDemande, "champs">): Promise<Map<string, Set<string>>> {
  const noms = [...new Set(t.champs.flatMap((c) => (c.liste ? [c.liste] : [])))];
  const m = new Map<string, Set<string>>(noms.map((n) => [n, new Set<string>()]));
  if (!noms.length) return m;
  const l = await sql<{ liste: string; code: string }[]>`select liste, code from nomenclature where liste in ${sql(noms)} and actif`;
  for (const x of l) m.get(x.liste)!.add(x.code);
  return m;
}

function premiereErreur(e: Record<string, string>): string {
  return Object.values(e)[0] ?? "Formulaire incomplet.";
}

/**
 * Ouvre une demande : contrôles, dossier à l'étape initiale du circuit du
 * type, demande rattachée. Au portail, sous une représentation en cours du
 * compte ; hors plateforme, par un agent qui en a le droit.
 */
export async function ouvrirDemande(ctx: Contexte, o: Ouverture): Promise<{ numero: string }> {
  const portail = ctx.compte.espace === "usagers";
  return ctx.sql.begin(async (tx) => {
    let rep: Representation | null = null;
    let organisationId: string;
    let produits: string[] | null = null;
    if (portail) {
      rep = o.representationId ? await representation(tx, o.representationId) : null;
      if (!rep || !peutDeposerPourTitulaire(ctx.compte, rep, new Date())) throw new Introuvable();
      organisationId = rep.organisation_id;
      produits = rep.produits;
    } else {
      if (!peutOuvrirDemandeHorsPlateforme(ctx.compte)) throw new Introuvable();
      const [org] = o.organisationId ? await tx<{ id: string }[]>`select id from organisation where id = ${o.organisationId} and actif` : [];
      if (!org) throw new ErreurMetier("Choisir le titulaire de la demande.");
      organisationId = org.id;
    }

    const v = await parametreEnVigueur(tx);
    if (!v) throw new ErreurMetier("L'agence n'a pas encore publié ses réglages de l'homologation : aucune demande ne peut être ouverte.");
    const t = v.parametre.types.find((x) => x.code === o.typeCode);
    if (!t) throw new ErreurMetier("Ce type de demande n'existe plus : rechargez la page.");
    if (portail && !t.en_ligne) throw new ErreurMetier(`« ${t.libelle} » se dépose à l'agence, pas en ligne.`);
    const circuit = await circuitDuType(tx, t);
    if (typeof circuit === "string") throw new ErreurMetier(`« ${t.libelle} » ne peut pas encore être déposé : ${circuit}.`);

    // Ce sur quoi porte la demande : une autorisation du titulaire, ou un produit déclaré.
    let autorisation: { id: string; numero: string; produit_id: string | null; produit: string | null; forme: string | null } | null = null;
    let produit: ProduitDeclare | null = null;
    if (surAutorisation(t.famille)) {
      const statuts = statutsVises(t);
      const [a] = o.autorisationId
        ? await tx<{ id: string; numero: string; produit_id: string | null; produit: string | null; forme: string | null; statut: string; organisation_id: string | null }[]>`
            select a.id, a.numero, a.produit_id, p.nom as produit, p.forme, a.statut, a.organisation_id
            from autorisation a left join produit p on p.id = a.produit_id
            where a.id = ${o.autorisationId} and a.type = 'amm'`
        : [];
      if (!a || a.organisation_id !== organisationId || (produits && (!a.produit_id || !produits.includes(a.produit_id)))) {
        throw new ErreurMetier("Choisir l'AMM du titulaire sur laquelle porte la demande.");
      }
      if (!statuts.includes(a.statut)) throw new ErreurMetier(`L'AMM ${a.numero} est ${statutEnClair(a.statut)} : « ${t.libelle} » ne s'y applique pas.`);
      const deja = await demandeEnCours(tx, a.id, t);
      if (deja) throw new ErreurMetier(`Une demande « ${deja.libelle} » est déjà en cours pour l'AMM ${a.numero} (${deja.numero}).`);
      autorisation = a;
    } else {
      const r = controlerProduit(o.produit);
      if (!r.ok) throw new ErreurMetier(`Identification du produit : ${premiereErreur(r.erreurs)}`);
      produit = r.produit;
    }
    const f = controlerFormulaire(t, o.formulaire ?? {}, await listesDuType(tx, t), false);
    if (Object.keys(f.erreurs).length) throw new ErreurMetier(premiereErreur(f.erreurs));

    const objet = objetDeLaDemande(t, produit ?? { nom: autorisation?.produit ?? `AMM ${autorisation!.numero}`, forme: autorisation?.forme });
    const d = await preparerDossier(tx, {
      circuitCode: circuit.code,
      objet,
      demandeurId: portail ? ctx.compte.id : null,
      organisationId,
      produitId: autorisation?.produit_id ?? null,
      dateDepot: ctx.jour,
      compteId: ctx.compte.id,
      adresseIp: ctx.adresseIp,
    });
    await tx`
      insert into demande_homologation (dossier_id, parametre_id, type_code, famille, canal, representation_id, autorisation_id,
                                        produit, formulaire, redevance, origine)
      values (${d.id}, ${v.id}, ${t.code}, ${t.famille}, ${portail ? "portail" : "hors_plateforme"}, ${rep?.id ?? null},
              ${autorisation?.id ?? null}, ${tx.json((produit ?? {}) as postgres.JSONValue)}, ${tx.json(f.valeurs as postgres.JSONValue)},
              ${t.redevance}, ${t.famille === "mesure" ? "Demande du titulaire" : null})`;
    await journaliser(tx, [
      d.evenement,
      {
        action: "homologation",
        compteId: ctx.compte.id,
        entite: "dossier",
        entiteId: d.id,
        adresseIp: ctx.adresseIp,
        details: {
          operation: "ouverture",
          numero: d.numero,
          type: t.code,
          canal: portail ? "portail" : "hors_plateforme",
          titulaire: organisationId,
          representation: rep?.id ?? null,
          autorisation: autorisation?.numero ?? null,
          reglages: v.numero,
        },
      },
    ]);
    return { numero: d.numero };
  });
}

const statutEnClair = (s: string) => (STATUTS_AUTORISATION[s as StatutAutorisation] ?? s).toLowerCase();

/**
 * Demande déjà en cours sur une autorisation, qui empêche d'en ouvrir une
 * autre du même type ; pour une mesure, toute autre mesure en cours (deux
 * décisions contraires ne s'instruisent pas en même temps).
 */
async function demandeEnCours(tx: Executeur, autorisationId: string, t: Pick<TypeDemande, "code" | "famille">): Promise<{ numero: string; libelle: string } | null> {
  const [x] = await tx<{ numero: string; objet: string; type_code: string }[]>`
    select d.numero, d.objet, h.type_code from demande_homologation h join dossier d on d.id = h.dossier_id
    where h.autorisation_id = ${autorisationId} and d.statut = 'en_cours'
      and (h.type_code = ${t.code} or (${t.famille === "mesure"} and h.famille = 'mesure'))
    order by d.ouvert_le limit 1`;
  return x ? { numero: x.numero, libelle: x.objet.split(" — ")[0] ?? x.type_code } : null;
}

export type MesuresPossibles = {
  autorisation: {
    id: string; numero: string; statut: string; produit: string | null; titulaire: string | null;
    delivree_le: string | null; expire_le: string | null; suspension_fin: string | null;
  };
  /** Mesure déjà en cours sur l'autorisation : aucune autre ne s'ouvre. */
  enCours: { numero: string; libelle: string } | null;
  version: { numero: number } | null;
  /** Types de la famille « mesure », avec ce qui empêche d'en ouvrir un (circuit, statut de l'autorisation). */
  types: TypeAuDepot[];
};

/** Ce qu'un agent peut ouvrir comme mesure sur une AMM (page « Prendre une mesure ») ; null : AMM inconnue. */
export async function mesuresPossibles(sql: Sql, autorisationId: string, jour: string): Promise<MesuresPossibles | null> {
  if (!estUuid(autorisationId)) return null;
  const [a] = await sql<MesuresPossibles["autorisation"][]>`
    select a.id, a.numero, a.statut, p.nom as produit, coalesce(o.sigle, o.raison_sociale) as titulaire,
           a.delivree_le, a.expire_le, a.suspension_fin
    from autorisation a left join produit p on p.id = a.produit_id left join organisation o on o.id = a.organisation_id
    where a.id = ${autorisationId} and a.type = 'amm'`;
  if (!a) return null;
  const depot = await typesAuDepot(sql, jour, "hors_plateforme");
  const types = depot.types
    .filter((x) => x.type.famille === "mesure")
    .map((x) => ({
      ...x,
      ferme: x.ferme ?? (statutsVises(x.type).includes(a.statut) ? null : `ne s'applique pas à une AMM ${statutEnClair(a.statut)}`),
    }));
  const enCours = await demandeEnCours(sql, a.id, { code: "", famille: "mesure" });
  return { autorisation: a, enCours, version: depot.version ? { numero: depot.version.numero } : null, types };
}

export type OuvertureMesure = {
  typeCode: string;
  autorisationId: string;
  /** D'où vient la mesure : service, instance, signalement… (repris dans l'acte). */
  origine: string;
  formulaire?: Record<string, unknown>;
  /** La mesure d'un signal de vigilance que le dossier met en œuvre (0032) : même AMM, même effet. */
  mesureSignalId?: string | null;
};

/**
 * Ouvre d'office une mesure sur une autorisation (suspension, retrait, levée
 * de la suspension), depuis sa fiche : un agent qui en a le droit. Le
 * titulaire est celui de l'autorisation ; ni demandeur ni redevance : la
 * demande est déposée à son ouverture et le circuit du type commence (son
 * étape initiale, à la main du demandeur, est franchie aussitôt).
 */
export async function ouvrirMesure(ctx: Contexte, o: OuvertureMesure): Promise<{ numero: string }> {
  if (ctx.compte.espace !== "agents" || !peutPrendreMesureAutorisation(ctx.compte)) throw new Introuvable();
  const origine = o.origine.trim();
  if (origine.length < 2 || origine.length > 120) {
    throw new ErreurMetier("Indiquez d'où vient la mesure (service, instance, signalement…), en 120 caractères au plus.");
  }
  return ctx.sql.begin(async (tx) => {
    const v = await parametreEnVigueur(tx);
    if (!v) throw new ErreurMetier("L'agence n'a pas encore publié ses réglages de l'homologation : aucune mesure ne peut être ouverte.");
    const t = v.parametre.types.find((x) => x.code === o.typeCode && x.famille === "mesure");
    if (!t) throw new ErreurMetier("Ce type de mesure n'existe plus : rechargez la page.");
    const circuit = await circuitDuType(tx, t);
    if (typeof circuit === "string") throw new ErreurMetier(`« ${t.libelle} » ne peut pas encore être ouverte : ${circuit}.`);
    const [a] = estUuid(o.autorisationId)
      ? await tx<{ id: string; numero: string; statut: string; organisation_id: string | null; produit_id: string | null; produit: string | null; forme: string | null }[]>`
          select a.id, a.numero, a.statut, a.organisation_id, a.produit_id, p.nom as produit, p.forme
          from autorisation a left join produit p on p.id = a.produit_id
          where a.id = ${o.autorisationId} and a.type = 'amm'
          for update of a`
      : [];
    if (!a) throw new Introuvable();
    if (!a.organisation_id) throw new ErreurMetier(`L'AMM ${a.numero} n'a pas de titulaire au référentiel : complétez sa fiche avant d'ouvrir une mesure.`);
    if (!statutsVises(t).includes(a.statut)) throw new ErreurMetier(`L'AMM ${a.numero} est ${statutEnClair(a.statut)} : « ${t.libelle} » ne s'y applique pas.`);
    const deja = await demandeEnCours(tx, a.id, t);
    if (deja) throw new ErreurMetier(`Une demande « ${deja.libelle} » est déjà en cours pour l'AMM ${a.numero} (${deja.numero}) : la mener à son terme d'abord.`);
    const f = controlerFormulaire(t, o.formulaire ?? {}, await listesDuType(tx, t), true);
    if (Object.keys(f.erreurs).length) throw new ErreurMetier(premiereErreur(f.erreurs));

    const d = await preparerDossier(tx, {
      circuitCode: circuit.code,
      objet: objetDeLaDemande(t, { nom: a.produit ?? `AMM ${a.numero}`, forme: a.forme }),
      demandeurId: null,
      organisationId: a.organisation_id,
      produitId: a.produit_id,
      dateDepot: ctx.jour,
      compteId: ctx.compte.id,
      adresseIp: ctx.adresseIp,
    });
    const signal = o.mesureSignalId
      ? await transmettreMesure(tx, { mesureId: o.mesureSignalId, autorisationId: a.id, nature: t.mesure, dossier: d.numero, compteId: ctx.compte.id })
      : null;
    await tx`
      insert into demande_homologation (dossier_id, parametre_id, type_code, famille, canal, autorisation_id, formulaire, redevance, origine, depose_le, mesure_signal_id)
      values (${d.id}, ${v.id}, ${t.code}, 'mesure', 'office', ${a.id}, ${tx.json(f.valeurs as postgres.JSONValue)}, 0, ${origine}, ${ctx.jour}, ${o.mesureSignalId ?? null})`;
    // circuitPretAuDepot l'a vérifié : l'étape initiale se franchit au dépôt.
    const depot = circuit.definition.transitions.find((x) => x.de === circuit.definition.initiale && x.declencheur === DECLENCHEUR_DEPOT)!;
    const r = await franchirTx(tx, {
      dossierId: d.id,
      action: depot.action,
      declencheur: DECLENCHEUR_DEPOT,
      compteId: ctx.compte.id,
      jour: ctx.jour,
      adresseIp: ctx.adresseIp,
      autoriser: () => true,
    });
    await journaliser(tx, [
      d.evenement,
      {
        action: "homologation",
        compteId: ctx.compte.id,
        entite: "dossier",
        entiteId: d.id,
        adresseIp: ctx.adresseIp,
        details: { operation: "ouverture", numero: d.numero, type: t.code, canal: "office", mesure: t.mesure, origine, titulaire: a.organisation_id, autorisation: a.numero, reglages: v.numero },
      },
      {
        action: "homologation",
        compteId: ctx.compte.id,
        entite: "dossier",
        entiteId: d.id,
        adresseIp: ctx.adresseIp,
        details: { operation: "depot", numero: d.numero, type: t.code, redevance: 0, pieces: 0 },
      },
      ...r.evenements,
      ...(signal ? [{ ...signal, adresseIp: ctx.adresseIp ?? null }] : []),
    ]);
    return { numero: d.numero };
  });
}

// ── État d'une demande ──────────────────────────────────────────────────

export type Paiement = {
  id: string; objet: "redevance" | "penalite"; montant: number; reference: string; canal: "pnsp" | "hors_plateforme" | "simulation";
  statut: "attendu" | "paye" | "echec" | "annule"; cree_le: Date; paye_le: Date | null; transaction: string | null;
};

export type EtatDemande = {
  fiche: Fiche;
  dossierId: string;
  numero: string;
  type: TypeDemande;
  famille: Famille;
  canal: CanalDemande;
  /** Mesure : d'où elle vient (service, instance, titulaire). */
  origine: string | null;
  reglages: { id: string; numero: number; parametre: Parametre };
  titulaire: { id: string; nom: string } | null;
  autorisation: { id: string; numero: string; statut: string; expire_le: string | null } | null;
  produit: ProduitDeclare | null;
  produitBrut: unknown;
  formulaire: ValeursFormulaire;
  erreursFormulaire: Record<string, string>;
  redevance: number;
  deposeLe: string | null;
  pieces: EtatPiece[];
  /** Pièces du dossier visibles du demandeur, dernière version (pour compléter une pièce attendue). */
  fichiers: { pieceId: string; libelle: string; nom: string; version: number; etat: string; origine: "agents" | "usagers" }[];
  paiements: Paiement[];
  /** Redevance réglée (ou nulle). */
  regle: boolean;
  /** Ce qui manque pour déposer ; vide : le dépôt est possible. */
  manques: string[];
  /** Le compte peut-il encore la compléter (formulaire, pièces, paiement, dépôt) ? */
  modifiable: boolean;
};

type LigneDemande = {
  dossier_id: string; parametre_id: string; type_code: string; famille: Famille; canal: CanalDemande;
  autorisation_id: string | null; aut_numero: string | null; aut_statut: string | null; aut_expire: string | null;
  organisation_id: string | null; org_nom: string | null; produit: unknown; formulaire: Record<string, unknown>;
  redevance: number; depose_le: string | null; etape_initiale: boolean; origine: string | null;
};

async function lireDemande(sql: Executeur, f: Fiche, jour: string, c: Compte | null): Promise<EtatDemande> {
  const [h] = await sql<LigneDemande[]>`
    select h.dossier_id, h.parametre_id, h.type_code, h.famille, h.canal, h.autorisation_id,
           a.numero as aut_numero, a.statut as aut_statut, a.expire_le as aut_expire,
           d.organisation_id, coalesce(o.sigle, o.raison_sociale) as org_nom, h.produit, h.formulaire, h.redevance, h.depose_le, h.origine,
           d.etape_code = (cv.definition->>'initiale') as etape_initiale
    from demande_homologation h
    join dossier d on d.id = h.dossier_id
    join circuit_version cv on cv.id = d.circuit_version_id
    left join autorisation a on a.id = h.autorisation_id
    left join organisation o on o.id = d.organisation_id
    where h.dossier_id = ${f.id}`;
  if (!h) throw new Introuvable();
  const reglages = await parametreVersion(sql, h.parametre_id);
  if (!reglages) throw new Error("Demande d'homologation sans version de réglages lisible.");
  const t = reglages.parametre.types.find((x) => x.code === h.type_code);
  if (!t) throw new Error(`Type ${h.type_code} absent de la version ${reglages.numero} des réglages.`);
  const [lignes, paiements, listes] = await Promise.all([
    sql<{ id: string; libelle: string; etat: string; nom: string; version: number; origine: "agents" | "usagers" }[]>`
      select p.id, p.libelle, v.etat_analyse as etat, v.nom_fichier as nom, v.numero as version, p.origine
      from piece p
      join lateral (select etat_analyse, nom_fichier, numero from piece_version where piece_id = p.id order by numero desc limit 1) v on true
      where p.objet_type = 'dossier' and p.objet_id = ${f.id} and p.retiree_le is null and p.visibilite = 'dossier'
      order by p.cree_le`,
    sql<Paiement[]>`
      select id, objet, montant, reference, canal, statut, cree_le, paye_le, transaction
      from paiement where dossier_id = ${f.id} order by cree_le`,
    listesDuType(sql, t),
  ]);
  const pieces = piecesAttendues(t, lignes.map((l) => ({ libelle: l.libelle, saine_ou_en_attente: l.etat !== "infectee", infectee: l.etat === "infectee" })));
  const produitCtl = surAutorisation(h.famille) ? null : controlerProduit(h.produit);
  const form = controlerFormulaire(t, h.formulaire, listes, true);
  const regle = h.redevance === 0 || paiements.some((p) => p.objet === "redevance" && p.statut === "paye");
  const manques = manquesAuDepot({
    type: t,
    parametre: reglages.parametre,
    jour,
    pieces,
    erreursFormulaire: form.erreurs,
    produitValide: produitCtl === null || produitCtl.ok,
  });
  const ouverte = h.depose_le === null && h.etape_initiale && f.statut === "en_cours";
  return {
    fiche: f,
    dossierId: f.id,
    numero: f.numero,
    type: t,
    famille: h.famille,
    canal: h.canal,
    origine: h.origine,
    reglages,
    titulaire: h.organisation_id ? { id: h.organisation_id, nom: h.org_nom ?? "" } : null,
    autorisation: h.autorisation_id ? { id: h.autorisation_id, numero: h.aut_numero!, statut: h.aut_statut!, expire_le: h.aut_expire } : null,
    produit: produitCtl?.ok ? produitCtl.produit : null,
    produitBrut: h.produit,
    formulaire: form.valeurs,
    erreursFormulaire: form.erreurs,
    redevance: h.redevance,
    deposeLe: h.depose_le,
    pieces,
    fichiers: lignes.map((l) => ({ pieceId: l.id, libelle: l.libelle, nom: l.nom, version: l.version, etat: l.etat, origine: l.origine })),
    paiements,
    regle,
    manques,
    modifiable: ouverte && c !== null && peutPreparerDemande(c, f.portee, h.canal),
  };
}

/** La demande d'un dossier, si le compte voit le dossier ; sinon Introuvable. */
export async function etatDemande(sql: Sql, c: Compte, numero: string, jour: string): Promise<EtatDemande> {
  const f = await chargerFiche(sql, numero);
  if (!f || f.fonction !== "rs") throw new Introuvable();
  if (!peutLireDossier(c, f.portee)) throw new Introuvable();
  return lireDemande(sql, f, jour, c);
}

// ── Avant le dépôt : formulaire ─────────────────────────────────────────

async function demandeModifiable(ctx: Contexte, numero: string): Promise<EtatDemande> {
  const e = await etatDemande(ctx.sql, ctx.compte, numero, ctx.jour);
  if (!e.modifiable) {
    if (e.deposeLe) throw new ErreurMetier("Cette demande est déjà déposée : ce qui change passe par les échanges et les pièces.");
    throw new Introuvable();
  }
  return e;
}

/** Enregistre l'identification du produit et le formulaire, tant que la demande n'est pas déposée. */
export async function enregistrerDemande(ctx: Contexte, numero: string, s: { produit?: unknown; formulaire?: Record<string, unknown> }): Promise<void> {
  const e = await demandeModifiable(ctx, numero);
  let produit: ProduitDeclare | null = null;
  if (!surAutorisation(e.famille)) {
    const r = controlerProduit(s.produit ?? e.produitBrut);
    if (!r.ok) throw new ErreurMetier(`Identification du produit : ${premiereErreur(r.erreurs)}`);
    produit = r.produit;
  }
  const f = controlerFormulaire(e.type, s.formulaire ?? e.formulaire, await listesDuType(ctx.sql, e.type), false);
  if (Object.keys(f.erreurs).length) throw new ErreurMetier(premiereErreur(f.erreurs));
  await ctx.sql.begin(async (tx) => {
    const [d] = await tx<{ depose_le: string | null }[]>`select depose_le from demande_homologation where dossier_id = ${e.dossierId} for update`;
    if (d!.depose_le) throw new ErreurMetier("Cette demande vient d'être déposée : rechargez la page.");
    await tx`
      update demande_homologation set produit = ${tx.json((produit ?? {}) as postgres.JSONValue)}, formulaire = ${tx.json(f.valeurs as postgres.JSONValue)}
      where dossier_id = ${e.dossierId}`;
    if (produit) await tx`update dossier set objet = ${objetDeLaDemande(e.type, produit)} where id = ${e.dossierId}`;
    await journaliser(tx, {
      action: "homologation",
      compteId: ctx.compte.id,
      entite: "dossier",
      entiteId: e.dossierId,
      adresseIp: ctx.adresseIp,
      details: { operation: "formulaire", numero: e.numero },
    });
  });
}

// ── Paiement et dépôt ───────────────────────────────────────────────────

export type ReglagePaiement = {
  /** Développement seulement : la redevance est réputée réglée au portail (aucune plateforme de paiement). */
  simulation: boolean;
};

/** SIRI_PAIEMENT_SIMULATION n'a aucun effet en production. */
export function reglagePaiement(env: Record<string, string | undefined> = process.env): ReglagePaiement {
  return { simulation: env.SIRI_PAIEMENT_SIMULATION === "1" && env.NODE_ENV !== "production" };
}

const PNSP_ABSENTE =
  "Le paiement en ligne n'est pas encore raccordé à la plateforme nationale des services publics : réglez la redevance à l'agence, qui enregistre la quittance ; la demande partira alors d'elle-même.";

/**
 * Dépose la demande dans la transaction en cours : contrôles relus sous le
 * verrou du dossier, jour du dépôt, puis franchissement de l'étape initiale par
 * le déclencheur. Rend les événements à journaliser, ou null si quelque chose
 * manque encore (ce qui manque reste affiché au demandeur).
 */
async function deposerTx(tx: Tx, dossierId: string, jour: string, qui: { compteId: string; adresseIp?: string | null }): Promise<{ evenements: Evenement[]; manques: string[] }> {
  const [d] = await tx<{ numero: string; statut: string; depose_le: string | null }[]>`
    select d.numero, d.statut, h.depose_le from dossier d join demande_homologation h on h.dossier_id = d.id
    where d.id = ${dossierId} for update of d, h`;
  if (!d) throw new Introuvable();
  if (d.depose_le) return { evenements: [], manques: [] };
  const f = await chargerFiche(tx as unknown as Sql, d.numero);
  const e = await lireDemande(tx, f!, jour, null);
  if (e.manques.length || !e.regle) return { evenements: [], manques: e.manques.length ? e.manques : ["Régler la redevance."] };
  const t = e.fiche.definition.transitions.find((x) => x.de === e.fiche.etapeCode && x.declencheur === DECLENCHEUR_DEPOT);
  if (!t) throw new ErreurMetier("Le circuit de cette demande ne permet plus de la déposer : l'agence doit le corriger.");
  await tx`update demande_homologation set depose_le = ${jour} where dossier_id = ${dossierId}`;
  const r = await franchirTx(tx, {
    dossierId,
    action: t.action,
    declencheur: DECLENCHEUR_DEPOT,
    compteId: qui.compteId,
    jour,
    adresseIp: qui.adresseIp,
    autoriser: () => true,
  });
  return {
    evenements: [
      {
        action: "homologation",
        compteId: qui.compteId,
        entite: "dossier",
        entiteId: dossierId,
        adresseIp: qui.adresseIp,
        details: { operation: "depot", numero: d.numero, type: e.type.code, redevance: e.redevance, pieces: e.pieces.filter((p) => p.deposee).length },
      },
      ...r.evenements,
    ],
    manques: [],
  };
}

/**
 * Paie la redevance (si elle est due et pas encore réglée) et dépose la demande.
 * Sans plateforme de paiement raccordée, seule une quittance enregistrée par
 * l'agence règle la redevance (la simulation, en développement, la règle ici).
 */
export async function payerEtDeposer(ctx: Contexte, numero: string, reglage: ReglagePaiement = reglagePaiement()): Promise<{ deposee: boolean; reference: string | null }> {
  const e = await demandeModifiable(ctx, numero);
  if (e.manques.length) throw new ErreurMetier(e.manques[0]!);
  if (!e.regle && !reglage.simulation) throw new ErreurMetier(PNSP_ABSENTE);
  return ctx.sql.begin(async (tx) => {
    const evenements: Evenement[] = [];
    let reference: string | null = null;
    if (!e.regle) {
      const [n] = await tx<{ n: number }[]>`select count(*)::int as n from paiement where dossier_id = ${e.dossierId} and objet = 'redevance'`;
      reference = referencePaiement(e.numero, "redevance", n!.n + 1);
      const [p] = await tx<{ id: string }[]>`
        insert into paiement (dossier_id, objet, montant, reference, canal, statut, cree_par, paye_le, transaction)
        values (${e.dossierId}, 'redevance', ${e.redevance}, ${reference}, 'simulation', 'paye', ${ctx.compte.id}, now(), ${`SIMULATION-${reference}`})
        returning id`;
      evenements.push({
        action: "paiement",
        compteId: ctx.compte.id,
        entite: "dossier",
        entiteId: e.dossierId,
        adresseIp: ctx.adresseIp,
        details: { numero: e.numero, paiement: p!.id, objet: "redevance", montant: e.redevance, reference, canal: "simulation" },
      });
    }
    const r = await deposerTx(tx, e.dossierId, ctx.jour, { compteId: ctx.compte.id, adresseIp: ctx.adresseIp });
    if (r.manques.length) throw new ErreurMetier(r.manques[0]!);
    await journaliser(tx, [...evenements, ...r.evenements]);
    return { deposee: true, reference };
  });
}

/**
 * Enregistre une redevance réglée à l'agence (quittance), puis dépose la
 * demande si rien d'autre ne manque. Un agent qui en a le droit.
 */
export async function enregistrerQuittance(
  ctx: Contexte,
  numero: string,
  q: { quittance: string },
): Promise<{ reference: string; deposee: boolean }> {
  const f = await chargerFiche(ctx.sql, numero);
  if (!f || f.fonction !== "rs" || !peutEnregistrerQuittance(ctx.compte, f.portee)) throw new Introuvable();
  const quittance = q.quittance.trim();
  if (quittance.length < 2 || quittance.length > 120) throw new ErreurMetier("Indiquer le numéro de la quittance.");
  return ctx.sql.begin(async (tx) => {
    const [h] = await tx<{ redevance: number; depose_le: string | null }[]>`
      select redevance, depose_le from demande_homologation where dossier_id = ${f.id} for update`;
    if (!h) throw new Introuvable();
    if (h.redevance === 0) throw new ErreurMetier("Cette demande ne porte aucune redevance.");
    const [deja] = await tx<{ reference: string }[]>`select reference from paiement where dossier_id = ${f.id} and objet = 'redevance' and statut = 'paye'`;
    if (deja) throw new ErreurMetier(`La redevance est déjà réglée (${deja.reference}).`);
    await tx`update paiement set statut = 'annule' where dossier_id = ${f.id} and objet = 'redevance' and statut = 'attendu'`;
    const [n] = await tx<{ n: number }[]>`select count(*)::int as n from paiement where dossier_id = ${f.id} and objet = 'redevance'`;
    const reference = referencePaiement(f.numero, "redevance", n!.n + 1);
    const [p] = await tx<{ id: string }[]>`
      insert into paiement (dossier_id, objet, montant, reference, canal, statut, cree_par, paye_le, transaction, saisi_par)
      values (${f.id}, 'redevance', ${h.redevance}, ${reference}, 'hors_plateforme', 'paye', ${ctx.compte.id}, now(), ${quittance}, ${ctx.compte.id})
      returning id`;
    const evenements: Evenement[] = [
      {
        action: "paiement",
        compteId: ctx.compte.id,
        entite: "dossier",
        entiteId: f.id,
        adresseIp: ctx.adresseIp,
        details: { numero: f.numero, paiement: p!.id, objet: "redevance", montant: h.redevance, reference, canal: "hors_plateforme", quittance },
      },
    ];
    let deposee = false;
    if (!h.depose_le && f.statut === "en_cours") {
      const r = await deposerTx(tx, f.id, ctx.jour, { compteId: ctx.compte.id, adresseIp: ctx.adresseIp });
      deposee = r.evenements.length > 0;
      evenements.push(...r.evenements);
    }
    await journaliser(tx, evenements);
    return { reference, deposee };
  });
}
