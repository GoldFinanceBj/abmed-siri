import "server-only";
import type postgres from "postgres";
import { z } from "zod";
import type { Sql } from "@/lib/base";
import { DROITS, estDroit, type Droit } from "@/lib/droits";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import { valider, type Auteur } from "@/modules/referentiels/saisie";

// Rôles et droits (droit administration.roles, vérifié par l'appelant). Un
// rôle porte un profil d'intervenant et des droits ; les comptes le reçoivent
// par une affectation datée. Un rôle ne s'efface pas : il se retire, sauf
// s'il agit dans un circuit en vigueur. Personne ne peut retirer à SIRI son
// dernier administrateur des rôles. Chaque geste est journalisé
// (« parametrage », entité « role »).

type Tx = postgres.TransactionSql<{ dateSeule: string }>;

/** Les onze profils d'intervenants (docs/exigences/acteurs.csv). */
export const PROFILS = {
  agent: "Agent de l'agence",
  signataire: "Signataire",
  membre_instance: "Membre d'une instance (commission, comité)",
  expert: "Expert externe ou observateur",
  partenaire: "Organisme partenaire",
  terrain: "Intervenant de terrain",
  tutelle: "Tutelle",
  administration: "Administration de SIRI",
  usager_pro: "Usager professionnel (déposant, titulaire)",
  declarant: "Déclarant (vigilances)",
  public: "Public",
} as const;
export type Profil = keyof typeof PROFILS;

export const ESPACES = { agents: "Agents (agence, instances, experts)", usagers: "Usagers (portail externe)" } as const;

/** Familles de droits, dans l'ordre de l'écran. */
export const FAMILLES_DROITS: [prefixe: string, libelle: string][] = [
  ["dossiers", "Dossiers"],
  ["documents", "Documents produits"],
  ["referentiels", "Référentiels"],
  ["inspection", "Inspection"],
  ["homologation", "Homologation"],
  ["vigilance", "Vigilance"],
  ["licences", "Licences et autorisations"],
  ["marche", "Surveillance du marché"],
  ["laboratoire", "Laboratoire"],
  ["essais", "Essais cliniques"],
  ["liberation", "Libération de lots"],
  ["systeme", "Système réglementaire"],
  ["pilotage", "Pilotage"],
  ["parametrage", "Paramétrage"],
  ["administration", "Administration"],
  ["journal", "Journal d'audit"],
];

export type UsageRole = { circuit: string; circuit_libelle: string; statut: "publiee" | "brouillon"; etape: string; nature: "agit" | "escalade" };

export type LigneRole = {
  id: string;
  code: string;
  libelle: string;
  profil: Profil;
  espace: "agents" | "usagers";
  description: string | null;
  actif: boolean;
  droits: Droit[];
  titulaires: number;
  etapes: number;
};

/** Étapes des circuits (en vigueur ou en brouillon) où un rôle agit ou reçoit l'escalade. */
async function usages(sql: Sql | Tx, code?: string): Promise<(UsageRole & { role: string })[]> {
  return sql<(UsageRole & { role: string })[]>`
    select x.role, c.code as circuit, c.libelle as circuit_libelle, cv.statut, x.etape, x.nature
    from circuit_version cv
    join circuit c on c.id = cv.circuit_id
    cross join lateral (
      select e->>'role' as role, e->>'libelle' as etape, 'agit' as nature from jsonb_array_elements(cv.definition->'etapes') e where e ? 'role'
      union all
      select e->'escalade'->>'role', e->>'libelle', 'escalade' from jsonb_array_elements(cv.definition->'etapes') e where e ? 'escalade'
    ) x
    where cv.statut in ('publiee', 'brouillon') and x.role is not null ${code ? sql`and x.role = ${code}` : sql``}
    order by c.libelle, cv.statut desc, x.etape`;
}

