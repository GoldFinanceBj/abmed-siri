import "server-only";
import type postgres from "postgres";
import { z } from "zod";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import { valider, type Auteur } from "@/modules/referentiels/saisie";

// Organigramme de l'agence (droit administration.roles, vérifié par
// l'appelant) : directions et services, rattachés les uns aux autres. Une
// affectation place un agent dans une direction. Une direction ne s'efface
// pas : elle se retire, une fois vide (ni service en activité, ni agent
// affecté). Chaque geste est journalisé (« parametrage », entité « direction »).

type Tx = postgres.TransactionSql<{ dateSeule: string }>;

export type Direction = {
  id: string;
  code: string;
  libelle: string;
  parent_id: string | null;
  actif: boolean;
  /** Agents affectés aujourd'hui (comptes actifs). */
  agents: number;
};

export type Noeud = Direction & { niveau: number; enfants: Noeud[]; /** Ordre de lecture (animation d'entrée). */ rang: number };

/** Toutes les directions, retirées comprises, avec leurs agents du jour. */
export async function listeDirections(sql: Sql, jour: string): Promise<Direction[]> {
  return sql<Direction[]>`
    select d.id, d.code, d.libelle, d.parent_id, d.actif,
      (select count(distinct a.compte_id) from affectation a join compte c on c.id = a.compte_id
        where a.direction_id = d.id and c.actif and a.debut <= ${jour} and (a.fin is null or a.fin >= ${jour}))::int as agents
    from direction d
    order by d.libelle`;
}

/** L'arbre, racines d'abord, chaque niveau par ordre alphabétique. */
export function arbre(liste: Direction[]): Noeud[] {
  const ids = new Set(liste.map((d) => d.id));
  let rang = 0;
  const construire = (parent: string | null, niveau: number, vus: Set<string>): Noeud[] =>
    liste
      .filter((d) => (parent === null ? d.parent_id === null || !ids.has(d.parent_id) : d.parent_id === parent) && !vus.has(d.id))
      .map((d) => {
        const n: Noeud = { ...d, niveau, rang: rang++, enfants: [] };
        n.enfants = construire(d.id, niveau + 1, new Set([...vus, d.id]));
        return n;
      });
  return construire(null, 0, new Set());
}

/** Les descendants d'une direction (pour ne pas la rattacher à l'un d'eux). */
export function descendants(liste: Direction[], id: string): Set<string> {
  const r = new Set<string>();
  const pile = [id];
  while (pile.length) {
    const x = pile.pop()!;
    for (const d of liste) if (d.parent_id === x && !r.has(d.id)) (r.add(d.id), pile.push(d.id));
  }
  return r;
}

/** Sigle affiché dans l'organigramme : le code s'il est court, sinon les initiales. */
export function sigle(d: { code: string; libelle: string }): string {
  return d.code.length <= 6 ? d.code.toUpperCase() : initiales(d.libelle).toUpperCase() || d.code.slice(0, 4).toUpperCase();
}

const VIDES = new Set(["de", "du", "des", "la", "le", "les", "l", "d", "et", "en", "a", "au", "aux", "pour", "sur"]);

function initiales(nom: string): string {
  const mots = nom
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((m) => m && !VIDES.has(m));
  if (mots.length === 1) return mots[0]!.slice(0, 4);
  return mots.map((m) => m[0]).join("").slice(0, 8);
}

/** Code tiré d'un nom : « Direction de la pharmacie et du médicament » → dpm. */
export function codeDirectionDe(nom: string): string {
  return initiales(nom);
}

// ── Saisie ──────────────────────────────────────────────────────────────

const libelle = z.string().trim().min(2, "Nom : 2 caractères au moins.").max(200, "Nom : 200 caractères au plus.");
const parent = z.string().trim().transform((x) => x || null);

