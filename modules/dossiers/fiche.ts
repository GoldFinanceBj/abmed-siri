import "server-only";
import { FONCTIONS_A_TITULAIRE, peutLireDossier, type Compte, type PorteeDossier } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { actionsDe, etapeDe, schemaDefinition, type Definition, type Etape, type Transition } from "@/modules/circuits/definition";
import type { EtapeOuverte } from "@/modules/circuits/moteur";

// La fiche d'un dossier (vue 360°) : son état, ses étapes, ce qui vient
// ensuite, ses échanges et son journal. Lue seulement pour qui peut la voir
// (peutLireDossier) ; pour les autres, le dossier n'existe pas.

export type LigneEtape = {
  id: string;
  code: string;
  libelle: string;
  roleCode: string | null;
  acteur: "agence" | "demandeur" | "systeme";
  attribueA: string | null;
  attribueNom: string | null;
  dateEntree: string;
  echeance: string | null;
  dateSortie: string | null;
  action: string | null;
  actionLibelle: string | null;
  motif: string | null;
  parNom: string | null;
  finale: boolean;
};

export type Message = { id: string; compteId: string; auteur: string; espace: "agents" | "usagers"; texte: string; creeLe: Date };
export type LigneJournal = { id: string; action: string; qui: string | null; survenuLe: Date; details: Record<string, unknown> };

export type Fiche = {
  id: string;
  numero: string;
  fonction: string;
  objet: string;
  statut: "en_cours" | "clos" | "abandonne";
  etapeCode: string;
  demandeurId: string | null;
  demandeurNom: string | null;
  organisationNom: string | null;
  dateDepot: string;
  echeanceGlobale: string | null;
  delaiGlobalJours: number | null;
  joursArret: number;
  circuitLibelle: string;
  circuitVersion: number;
  definition: Definition;
  roles: ReadonlyMap<string, string>;
  /** Étapes passées et en cours, dans l'ordre (l'étape finale atteinte comprise). */
  etapes: LigneEtape[];
  /** L'étape ouverte et sa définition, si le dossier est en cours. */
  ouverte: { ligne: LigneEtape; etape: Etape; transitions: Transition[] } | null;
  /** Suite prévue depuis l'étape ouverte, par la première issue de chaque étape, jusqu'à une fin. */
  suite: Etape[];
  portee: PorteeDossier;
};

/** L'étape ouverte telle que le moteur et les contrôles de droits la lisent. */
export function ouverteDe(e: LigneEtape): EtapeOuverte {
  return { id: e.id, etape_code: e.code, role_code: e.roleCode, acteur: e.acteur, attribue_a: e.attribueA, date_entree: e.dateEntree };
}

/** Rôles qui agissent dans un circuit : ceux de ses étapes et de ses escalades. */
export function rolesDuCircuit(d: Definition): Set<string> {
  const r = new Set<string>();
  for (const e of d.etapes) {
    if (e.role) r.add(e.role);
    if (e.escalade) r.add(e.escalade.role);
  }
  return r;
}

/**
 * Suite prévue après une étape : on suit la première issue de chaque étape,
 * sans repasser par une étape déjà vue, jusqu'à une étape finale (incluse).
 */
export function suitePrevue(d: Definition, depuis: string): Etape[] {
  const vues = new Set([depuis]);
  const suite: Etape[] = [];
  let code = depuis;
  for (let i = 0; i < d.etapes.length; i++) {
    const t = actionsDe(d, code).find((x) => !vues.has(x.vers));
    if (!t) break;
    const e = etapeDe(d, t.vers);
    suite.push(e);
    vues.add(e.code);
    if (e.finale) break;
    code = e.code;
  }
  return suite;
}

function nomDe(prenom: string | null, nom: string | null): string | null {
  return nom ? [prenom, nom].filter(Boolean).join(" ") : null;
}

