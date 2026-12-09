import "server-only";
import type postgres from "postgres";
import { z } from "zod";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import type { EtatIdentite, Identites } from "@/lib/keycloak-admin";
import { motif } from "@/modules/referentiels/referentiels";
import { valider, type Auteur } from "@/modules/referentiels/saisie";

// Comptes des agents (droit administration.comptes, vérifié par l'appelant).
// L'administration ouvre le compte (adresse, nom, première affectation) ; SIRI
// crée l'identité Keycloak, et l'agent se connecte par lien magique. Les rôles
// viennent d'affectations datées, rattachées à une direction ; une suppléance
// donne à un agent les rôles d'un autre pendant son absence. Rien ne
// s'efface : une affectation se termine, un compte se désactive (seules une
// affectation ou une suppléance qui n'ont pas commencé s'annulent). SIRI ne
// perd jamais son dernier administrateur des rôles.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;

export type EtatAffectation = "en_cours" | "a_venir" | "terminee";

export type LigneCompte = {
  id: string;
  courriel: string;
  nom: string;
  prenom: string | null;
  actif: boolean;
  rattache: boolean;
  derniere_connexion_le: Date | null;
  /** Rôles du jour : « Évaluateur (Service des AMM) ». */
  roles: string[];
};

/** Les comptes des agents, avec leurs rôles du jour. */
export async function listeComptes(
  sql: Sql,
  jour: string,
  p: { q?: string; etat?: "actifs" | "desactives" | "tous" } = {},
  limite = 500,
): Promise<LigneCompte[]> {
  const m = motif(p.q);
  const etat = p.etat ?? "actifs";
  return sql<LigneCompte[]>`
    select c.id, c.courriel, c.nom, c.prenom, c.actif, c.oidc_sub is not null as rattache, c.derniere_connexion_le,
      coalesce((
        select array_agg(r.libelle || coalesce(' (' || d.libelle || ')', '') order by r.libelle)
        from affectation a join role r on r.id = a.role_id left join direction d on d.id = a.direction_id
        where a.compte_id = c.id and a.debut <= ${jour} and (a.fin is null or a.fin >= ${jour})
      ), '{}') as roles
    from compte c
    where c.espace = 'agents'
      ${etat === "actifs" ? sql`and c.actif` : etat === "desactives" ? sql`and not c.actif` : sql``}
      ${m ? sql`and (contient(c.courriel, ${m}) or contient(concat_ws(' ', c.prenom, c.nom), ${m}))` : sql``}
    order by c.nom, c.prenom
    limit ${limite}`;
}

export type Affectation = {
  id: string;
  role: string;
  role_libelle: string;
  role_actif: boolean;
  direction: string | null;
  direction_libelle: string | null;
  debut: string;
  fin: string | null;
  etat: EtatAffectation;
};

export type Suppleance = { id: string; autre_id: string; autre: string; debut: string; fin: string; motif: string | null; etat: EtatAffectation };

export type FicheCompte = {
  compte: { id: string; courriel: string; nom: string; prenom: string | null; actif: boolean; rattache: boolean; derniere_connexion_le: Date | null; cree_le: Date };
  affectations: Affectation[];
  /** Qui le remplace (il est titulaire). */
  remplace_par: Suppleance[];
  /** Qui il remplace (il est suppléant). */
  remplace: Suppleance[];
};

const etatDe = (debut: string, fin: string | null, jour: string): EtatAffectation =>
  debut > jour ? "a_venir" : fin !== null && fin < jour ? "terminee" : "en_cours";