async function verrouiller(tx: Tx, code: string) {
  // Tout l'organigramme : un déplacement ne doit pas croiser un autre (boucle).
  await tx`lock table direction in share row exclusive mode`;
  const [d] = await tx<{ id: string; code: string; libelle: string; parent_id: string | null; actif: boolean }[]>`
    select id, code, libelle, parent_id, actif from direction where code = ${code}`;
  if (!d) throw new Introuvable();
  return d;
}

/** Le parent choisi (par son code), en activité ; null pour une direction de tête. */
async function parentActif(tx: Tx, code: string | null): Promise<{ id: string; libelle: string } | null> {
  if (!code) return null;
  const [p] = await tx<{ id: string; libelle: string; actif: boolean }[]>`select id, libelle, actif from direction where code = ${code}`;
  if (!p) throw new ErreurMetier("La direction de rattachement n'existe plus : rechargez la page.");
  if (!p.actif) throw new ErreurMetier(`« ${p.libelle} » est retirée : rattachez à une direction en activité.`);
  return p;
}

async function homonyme(tx: Tx, nom: string, parentId: string | null, sauf: string | null) {
  const [h] = await tx<{ code: string }[]>`
    select code from direction
    where lower(libelle) = lower(${nom}) and parent_id is not distinct from ${parentId} ${sauf ? tx`and id <> ${sauf}` : tx``}`;
  if (h) throw new ErreurMetier(`Ce nom existe déjà à cet endroit de l'organigramme (code ${h.code}) : choisissez-en un autre.`);
}

export async function creerDirection(sql: Sql, qui: Auteur, brut: { libelle: string; code: string; parent: string }): Promise<string> {
  const n = valider(z.object({ libelle, parent }), brut);
  const code = brut.code.trim() ? brut.code.trim().toLowerCase() : codeDirectionDe(n.libelle);
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(code)) {
    throw new ErreurMetier("Code : minuscules, chiffres et tirets (2 à 41 caractères), par exemple dpm ou service-amm.");
  }
  return sql.begin(async (tx) => {
    await tx`lock table direction in share row exclusive mode`;
    const p = await parentActif(tx, n.parent);
    await homonyme(tx, n.libelle, p?.id ?? null, null);
    const [pris] = await tx<{ libelle: string }[]>`select libelle from direction where code = ${code}`;
    if (pris) throw new ErreurMetier(`Le code « ${code} » est déjà pris par « ${pris.libelle} » : indiquez-en un autre.`);
    const [d] = await tx<{ id: string }[]>`
      insert into direction (code, libelle, parent_id) values (${code}, ${n.libelle}, ${p?.id ?? null}) returning id`;
    await journaliser(tx, {
      action: "parametrage",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "direction",
      entiteId: d!.id,
      details: { operation: "creation", code, libelle: n.libelle, parent: n.parent },
    });
    return code;
  });
}

/** Nom et rattachement. Le code ne change plus (il nomme la direction dans le journal). */
export async function reglerDirection(sql: Sql, qui: Auteur, code: string, brut: { libelle: string; parent: string }): Promise<void> {
  const n = valider(z.object({ libelle, parent }), brut);
  await sql.begin(async (tx) => {
    const d = await verrouiller(tx, code);
    const [avantParent] = d.parent_id ? await tx<{ code: string }[]>`select code from direction where id = ${d.parent_id}` : [];
    const ancien = avantParent?.code ?? null;
    let parentId = d.parent_id;
    if (n.parent !== ancien) {
      if (n.parent === code) throw new ErreurMetier("Une direction ne se rattache pas à elle-même.");
      const p = await parentActif(tx, n.parent);
      if (p) {
        const [boucle] = await tx`
          with recursive sous(id) as (
            select id from direction where parent_id = ${d.id}
            union select x.id from direction x join sous on x.parent_id = sous.id
          ) select 1 from sous where id = ${p.id}`;
        if (boucle) throw new ErreurMetier(`« ${p.libelle} » dépend de « ${d.libelle} » : choisissez un rattachement au-dessus d'elle.`);
      }
      parentId = p?.id ?? null;
    }
    await homonyme(tx, n.libelle, parentId, d.id);
    const changements: Record<string, { avant: string | null; apres: string | null }> = {};
    if (d.libelle !== n.libelle) changements.libelle = { avant: d.libelle, apres: n.libelle };
    if (ancien !== n.parent) changements.parent = { avant: ancien, apres: n.parent };
    if (!Object.keys(changements).length) throw new ErreurMetier("Rien n'a changé.");
    await tx`update direction set libelle = ${n.libelle}, parent_id = ${parentId} where id = ${d.id}`;
    await journaliser(tx, {
      action: "parametrage",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "direction",
      entiteId: d.id,
      details: { operation: "reglages", code, changements },
    });
  });
}