/** Tous les rôles, retirés compris, avec leurs droits, leurs titulaires du jour et leurs étapes en vigueur. */
export async function listeRoles(sql: Sql, jour: string): Promise<LigneRole[]> {
  const [lignes, u] = await Promise.all([
    sql<Omit<LigneRole, "etapes">[]>`
      select r.id, r.code, r.libelle, r.profil, r.espace, r.description, r.actif,
        coalesce((select array_agg(d.droit order by d.droit) from role_droit d where d.role_id = r.id), '{}') as droits,
        (select count(distinct a.compte_id) from affectation a join compte c on c.id = a.compte_id
          where a.role_id = r.id and c.actif and a.debut <= ${jour} and (a.fin is null or a.fin >= ${jour}))::int as titulaires
      from role r
      order by r.espace, r.libelle`,
    usages(sql),
  ]);
  return lignes.map((l) => ({
    ...l,
    droits: l.droits.filter(estDroit),
    etapes: u.filter((x) => x.role === l.code && x.statut === "publiee").length,
  }));
}

export type Titulaire = { compte_id: string; nom: string; courriel: string; direction: string | null; debut: string; fin: string | null };

export type FicheRole = { role: Omit<LigneRole, "titulaires" | "etapes">; titulaires: Titulaire[]; usages: UsageRole[] };

/** Un rôle, ses titulaires du jour (comptes actifs) et les étapes où il agit. */
export async function ficheRole(sql: Sql, code: string, jour: string): Promise<FicheRole | null> {
  const [role] = await sql<FicheRole["role"][]>`
    select r.id, r.code, r.libelle, r.profil, r.espace, r.description, r.actif,
      coalesce((select array_agg(d.droit order by d.droit) from role_droit d where d.role_id = r.id), '{}') as droits
    from role r where r.code = ${code}`;
  if (!role) return null;
  const [titulaires, u] = await Promise.all([
    sql<Titulaire[]>`
      select c.id as compte_id, trim(concat_ws(' ', c.prenom, c.nom)) as nom, c.courriel, d.libelle as direction, a.debut, a.fin
      from affectation a join compte c on c.id = a.compte_id left join direction d on d.id = a.direction_id
      where a.role_id = ${role.id} and c.actif and a.debut <= ${jour} and (a.fin is null or a.fin >= ${jour})
      order by c.nom, c.prenom`,
    usages(sql, code),
  ]);
  return { role: { ...role, droits: role.droits.filter(estDroit) }, titulaires, usages: u };
}

// ── Saisie ──────────────────────────────────────────────────────────────

const libelle = z.string().trim().min(2, "Nom du rôle : 2 caractères au moins.").max(200, "Nom du rôle : 200 caractères au plus.");
const profil = z.enum(Object.keys(PROFILS) as [Profil, ...Profil[]], "Choisir le profil.");
const description = z.string().trim().max(1000, "Description : 1 000 caractères au plus.").transform((x) => x || null);

/** Code tiré d'un nom : « Chef de service » → chef_de_service. */
export function codeRoleDe(nom: string): string {
  return nom
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 41)
    .replace(/_+$/, "");
}

/** Profils des usagers du portail ; les autres sont ceux des agents. */
export const PROFILS_USAGERS: Profil[] = ["usager_pro", "declarant", "public"];

export type NouveauRole = { libelle: string; code: string; profil: string; description: string };