export async function ficheCompte(sql: Sql, id: string, jour: string): Promise<FicheCompte | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const [compte] = await sql<FicheCompte["compte"][]>`
    select id, courriel, nom, prenom, actif, oidc_sub is not null as rattache, derniere_connexion_le, cree_le
    from compte where id = ${id} and espace = 'agents'`;
  if (!compte) return null;
  const [affectations, supp] = await Promise.all([
    sql<Omit<Affectation, "etat">[]>`
      select a.id, r.code as role, r.libelle as role_libelle, r.actif as role_actif, d.code as direction, d.libelle as direction_libelle, a.debut, a.fin
      from affectation a join role r on r.id = a.role_id left join direction d on d.id = a.direction_id
      where a.compte_id = ${id}
      order by (a.fin is null or a.fin >= ${jour}) desc, a.debut desc`,
    sql<(Omit<Suppleance, "etat" | "autre_id" | "autre"> & { titulaire_id: string; suppleant_id: string; titulaire: string; suppleant: string })[]>`
      select s.id, s.titulaire_id, s.suppleant_id, s.debut, s.fin, s.motif,
        trim(concat_ws(' ', t.prenom, t.nom)) as titulaire, trim(concat_ws(' ', u.prenom, u.nom)) as suppleant
      from suppleance s join compte t on t.id = s.titulaire_id join compte u on u.id = s.suppleant_id
      where (s.titulaire_id = ${id} or s.suppleant_id = ${id}) and s.fin >= ${jour}::date - 90
      order by s.debut desc`,
  ]);
  const vers = (s: (typeof supp)[number], titulaire: boolean): Suppleance => ({
    id: s.id,
    autre_id: titulaire ? s.suppleant_id : s.titulaire_id,
    autre: titulaire ? s.suppleant : s.titulaire,
    debut: s.debut,
    fin: s.fin,
    motif: s.motif,
    etat: etatDe(s.debut, s.fin, jour),
  });
  return {
    compte,
    affectations: affectations.map((a) => ({ ...a, etat: etatDe(a.debut, a.fin, jour) })),
    remplace_par: supp.filter((s) => s.titulaire_id === id).map((s) => vers(s, true)),
    remplace: supp.filter((s) => s.suppleant_id === id).map((s) => vers(s, false)),
  };
}

/** Rôles d'agent en service et directions en activité, pour les listes de choix. */
export async function choixAffectation(sql: Sql) {
  const [roles, directions] = await Promise.all([
    sql<{ code: string; libelle: string }[]>`select code, libelle from role where espace = 'agents' and actif order by libelle`,
    sql<{ code: string; libelle: string }[]>`select code, libelle from direction where actif order by libelle`,
  ]);
  return { roles, directions };
}

/** Agents actifs qu'on peut désigner comme suppléant (tous sauf lui). */
export async function suppleantsPossibles(sql: Sql, sauf: string) {
  return sql<{ id: string; nom: string }[]>`
    select id, trim(concat_ws(' ', prenom, nom)) as nom from compte
    where espace = 'agents' and actif and id <> ${sauf} order by nom, prenom`;
}

// ── Garde du dernier administrateur ─────────────────────────────────────

/**
 * Vrai s'il reste, hors du compte et de l'affectation exclus, un compte agent
 * actif qui tient aujourd'hui, par sa propre affectation ouverte, un rôle
 * actif portant administration.roles.
 */
async function resteUnAdministrateur(tx: Tx, jour: string, sauf: { compte?: string; affectation?: string }): Promise<boolean> {
  const [x] = await tx`
    select 1 from affectation a
    join compte c on c.id = a.compte_id and c.actif and c.espace = 'agents'
    join role r on r.id = a.role_id and r.actif
    join role_droit d on d.role_id = r.id and d.droit = 'administration.roles'
    where a.debut <= ${jour} and a.fin is null
      ${sauf.compte ? tx`and a.compte_id <> ${sauf.compte}` : tx``}
      ${sauf.affectation ? tx`and a.id <> ${sauf.affectation}` : tx``}
    limit 1`;
  return !!x;
}

const DERNIER =
  "Ce serait retirer à SIRI son dernier administrateur des rôles : affectez d'abord un autre agent à un rôle qui porte « Rôles, directions et droits ».";

// ── Saisie ──────────────────────────────────────────────────────────────