export async function chargerFiche(sql: Sql, numero: string): Promise<Fiche | null> {
  const [d] = await sql<{
    id: string; numero: string; fonction: string; objet: string; statut: Fiche["statut"]; etape_code: string;
    demandeur_id: string | null; dem_nom: string | null; dem_prenom: string | null; org_nom: string | null;
    organisation_id: string | null; produit_id: string | null; cree_par: string | null;
    date_depot: string; echeance_globale: string | null; delai_global_jours: number | null; jours_arret: number;
    circuit_libelle: string; version: number; definition: unknown;
  }[]>`
    select d.id, d.numero, d.fonction, d.objet, d.statut, d.etape_code, d.demandeur_id, d.organisation_id, d.produit_id, d.cree_par,
           dem.nom as dem_nom, dem.prenom as dem_prenom, coalesce(o.sigle, o.raison_sociale) as org_nom,
           d.date_depot, d.echeance_globale, d.delai_global_jours, d.jours_arret,
           c.libelle as circuit_libelle, cv.numero as version, cv.definition
    from dossier d
    join circuit_version cv on cv.id = d.circuit_version_id
    join circuit c on c.id = cv.circuit_id
    left join compte dem on dem.id = d.demandeur_id
    left join organisation o on o.id = d.organisation_id
    where d.numero = ${numero}`;
  if (!d) return null;
  const definition = schemaDefinition.parse(d.definition);
  const rolesCircuit = rolesDuCircuit(definition);
  const [lignes, roles, representants] = await Promise.all([
    sql<{
      id: string; etape_code: string; role_code: string | null; acteur: LigneEtape["acteur"]; attribue_a: string | null;
      at_nom: string | null; at_prenom: string | null; date_entree: string; echeance: string | null; date_sortie: string | null;
      action: string | null; motif: string | null; par_compte_id: string | null; par_nom: string | null; par_prenom: string | null;
    }[]>`
      select e.id, e.etape_code, e.role_code, e.acteur, e.attribue_a, at.nom as at_nom, at.prenom as at_prenom,
             e.date_entree, e.echeance, e.date_sortie, e.action, e.motif, e.par_compte_id,
             par.nom as par_nom, par.prenom as par_prenom
      from etape_dossier e
      left join compte at on at.id = e.attribue_a
      left join compte par on par.id = e.par_compte_id
      where e.dossier_id = ${d.id}
      order by e.entree_le, e.id`,
    rolesCircuit.size
      ? sql<{ code: string; libelle: string }[]>`select code, libelle from role where code in ${sql([...rolesCircuit])}`
      : Promise.resolve([]),
    representantsDe(sql, d),
  ]);
  const designes = await designesDuDossier(sql, d.id);
  const etapes: LigneEtape[] = lignes.map((l) => {
    const e = definition.etapes.find((x) => x.code === l.etape_code);
    const t = l.action ? definition.transitions.find((x) => x.de === l.etape_code && x.action === l.action) : undefined;
    return {
      id: l.id,
      code: l.etape_code,
      libelle: e?.libelle ?? l.etape_code,
      roleCode: l.role_code,
      acteur: l.acteur,
      attribueA: l.attribue_a,
      attribueNom: nomDe(l.at_prenom, l.at_nom),
      dateEntree: l.date_entree,
      echeance: l.echeance,
      dateSortie: l.date_sortie,
      action: l.action,
      actionLibelle: t?.libelle ?? null,
      motif: l.motif,
      parNom: nomDe(l.par_prenom, l.par_nom),
      finale: e?.finale ?? false,
    };
  });
  // Qui a ouvert le dossier y est intervenu (un agent qui saisit une demande reçue sur papier).
  const intervenants = new Set<string>(d.cree_par ? [d.cree_par] : []);
  for (const l of lignes) {
    if (l.par_compte_id) intervenants.add(l.par_compte_id);
    if (l.attribue_a) intervenants.add(l.attribue_a);
  }
  const ligneOuverte = d.statut === "en_cours" ? etapes.find((x) => x.dateSortie === null) : undefined;
  const ouverte = ligneOuverte
    ? { ligne: ligneOuverte, etape: etapeDe(definition, ligneOuverte.code), transitions: actionsDe(definition, ligneOuverte.code) }
    : null;
  return {
    id: d.id,
    numero: d.numero,
    fonction: d.fonction,
    objet: d.objet,
    statut: d.statut,
    etapeCode: d.etape_code,
    demandeurId: d.demandeur_id,
    demandeurNom: nomDe(d.dem_prenom, d.dem_nom),
    organisationNom: d.org_nom,
    dateDepot: d.date_depot,
    echeanceGlobale: d.echeance_globale,
    delaiGlobalJours: d.delai_global_jours,
    joursArret: d.jours_arret,
    circuitLibelle: d.circuit_libelle,
    circuitVersion: d.version,
    definition,
    roles: new Map(roles.map((r) => [r.code, r.libelle])),
    etapes,
    ouverte,
    suite: ouverte ? suitePrevue(definition, ouverte.ligne.code) : [],
    portee: { demandeur_id: d.demandeur_id, statut: d.statut, rolesCircuit, intervenants, designes, fonction: d.fonction, representants },
  };
}

/**
 * Comptes du portail qui représentent le titulaire d'une demande à cet
 * instant (représentation en cours, compte actif ; un collaborateur limité à
 * certains produits ne suit que les demandes de ces produits, et celles qu'il
 * a ouvertes). Seulement pour une demande d'un titulaire (homologation,
 * ouverte au dépôt) ; ailleurs, undefined : le demandeur seul suit son dossier.
 */