/** Crée un rôle, sans droit ; son espace suit le profil (portail pour les usagers). */
export async function creerRole(sql: Sql, qui: Auteur, brut: NouveauRole): Promise<string> {
  const r = valider(z.object({ libelle, profil, description }), brut);
  const code = brut.code.trim() ? brut.code.trim().toLowerCase() : codeRoleDe(r.libelle);
  if (!/^[a-z0-9][a-z0-9_-]{1,40}$/.test(code)) {
    throw new ErreurMetier("Code : minuscules, chiffres, - et _ (2 à 41 caractères), par exemple chef_service.");
  }
  const espace = PROFILS_USAGERS.includes(r.profil) ? "usagers" : "agents";
  return sql.begin(async (tx) => {
    const [homonyme] = await tx<{ code: string }[]>`select code from role where lower(libelle) = lower(${r.libelle})`;
    if (homonyme) throw new ErreurMetier(`Un rôle porte déjà ce nom (code ${homonyme.code}) : choisissez un autre nom.`);
    const [existe] = await tx<{ libelle: string }[]>`select libelle from role where code = ${code}`;
    if (existe) throw new ErreurMetier(`Le code « ${code} » est déjà pris par « ${existe.libelle} » : choisissez-en un autre.`);
    const [cree] = await tx<{ id: string }[]>`
      insert into role (code, libelle, profil, espace, description) values (${code}, ${r.libelle}, ${r.profil}, ${espace}, ${r.description})
      returning id`;
    await journaliser(tx, {
      action: "parametrage",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "role",
      entiteId: cree!.id,
      details: { operation: "creation", code, libelle: r.libelle, profil: r.profil, espace },
    });
    return code;
  });
}

async function verrouiller(tx: Tx, code: string) {
  const [r] = await tx<{ id: string; code: string; libelle: string; profil: Profil; espace: string; description: string | null; actif: boolean }[]>`
    select id, code, libelle, profil, espace, description, actif from role where code = ${code} for update`;
  if (!r) throw new Introuvable();
  return r;
}

/**
 * Vrai s'il reste, sans le rôle `sauf`, au moins un compte actif qui tient
 * aujourd'hui le droit administration.roles par sa propre affectation (une
 * suppléance ne compte pas : elle finit).
 */
async function resteUnAdministrateur(tx: Tx, sauf: string, jour: string): Promise<boolean> {
  const [x] = await tx`
    select 1 from affectation a
    join compte c on c.id = a.compte_id and c.actif and c.espace = 'agents'
    join role r on r.id = a.role_id and r.actif and r.id <> ${sauf}
    join role_droit d on d.role_id = r.id and d.droit = 'administration.roles'
    where a.debut <= ${jour} and (a.fin is null or a.fin >= ${jour})
    limit 1`;
  return !!x;
}

const DERNIER =
  "Ce serait retirer à SIRI son dernier administrateur des rôles : donnez d'abord le droit « Rôles, directions et droits » à un autre rôle tenu par un compte actif.";

/** Nom, profil et description. Le code et l'espace ne changent plus (affectations, circuits). */
export async function reglerRole(sql: Sql, qui: Auteur, code: string, brut: { libelle: string; profil: string; description: string }) {
  const n = valider(z.object({ libelle, profil, description }), brut);
  await sql.begin(async (tx) => {
    const r = await verrouiller(tx, code);
    const espace = PROFILS_USAGERS.includes(n.profil) ? "usagers" : "agents";
    if (espace !== r.espace) {
      throw new ErreurMetier(
        `Le profil « ${PROFILS[n.profil]} » est celui ${espace === "usagers" ? "d'un usager du portail" : "d'un agent"} : créez plutôt un autre rôle.`,
      );
    }
    const [homonyme] = await tx<{ code: string }[]>`select code from role where lower(libelle) = lower(${n.libelle}) and id <> ${r.id}`;
    if (homonyme) throw new ErreurMetier(`Un rôle porte déjà ce nom (code ${homonyme.code}) : choisissez un autre nom.`);
    const changements: Record<string, { avant: string | null; apres: string | null }> = {};
    for (const k of ["libelle", "profil", "description"] as const) if (r[k] !== n[k]) changements[k] = { avant: r[k], apres: n[k] };
    if (!Object.keys(changements).length) throw new ErreurMetier("Rien n'a changé.");
    await tx`update role set libelle = ${n.libelle}, profil = ${n.profil}, description = ${n.description} where id = ${r.id}`;
    await journaliser(tx, {
      action: "parametrage",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "role",
      entiteId: r.id,
      details: { operation: "reglages", code, changements },
    });
  });
}