const jourIso = (m: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, m);
const nom = z.string().trim().min(1, "Indiquez le nom.").max(200, "Nom : 200 caractères au plus.");
const prenom = z.string().trim().max(200, "Prénom : 200 caractères au plus.").transform((x) => x || null);

const schemaOuverture = z.object({
  courriel: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, "Adresse électronique invalide : nom@agence.bj par exemple."),
  nom,
  prenom,
  role: z.string().min(1, "Choisissez le rôle."),
  direction: z.string().trim().transform((x) => x || null),
  debut: jourIso("Indiquez la date de début de l'affectation."),
});

async function roleAgent(tx: Tx, code: string) {
  const [r] = await tx<{ id: string; libelle: string }[]>`select id, libelle from role where code = ${code} and espace = 'agents' and actif`;
  if (!r) throw new ErreurMetier("Ce rôle n'existe plus ou a été retiré : rechargez la page.");
  return r;
}

async function directionActive(tx: Tx, code: string | null) {
  if (!code) return null;
  const [d] = await tx<{ id: string }[]>`select id from direction where code = ${code} and actif`;
  if (!d) throw new ErreurMetier("Cette direction n'existe plus ou a été retirée : rechargez la page.");
  return d.id;
}

/** Ouvre le compte d'un agent avec sa première affectation, et son identité Keycloak. */
export async function ouvrirCompte(
  sql: Sql,
  qui: Auteur,
  brut: { courriel: string; nom: string; prenom: string; role: string; direction: string; debut: string },
  identites: Identites,
  jour: string,
): Promise<{ id: string; keycloak: EtatIdentite }> {
  const n = valider(schemaOuverture, brut);
  if (n.debut < jour) throw new ErreurMetier("L'affectation ne peut pas commencer avant aujourd'hui.");
  return sql.begin(async (tx) => {
    const [existe] = await tx<{ nom: string; actif: boolean }[]>`select nom, actif from compte where espace = 'agents' and courriel = ${n.courriel}`;
    if (existe) {
      throw new ErreurMetier(
        `Un compte existe déjà à cette adresse (${existe.nom}${existe.actif ? "" : ", désactivé"}) : ouvrez sa fiche${existe.actif ? "" : " pour le réactiver"}.`,
      );
    }
    const r = await roleAgent(tx, n.role);
    const directionId = await directionActive(tx, n.direction);
    const [c] = await tx<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom, cree_par) values ('agents', ${n.courriel}, ${n.nom}, ${n.prenom}, ${qui.compteId}) returning id`;
    await tx`
      insert into affectation (compte_id, role_id, direction_id, debut, cree_par)
      values (${c!.id}, ${r.id}, ${directionId}, ${n.debut}, ${qui.compteId})`;
    const keycloak = await identites.assurer({ courriel: n.courriel, prenom: n.prenom, nom: n.nom });
    await journaliser(tx, {
      action: "creation",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "compte",
      entiteId: c!.id,
      details: { courriel: n.courriel, nom: n.nom, prenom: n.prenom, role: n.role, direction: n.direction, debut: n.debut, keycloak },
    });
    return { id: c!.id, keycloak };
  });
}

async function verrouillerCompte(tx: Tx, id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Introuvable();
  const [c] = await tx<{ id: string; courriel: string; nom: string; prenom: string | null; actif: boolean }[]>`
    select id, courriel, nom, prenom, actif from compte where id = ${id} and espace = 'agents' for update`;
  if (!c) throw new Introuvable();
  return c;
}

/** Nom et prénom (l'adresse, elle, relie le compte à son identité Keycloak). */
export async function reglerIdentite(sql: Sql, qui: Auteur, id: string, brut: { nom: string; prenom: string }): Promise<void> {
  const n = valider(z.object({ nom, prenom }), brut);
  await sql.begin(async (tx) => {
    const c = await verrouillerCompte(tx, id);
    const changements: Record<string, { avant: string | null; apres: string | null }> = {};
    if (c.nom !== n.nom) changements.nom = { avant: c.nom, apres: n.nom };
    if (c.prenom !== n.prenom) changements.prenom = { avant: c.prenom, apres: n.prenom };
    if (!Object.keys(changements).length) throw new ErreurMetier("Rien n'a changé.");
    await tx`update compte set nom = ${n.nom}, prenom = ${n.prenom} where id = ${c.id}`;
    await journaliser(tx, { action: "maj", compteId: qui.compteId, adresseIp: qui.adresseIp, entite: "compte", entiteId: c.id, details: { changements } });
  });
}

/** Désactive un compte (et son identité Keycloak, sessions fermées) ou le réactive. */
export async function basculerCompte(sql: Sql, qui: Auteur, id: string, actif: boolean, identites: Identites, jour: string): Promise<EtatIdentite> {
  return sql.begin(async (tx) => {
    const c = await verrouillerCompte(tx, id);
    if (c.actif === actif) throw new ErreurMetier(actif ? "Ce compte est déjà actif." : "Ce compte est déjà désactivé.");
    if (!actif) {
      if (c.id === qui.compteId) throw new ErreurMetier("Vous ne pouvez pas désactiver votre propre compte : demandez-le à un autre administrateur.");
      if (!(await resteUnAdministrateur(tx, jour, { compte: c.id }))) throw new ErreurMetier(DERNIER);
    }
    await tx`update compte set actif = ${actif} where id = ${c.id}`;
    const keycloak = actif
      ? await identitesReactivees(identites, c)
      : await identites.basculer(c.courriel, false);
    await journaliser(tx, {
      action: actif ? "maj" : "desactivation",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "compte",
      entiteId: c.id,
      details: actif ? { operation: "reactivation", keycloak } : { keycloak },
    });
    return keycloak;
  });
}

const identitesReactivees = (identites: Identites, c: { courriel: string; nom: string; prenom: string | null }) =>
  identites.assurer({ courriel: c.courriel, prenom: c.prenom, nom: c.nom });

/** Crée (ou réactive) l'identité Keycloak d'un compte actif, après un échec ou une configuration tardive. */
export async function synchroniserIdentite(sql: Sql, qui: Auteur, id: string, identites: Identites): Promise<EtatIdentite> {
  return sql.begin(async (tx) => {
    const c = await verrouillerCompte(tx, id);
    if (!c.actif) throw new ErreurMetier("Réactivez d'abord le compte.");
    const keycloak = await identites.assurer({ courriel: c.courriel, prenom: c.prenom, nom: c.nom });
    await journaliser(tx, {
      action: "maj",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "compte",
      entiteId: c.id,
      details: { operation: "identite_keycloak", keycloak },
    });
    return keycloak;
  });
}

// ── Affectations ────────────────────────────────────────────────────────

const schemaAffectation = z.object({
  role: z.string().min(1, "Choisissez le rôle."),
  direction: z.string().trim().transform((x) => x || null),
  debut: jourIso("Indiquez la date de début."),
  fin: z
    .string()
    .trim()
    .transform((x) => x || null)
    .pipe(jourIso("Date de fin invalide.").nullable()),
});

export async function ajouterAffectation(
  sql: Sql,
  qui: Auteur,
  compteId: string,
  brut: { role: string; direction: string; debut: string; fin: string },
  jour: string,
): Promise<void> {
  const n = valider(schemaAffectation, brut);
  if (n.debut < jour) throw new ErreurMetier("Une affectation ne peut pas commencer avant aujourd'hui.");
  if (n.fin && n.fin < n.debut) throw new ErreurMetier("La fin précède le début : corrigez les dates.");
  await sql.begin(async (tx) => {
    const c = await verrouillerCompte(tx, compteId);
    if (!c.actif) throw new ErreurMetier("Ce compte est désactivé : réactivez-le d'abord.");
    const r = await roleAgent(tx, n.role);
    const directionId = await directionActive(tx, n.direction);
    const [chevauche] = await tx`
      select 1 from affectation where compte_id = ${c.id} and role_id = ${r.id} and direction_id is not distinct from ${directionId}
        and (fin is null or fin >= ${n.debut}) and (${n.fin}::date is null or debut <= ${n.fin}::date)`;
    if (chevauche) throw new ErreurMetier(`Il a déjà ce rôle dans cette direction sur ces dates : prolongez ou terminez l'affectation existante.`);
    const [a] = await tx<{ id: string }[]>`
      insert into affectation (compte_id, role_id, direction_id, debut, fin, cree_par)
      values (${c.id}, ${r.id}, ${directionId}, ${n.debut}, ${n.fin}, ${qui.compteId}) returning id`;
    await journaliser(tx, {
      action: "affectation",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "affectation",
      entiteId: a!.id,
      details: { operation: "ajout", compte: c.id, role: n.role, direction: n.direction, debut: n.debut, fin: n.fin },
    });
  });
}