/**
 * Retire une direction vide, ou la remet en service. Refusé tant qu'elle a un
 * service en activité ou un agent affecté (aujourd'hui ou à venir) ; une
 * reprise suppose que sa direction de rattachement soit en activité.
 */
export async function basculerDirection(sql: Sql, qui: Auteur, code: string, actif: boolean, jour: string): Promise<void> {
  await sql.begin(async (tx) => {
    const d = await verrouiller(tx, code);
    if (d.actif === actif) throw new ErreurMetier(actif ? "Cette direction est déjà en activité." : "Cette direction est déjà retirée.");
    if (actif) {
      if (d.parent_id) {
        const [p] = await tx<{ libelle: string; actif: boolean }[]>`select libelle, actif from direction where id = ${d.parent_id}`;
        if (p && !p.actif) {
          throw new ErreurMetier(`Elle dépend de « ${p.libelle} », retirée : remettez d'abord celle-ci en service, ou changez le rattachement.`);
        }
      }
    } else {
      const enfants = await tx<{ libelle: string }[]>`select libelle from direction where parent_id = ${d.id} and actif order by libelle`;
      if (enfants.length) {
        throw new ErreurMetier(
          `Elle a encore ${enfants.length > 1 ? "des services" : "un service"} en activité (${enfants.map((e) => `« ${e.libelle} »`).join(", ")}) : ${enfants.length > 1 ? "retirez-les ou rattachez-les" : "retirez-le ou rattachez-le"} ailleurs d'abord.`,
        );
      }
      const [{ n } = { n: 0 }] = await tx<{ n: number }[]>`
        select count(distinct a.compte_id)::int as n from affectation a join compte c on c.id = a.compte_id
        where a.direction_id = ${d.id} and c.actif and (a.fin is null or a.fin >= ${jour})`;
      if (n) {
        throw new ErreurMetier(
          `${n > 1 ? `${n} agents y sont affectés` : "Un agent y est affecté"} : changez d'abord ${n > 1 ? "leur" : "son"} affectation (Administration → Comptes).`,
        );
      }
    }
    await tx`update direction set actif = ${actif} where id = ${d.id}`;
    await journaliser(tx, {
      action: "parametrage",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "direction",
      entiteId: d.id,
      details: { operation: actif ? "reprise" : "retrait", code },
    });
  });
}

export type AgentDirection = { compte_id: string; nom: string; courriel: string; role: string; debut: string; fin: string | null };

/** Les agents affectés aujourd'hui à une direction, avec leur rôle. */
export async function agentsDeDirection(sql: Sql, id: string, jour: string): Promise<AgentDirection[]> {
  return sql<AgentDirection[]>`
    select c.id as compte_id, trim(concat_ws(' ', c.prenom, c.nom)) as nom, c.courriel, r.libelle as role, a.debut, a.fin
    from affectation a join compte c on c.id = a.compte_id join role r on r.id = a.role_id
    where a.direction_id = ${id} and c.actif and a.debut <= ${jour} and (a.fin is null or a.fin >= ${jour})
    order by c.nom, c.prenom, r.libelle`;
}