/** Remplace les droits d'un rôle ; journalise ceux ajoutés et retirés. */
export async function definirDroits(sql: Sql, qui: Auteur, code: string, droits: string[], jour: string): Promise<void> {
  const inconnus = droits.filter((d) => !estDroit(d));
  if (inconnus.length) throw new ErreurMetier(`Droit inconnu : ${inconnus.join(", ")}. Rechargez la page.`);
  const voulus = new Set(droits as Droit[]);
  await sql.begin(async (tx) => {
    const r = await verrouiller(tx, code);
    if (r.espace !== "agents" && voulus.size) {
      throw new ErreurMetier("Un rôle d'usager ne reçoit pas de droits d'agent : il n'a accès qu'à ses propres dossiers.");
    }
    const avant = new Set(
      (await tx<{ droit: string }[]>`select droit from role_droit where role_id = ${r.id}`).map((x) => x.droit).filter(estDroit),
    );
    const ajoutes = [...voulus].filter((d) => !avant.has(d)).sort();
    const retires = [...avant].filter((d) => !voulus.has(d)).sort();
    if (!ajoutes.length && !retires.length) throw new ErreurMetier("Rien n'a changé.");
    if (retires.includes("administration.roles") && !(await resteUnAdministrateur(tx, r.id, jour))) throw new ErreurMetier(DERNIER);
    if (retires.length) await tx`delete from role_droit where role_id = ${r.id} and droit in ${tx(retires)}`;
    for (const d of ajoutes) await tx`insert into role_droit (role_id, droit) values (${r.id}, ${d})`;
    await journaliser(tx, {
      action: "parametrage",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "role",
      entiteId: r.id,
      details: { operation: "droits", code, ajoutes, retires },
    });
  });
}

/**
 * Retire un rôle (ses titulaires perdent ses droits et ses tâches d'étape) ou
 * le remet en service. Refusé tant qu'il agit dans un circuit en vigueur, ou
 * s'il est le dernier à porter l'administration des rôles.
 */
export async function basculerRole(sql: Sql, qui: Auteur, code: string, actif: boolean, jour: string): Promise<void> {
  await sql.begin(async (tx) => {
    const r = await verrouiller(tx, code);
    if (r.actif === actif) throw new ErreurMetier(actif ? "Ce rôle est déjà en service." : "Ce rôle est déjà retiré.");
    if (!actif) {
      const u = (await usages(tx, code)).filter((x) => x.statut === "publiee");
      if (u.length) {
        const ou = [...new Set(u.map((x) => `« ${x.circuit_libelle} » (étape « ${x.etape} »)`))].join(", ");
        throw new ErreurMetier(`Ce rôle intervient dans le circuit ${ou} : changez d'abord le rôle de ces étapes, puis publiez le circuit.`);
      }
      const [porte] = await tx`select 1 from role_droit where role_id = ${r.id} and droit = 'administration.roles'`;
      if (porte && !(await resteUnAdministrateur(tx, r.id, jour))) throw new ErreurMetier(DERNIER);
    }
    await tx`update role set actif = ${actif} where id = ${r.id}`;
    await journaliser(tx, {
      action: "parametrage",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "role",
      entiteId: r.id,
      details: { operation: actif ? "reprise" : "retrait", code },
    });
  });
}

/** Les droits, rangés par famille, pour l'écran. */
export function droitsParFamille(): { prefixe: string; libelle: string; droits: { code: Droit; libelle: string }[] }[] {
  return FAMILLES_DROITS.map(([prefixe, l]) => ({
    prefixe,
    libelle: l,
    droits: (Object.entries(DROITS) as [Droit, string][])
      .filter(([c]) => c.startsWith(`${prefixe}.`))
      .map(([c, x]) => ({ code: c, libelle: x })),
  })).filter((f) => f.droits.length);
}