/**
 * Termine une affectation à une date (son dernier jour, hier au plus tôt), ou
 * l'annule si elle n'a pas commencé. Refusé si c'est la dernière à donner
 * l'administration des rôles.
 */
export async function terminerAffectation(sql: Sql, qui: Auteur, affectationId: string, finBrute: string, jour: string): Promise<"terminee" | "annulee"> {
  if (!/^[0-9a-f-]{36}$/.test(affectationId)) throw new Introuvable();
  return sql.begin(async (tx) => {
    const [a] = await tx<{ id: string; compte_id: string; debut: string; fin: string | null; role: string; administre: boolean }[]>`
      select a.id, a.compte_id, a.debut, a.fin, r.code as role,
        exists (select 1 from role_droit d where d.role_id = r.id and d.droit = 'administration.roles') and r.actif as administre
      from affectation a join role r on r.id = a.role_id where a.id = ${affectationId} for update of a`;
    if (!a) throw new Introuvable();
    await verrouillerCompte(tx, a.compte_id);
    if (a.fin !== null && a.fin < jour) throw new ErreurMetier("Cette affectation est déjà terminée.");
    if (a.administre && !(await resteUnAdministrateur(tx, jour, { affectation: a.id }))) throw new ErreurMetier(DERNIER);
    let issue: "terminee" | "annulee";
    let fin: string | null = null;
    if (a.debut > jour) {
      await tx`delete from affectation where id = ${a.id}`;
      issue = "annulee";
    } else {
      fin = valider(jourIso("Indiquez le dernier jour de l'affectation."), finBrute.trim());
      const hier = new Date(`${jour}T12:00:00Z`);
      hier.setUTCDate(hier.getUTCDate() - 1);
      const plusTot = hier.toISOString().slice(0, 10);
      if (fin < a.debut) throw new ErreurMetier("Le dernier jour précède le début de l'affectation : corrigez la date.");
      if (fin < plusTot) throw new ErreurMetier("Le dernier jour ne peut pas remonter avant hier : le journal garde ce qui a été fait jusque-là.");
      if (a.fin !== null && fin > a.fin) throw new ErreurMetier("Pour prolonger une affectation, ajoutez-en une nouvelle.");
      await tx`update affectation set fin = ${fin} where id = ${a.id}`;
      issue = "terminee";
    }
    await journaliser(tx, {
      action: "affectation",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "affectation",
      entiteId: a.id,
      details: { operation: issue === "annulee" ? "annulation" : "fin", compte: a.compte_id, role: a.role, debut: a.debut, fin },
    });
    return issue;
  });
}