type DossierDuTitulaire = { id: string; fonction: string; organisation_id: string | null; produit_id: string | null; demandeur_id: string | null };

async function representantsDe(sql: Sql, d: DossierDuTitulaire): Promise<ReadonlySet<string> | undefined> {
  if (!FONCTIONS_A_TITULAIRE.has(d.fonction) || !d.organisation_id) return undefined;
  // Demande d'homologation, ou démarche d'une autre fonction (lot 6) portée par un titulaire.
  const [demande] = await sql`
    select 1 from demande_homologation where dossier_id = ${d.id}
    union all select 1 from demarche where dossier_id = ${d.id}`;
  if (!demande) return undefined;
  const l = await sql<{ compte_id: string }[]>`
    select r.compte_id from representation r join compte c on c.id = r.compte_id
    where r.organisation_id = ${d.organisation_id} and c.actif and c.espace = 'usagers'
      and r.debut <= now() and (r.fin is null or r.fin > now())
      and (r.produits is null or ${d.produit_id}::uuid = any (r.produits) or r.compte_id = ${d.demandeur_id}::uuid)`;
  return new Set(l.map((x) => x.compte_id));
}

/** Représentants du titulaire d'un dossier, par son identifiant (contrôle d'un geste sur l'étape ouverte). */
export async function representantsDuDossier(sql: Sql, dossierId: string): Promise<ReadonlySet<string> | undefined> {
  const [d] = await sql<DossierDuTitulaire[]>`
    select id, fonction, organisation_id, produit_id, demandeur_id from dossier where id = ${dossierId}`;
  return d ? representantsDe(sql, d) : undefined;
}

/** Comptes désignés sur un dossier (experts) : vue designation_dossier. */
export async function designesDuDossier(sql: Sql, dossierId: string): Promise<ReadonlySet<string>> {
  const l = await sql<{ compte_id: string }[]>`select compte_id from designation_dossier where dossier_id = ${dossierId}`;
  return new Set(l.map((x) => x.compte_id));
}

/** La fiche, si le compte peut la voir ; sinon null (la page répond 404). */
export async function ficheLisible(sql: Sql, c: Compte, numero: string): Promise<Fiche | null> {
  const f = await chargerFiche(sql, numero);
  return f && peutLireDossier(c, f.portee) ? f : null;
}

export async function messagesDuDossier(sql: Sql, dossierId: string): Promise<Message[]> {
  const l = await sql<{ id: string; compte_id: string; nom: string; prenom: string | null; espace: Message["espace"]; texte: string; cree_le: Date }[]>`
    select m.id, m.compte_id, c.nom, c.prenom, c.espace, m.texte, m.cree_le
    from message_dossier m join compte c on c.id = m.compte_id
    where m.dossier_id = ${dossierId}
    order by m.cree_le, m.id`;
  return l.map((m) => ({ id: m.id, compteId: m.compte_id, auteur: nomDe(m.prenom, m.nom)!, espace: m.espace, texte: m.texte, creeLe: m.cree_le }));
}

export async function journalDuDossier(sql: Sql, dossierId: string): Promise<LigneJournal[]> {
  const l = await sql<{ id: string; action: string; nom: string | null; prenom: string | null; survenu_le: Date; details: Record<string, unknown> }[]>`
    select e.id::text as id, e.action, c.nom, c.prenom, e.survenu_le, e.details
    from evenement e left join compte c on c.id = e.compte_id
    where e.entite = 'dossier' and e.entite_id = ${dossierId}
    order by e.id desc
    limit 200`;
  return l.map((x) => ({ id: x.id, action: x.action, qui: nomDe(x.prenom, x.nom), survenuLe: x.survenu_le, details: x.details }));
}

/** Agents qui tiennent un rôle au jour dit (titulaires et suppléants) : à qui l'on peut attribuer une étape. */
export async function porteursDuRole(sql: Sql, role: string, jour: string): Promise<{ id: string; nom: string }[]> {
  const l = await sql<{ id: string; nom: string; prenom: string | null }[]>`
    with titulaires as (
      select a.compte_id from affectation a join role r on r.id = a.role_id join compte c on c.id = a.compte_id
      where r.code = ${role} and r.actif and c.actif and a.debut <= ${jour} and (a.fin is null or a.fin >= ${jour})),
    tous as (
      select compte_id as id from titulaires
      union
      select s.suppleant_id from suppleance s join compte c on c.id = s.suppleant_id
      where s.titulaire_id in (select compte_id from titulaires) and c.actif and s.debut <= ${jour} and s.fin >= ${jour})
    select c.id, c.nom, c.prenom from tous join compte c on c.id = tous.id
    order by c.nom, c.prenom`;
  return l.map((x) => ({ id: x.id, nom: nomDe(x.prenom, x.nom)! }));
}