// ── Suppléances ─────────────────────────────────────────────────────────

const schemaSuppleance = z.object({
  suppleant: z.string().regex(/^[0-9a-f-]{36}$/, "Choisissez le suppléant."),
  debut: jourIso("Indiquez le premier jour de l'absence."),
  fin: jourIso("Indiquez le dernier jour de l'absence."),
  motif: z.string().trim().max(300, "Motif : 300 caractères au plus.").transform((x) => x || null),
});

/** Désigne le suppléant d'un agent pour une absence (les rôles du titulaire lui sont prêtés). */
export async function ajouterSuppleance(
  sql: Sql,
  qui: Auteur,
  titulaireId: string,
  brut: { suppleant: string; debut: string; fin: string; motif: string },
  jour: string,
): Promise<void> {
  const n = valider(schemaSuppleance, brut);
  if (n.debut < jour) throw new ErreurMetier("Une suppléance ne peut pas commencer avant aujourd'hui.");
  if (n.fin < n.debut) throw new ErreurMetier("Le dernier jour précède le premier : corrigez les dates.");
  if (n.suppleant === titulaireId) throw new ErreurMetier("Un agent ne se supplée pas lui-même.");
  await sql.begin(async (tx) => {
    const t = await verrouillerCompte(tx, titulaireId);
    if (!t.actif) throw new ErreurMetier("Ce compte est désactivé : une suppléance n'a plus d'objet.");
    const [s] = await tx<{ nom: string; actif: boolean }[]>`
      select trim(concat_ws(' ', prenom, nom)) as nom, actif from compte where id = ${n.suppleant} and espace = 'agents'`;
    if (!s || !s.actif) throw new ErreurMetier("Ce suppléant n'a plus de compte actif : choisissez-en un autre.");
    const [deja] = await tx`
      select 1 from suppleance where titulaire_id = ${t.id} and suppleant_id = ${n.suppleant} and fin >= ${n.debut} and debut <= ${n.fin}`;
    if (deja) throw new ErreurMetier(`${s.nom} le supplée déjà sur une partie de ces dates : écourtez d'abord l'autre suppléance.`);
    const [x] = await tx<{ id: string }[]>`
      insert into suppleance (titulaire_id, suppleant_id, debut, fin, motif, cree_par)
      values (${t.id}, ${n.suppleant}, ${n.debut}, ${n.fin}, ${n.motif}, ${qui.compteId}) returning id`;
    await journaliser(tx, {
      action: "suppleance",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "suppleance",
      entiteId: x!.id,
      details: { operation: "ajout", titulaire: t.id, suppleant: n.suppleant, debut: n.debut, fin: n.fin, motif: n.motif },
    });
  });
}

/** Met fin à une suppléance (hier soir) ou l'annule si elle n'a pas commencé. */
export async function arreterSuppleance(sql: Sql, qui: Auteur, id: string, jour: string): Promise<"annulee" | "arretee"> {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Introuvable();
  return sql.begin(async (tx) => {
    const [s] = await tx<{ id: string; titulaire_id: string; suppleant_id: string; debut: string; fin: string }[]>`
      select id, titulaire_id, suppleant_id, debut, fin from suppleance where id = ${id} for update`;
    if (!s) throw new Introuvable();
    if (s.fin < jour) throw new ErreurMetier("Cette suppléance est déjà terminée.");
    let issue: "annulee" | "arretee";
    let fin = s.fin;
    if (s.debut >= jour) {
      await tx`delete from suppleance where id = ${s.id}`;
      issue = "annulee";
    } else {
      const hier = new Date(`${jour}T12:00:00Z`);
      hier.setUTCDate(hier.getUTCDate() - 1);
      fin = hier.toISOString().slice(0, 10);
      await tx`update suppleance set fin = ${fin} where id = ${s.id}`;
      issue = "arretee";
    }
    await journaliser(tx, {
      action: "suppleance",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "suppleance",
      entiteId: s.id,
      details: { operation: issue === "annulee" ? "annulation" : "fin_anticipee", titulaire: s.titulaire_id, suppleant: s.suppleant_id, debut: s.debut, fin },
    });
    return issue;
  });
}
