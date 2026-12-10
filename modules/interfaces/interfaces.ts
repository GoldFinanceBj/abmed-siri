import "server-only";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type postgres from "postgres";
import { peutGererInterfaces, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { formatHorodatage } from "@/lib/format";
import { journaliser } from "@/lib/journal";
import { PAYS } from "@/lib/pays";
import {
  adresseValable,
  etatJeton,
  GRACE_RENOUVELLEMENT_MS,
  nouveauJeton,
  PORTEES,
  schemaJeton,
  schemaReglage,
  UUID,
  type EtatConnecteur,
  type Environnement,
  type Mode,
  type MotifRefus,
} from "@/modules/interfaces/regles";

// Console des interfaces (0036 ; PAR-06, TEC-06) : connecteurs (réglages,
// ouverture, coupure), jetons des partenaires (création, renouvellement,
// révocation), suivi des appels. Chaque geste relit le droit
// administration.interfaces et le connecteur sous verrou, et s'inscrit au
// journal (« interface ») ; un jeton n'y figure jamais, son préfixe seulement.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;

export type ContexteInterfaces = { sql: Sql; compte: Compte; adresseIp?: string | null };

export type Connecteur = {
  code: string;
  libelle: string;
  objet: string;
  sens: string;
  mode: Mode;
  etat: EtatConnecteur;
  environnement: Environnement;
  adresse: string | null;
  authentification: "jeton" | "certificat" | "oauth2";
  frequence: "temps_reel" | "horaire" | "nuit";
  portees: string[];
  limite_minute: number;
  coupe_le: Date | null;
  motif_coupure: string | null;
  coupe_par: string | null;
  modifie_le: Date;
  modifie_par: string | null;
};

export type Activite = {
  /** Appels (ou messages, pour un échange par fichiers) des sept derniers jours. */
  recents: number;
  /** Appels refusés des sept derniers jours. */
  refus: number;
  /** Dernier échange abouti. */
  dernier: Date | null;
  jetonsValables: number;
};

export type Jeton = {
  id: string;
  libelle: string;
  prefixe: string;
  portees: string[];
  cree_le: Date;
  cree_par: string;
  expire_le: Date;
  revoque_le: Date | null;
  revoque_par: string | null;
  motif_revocation: string | null;
  remplace: string | null;
  dernier_appel_le: Date | null;
  etat: "valable" | "expire" | "revoque";
};

export type Appel = {
  id: string;
  le: Date;
  connecteur: string | null;
  jeton: string | null;
  methode: string;
  chemin: string;
  statut: number;
  duree_ms: number;
  elements: number | null;
  motif: MotifRefus | null;
};

const ORDRE = ["pnsp", "vigiflow", "ancq", "douanes", "tracabilite", "ama"];
const nomDe = (prenom: string | null, nom: string | null) => (nom ? [prenom, nom].filter(Boolean).join(" ") : null);

function exigerDroit(compte: Compte) {
  if (!peutGererInterfaces(compte)) throw new Introuvable();
}

type LigneConnecteur = Omit<Connecteur, "coupe_par" | "modifie_par"> & {
  cp_prenom: string | null;
  cp_nom: string | null;
  mp_prenom: string | null;
  mp_nom: string | null;
};

const versConnecteur = ({ cp_prenom, cp_nom, mp_prenom, mp_nom, ...c }: LigneConnecteur): Connecteur => ({
  ...c,
  coupe_par: nomDe(cp_prenom, cp_nom),
  modifie_par: nomDe(mp_prenom, mp_nom),
});

async function lireConnecteurs(sql: Sql | Tx, code?: string): Promise<Connecteur[]> {
  const l = await sql<LigneConnecteur[]>`
    select c.code, c.libelle, c.objet, c.sens, c.mode, c.etat, c.environnement, c.adresse, c.authentification, c.frequence,
           c.portees, c.limite_minute, c.coupe_le, c.motif_coupure, c.modifie_le,
           cp.prenom as cp_prenom, cp.nom as cp_nom, mp.prenom as mp_prenom, mp.nom as mp_nom
    from connecteur c
    left join compte cp on cp.id = c.coupe_par
    left join compte mp on mp.id = c.modifie_par
    ${code === undefined ? sql`` : sql`where c.code = ${code}`}
    order by array_position(${ORDRE}::text[], c.code) nulls last, c.libelle`;
  return l.map(versConnecteur);
}

/** Les connecteurs et leur activité des sept derniers jours. */
export async function listeConnecteurs(sql: Sql, compte: Compte): Promise<(Connecteur & { activite: Activite })[]> {
  exigerDroit(compte);
  const [connecteurs, appels, e2b] = await Promise.all([
    lireConnecteurs(sql),
    sql<{ code: string; recents: number; refus: number; dernier: Date | null; jetons: number }[]>`
      select c.code,
        (select count(*) from appel_api a where a.connecteur = c.code and a.le > now() - interval '7 days')::int as recents,
        (select count(*) from appel_api a where a.connecteur = c.code and a.le > now() - interval '7 days' and a.statut >= 400)::int as refus,
        (select max(a.le) from appel_api a where a.connecteur = c.code and a.statut < 400) as dernier,
        (select count(*) from jeton_api j where j.connecteur = c.code and j.revoque_le is null and j.expire_le > now())::int as jetons
      from connecteur c`,
    // VigiFlow échange par fichiers : son activité, ce sont les messages E2B.
    sql<{ recents: number; dernier: Date | null }[]>`
      select (count(*) filter (where cree_le > now() - interval '7 days'))::int as recents, max(cree_le) as dernier from message_e2b`,
  ]);
  const parCode = new Map(appels.map((a) => [a.code, a]));
  return connecteurs.map((c) => {
    const a = parCode.get(c.code);
    const fichiers = c.code === "vigiflow" && c.mode === "fichiers";
    return {
      ...c,
      activite: {
        recents: fichiers ? (e2b[0]?.recents ?? 0) : (a?.recents ?? 0),
        refus: fichiers ? 0 : (a?.refus ?? 0),
        dernier: fichiers ? (e2b[0]?.dernier ?? null) : (a?.dernier ?? null),
        jetonsValables: a?.jetons ?? 0,
      },
    };
  });
}

/** Les jetons d'un connecteur, les plus récents d'abord. */
export async function jetonsDuConnecteur(sql: Sql, compte: Compte, code: string, maintenant = new Date()): Promise<Jeton[]> {
  exigerDroit(compte);
  const l = await sql<(Omit<Jeton, "cree_par" | "revoque_par" | "etat"> & Record<"c_prenom" | "c_nom" | "r_prenom" | "r_nom", string | null>)[]>`
    select j.id, j.libelle, j.prefixe, j.portees, j.cree_le, j.expire_le, j.revoque_le, j.motif_revocation, j.dernier_appel_le,
           p.prefixe as remplace, c.prenom as c_prenom, c.nom as c_nom, r.prenom as r_prenom, r.nom as r_nom
    from jeton_api j
    join compte c on c.id = j.cree_par
    left join compte r on r.id = j.revoque_par
    left join jeton_api p on p.id = j.remplace_id
    where j.connecteur = ${code}
    order by j.cree_le desc`;
  return l.map(({ c_prenom, c_nom, r_prenom, r_nom, ...j }) => ({
    ...j,
    cree_par: nomDe(c_prenom, c_nom) ?? "—",
    revoque_par: nomDe(r_prenom, r_nom),
    etat: etatJeton(j, maintenant),
  }));
}

/** Les derniers appels reçus (tous connecteurs, ou un seul). */
export async function appelsRecents(sql: Sql, compte: Compte, filtre: { connecteur?: string; refus?: boolean; limite?: number } = {}): Promise<Appel[]> {
  exigerDroit(compte);
  const limite = Math.min(Math.max(filtre.limite ?? 50, 1), 500);
  return sql<Appel[]>`
    select a.id::text, a.le, a.connecteur, j.prefixe as jeton, a.methode, a.chemin, a.statut, a.duree_ms, a.elements, a.motif
    from appel_api a left join jeton_api j on j.id = a.jeton_id
    where true
      ${filtre.connecteur ? sql`and a.connecteur = ${filtre.connecteur}` : sql``}
      ${filtre.refus ? sql`and a.statut >= 400` : sql``}
    order by a.le desc, a.id desc
    limit ${limite}`;
}

async function verrouiller(tx: Tx, code: string): Promise<Connecteur> {
  const [c] = await tx<{ code: string }[]>`select code from connecteur where code = ${code} for update`;
  if (!c) throw new Introuvable();
  return (await lireConnecteurs(tx, code))[0]!;
}

const LIBELLES_REGLAGE: Record<string, string> = {
  adresse: "adresse du service",
  authentification: "authentification",
  frequence: "fréquence",
  environnement: "environnement",
  limite_minute: "appels par minute",
  portees: "portées",
};

/** Enregistre les réglages d'un connecteur ; rend le nombre de réglages changés. */
export async function reglerConnecteur(ctx: ContexteInterfaces, code: string, brut: unknown): Promise<number> {
  exigerDroit(ctx.compte);
  const r = schemaReglage.safeParse(brut);
  if (!r.success) throw new ErreurMetier(r.error.issues[0]!.message);
  return ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, code);
    const portees = c.mode === "api" ? [...new Set(r.data.portees)].sort() : [];
    if (c.mode === "service" && c.etat === "ouvert" && !r.data.adresse) {
      throw new ErreurMetier("Un service ouvert garde son adresse : coupez le connecteur avant de l'effacer.");
    }
    if (c.mode === "api" && c.etat === "ouvert" && !portees.length) {
      throw new ErreurMetier("Un connecteur ouvert garde au moins une portée : coupez-le avant de les retirer toutes.");
    }
    const apres = { ...r.data, portees };
    const avant = { adresse: c.adresse, authentification: c.authentification, frequence: c.frequence, environnement: c.environnement, limite_minute: c.limite_minute, portees: [...c.portees].sort() };
    const changes = (Object.keys(avant) as (keyof typeof avant)[]).filter((k) => JSON.stringify(avant[k]) !== JSON.stringify(apres[k]));
    if (!changes.length) return 0;
    await tx`
      update connecteur set adresse = ${apres.adresse}, authentification = ${apres.authentification}, frequence = ${apres.frequence},
        environnement = ${apres.environnement}, limite_minute = ${apres.limite_minute}, portees = ${apres.portees}::text[],
        modifie_le = now(), modifie_par = ${ctx.compte.id}
      where code = ${code}`;
    await journaliser(tx, {
      action: "interface",
      compteId: ctx.compte.id,
      entite: "connecteur",
      entiteId: code,
      adresseIp: ctx.adresseIp,
      details: { geste: "reglage", changes: Object.fromEntries(changes.map((k) => [LIBELLES_REGLAGE[k] ?? k, { avant: avant[k], apres: apres[k] }])) },
    });
    return changes.length;
  });
}

/** Ouvre un connecteur (prévu ou coupé), ou le coupe, motif à l'appui : effet immédiat sur tous ses jetons. */
export async function basculerConnecteur(ctx: ContexteInterfaces, code: string, ouvrir: boolean, motif?: string | null): Promise<void> {
  exigerDroit(ctx.compte);
  const m = (motif ?? "").trim();
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, code);
    if (ouvrir) {
      if (c.etat === "ouvert") throw new ErreurMetier("Ce connecteur est déjà ouvert.");
      if (c.mode === "api" && !c.portees.length) throw new ErreurMetier("Choisissez d'abord, dans ses réglages, les portées que ses jetons pourront porter.");
      if (c.mode === "service" && !c.adresse) throw new ErreurMetier("Renseignez d'abord, dans ses réglages, l'adresse du service.");
      await tx`
        update connecteur set etat = 'ouvert', coupe_le = null, coupe_par = null, motif_coupure = null, modifie_le = now(), modifie_par = ${ctx.compte.id}
        where code = ${code}`;
    } else {
      if (c.etat !== "ouvert") throw new ErreurMetier("Ce connecteur n'est pas ouvert : il n'y a rien à couper.");
      if (m.length < 3 || m.length > 500) throw new ErreurMetier("Dites en quelques mots pourquoi vous coupez ce connecteur.");
      await tx`
        update connecteur set etat = 'coupe', coupe_le = now(), coupe_par = ${ctx.compte.id}, motif_coupure = ${m}, modifie_le = now(), modifie_par = ${ctx.compte.id}
        where code = ${code}`;
    }
    await journaliser(tx, {
      action: "interface",
      compteId: ctx.compte.id,
      entite: "connecteur",
      entiteId: code,
      adresseIp: ctx.adresseIp,
      details: { geste: ouvrir ? "ouverture" : "coupure", etat: { avant: c.etat, apres: ouvrir ? "ouvert" : "coupe" }, ...(ouvrir ? {} : { motif: m }) },
    });
  });
}

/** Crée un jeton pour le partenaire d'un connecteur « api ». Le jeton n'est rendu qu'ici, une fois. */
export async function creerJeton(
  ctx: ContexteInterfaces,
  code: string,
  brut: unknown,
): Promise<{ jeton: string; prefixe: string; expireLe: Date }> {
  exigerDroit(ctx.compte);
  const r = schemaJeton.safeParse(brut);
  if (!r.success) throw new ErreurMetier(r.error.issues[0]!.message);
  return ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, code);
    if (c.mode !== "api") throw new ErreurMetier("Ce connecteur n'est pas appelé par le partenaire : il n'a pas de jeton.");
    const portees = [...new Set(r.data.portees)].sort();
    const hors = portees.find((p) => !c.portees.includes(p));
    if (hors) {
      throw new ErreurMetier(`La portée « ${PORTEES[hors as keyof typeof PORTEES] ?? hors} » n'est pas ouverte à ce connecteur : ajoutez-la d'abord dans ses réglages.`);
    }
    const n = nouveauJeton(ctx.compte.pays);
    const [j] = await tx<{ id: string; expire_le: Date }[]>`
      insert into jeton_api (connecteur, libelle, prefixe, empreinte, portees, cree_par, expire_le)
      values (${code}, ${r.data.libelle}, ${n.prefixe}, ${n.empreinte}, ${portees}::text[], ${ctx.compte.id}, now() + ${`${r.data.duree} days`}::interval)
      returning id, expire_le`;
    await journaliser(tx, {
      action: "interface",
      compteId: ctx.compte.id,
      entite: "jeton_api",
      entiteId: j!.id,
      adresseIp: ctx.adresseIp,
      details: { geste: "jeton_cree", connecteur: code, prefixe: n.prefixe, libelle: r.data.libelle, portees, expire_le: j!.expire_le.toISOString() },
    });
    return { jeton: n.jeton, prefixe: n.prefixe, expireLe: j!.expire_le };
  });
}

async function verrouillerJeton(tx: Tx, id: string) {
  if (!UUID.test(id)) throw new Introuvable();
  const [j] = await tx<{ id: string; connecteur: string; libelle: string; prefixe: string; portees: string[]; cree_le: Date; expire_le: Date; revoque_le: Date | null }[]>`
    select id, connecteur, libelle, prefixe, portees, cree_le, expire_le, revoque_le from jeton_api where id = ${id} for update`;
  if (!j) throw new Introuvable();
  return j;
}

/** Remplace un jeton valable par un nouveau, même nom, mêmes portées, même durée ; l'ancien reste valable 24 h. */
export async function renouvelerJeton(
  ctx: ContexteInterfaces,
  id: string,
  maintenant = new Date(),
): Promise<{ jeton: string; prefixe: string; expireLe: Date; ancienExpireLe: Date }> {
  exigerDroit(ctx.compte);
  return ctx.sql.begin(async (tx) => {
    const ancien = await verrouillerJeton(tx, id);
    const c = await verrouiller(tx, ancien.connecteur);
    if (etatJeton(ancien, maintenant) !== "valable") throw new ErreurMetier("Ce jeton n'est plus valable : créez-en un nouveau.");
    const [suivant] = await tx<{ id: string }[]>`select id from jeton_api where remplace_id = ${ancien.id} limit 1`;
    if (suivant) throw new ErreurMetier("Ce jeton a déjà été renouvelé : renouvelez le nouveau, ou révoquez celui-ci.");
    const portees = ancien.portees.filter((p) => c.portees.includes(p));
    if (!portees.length) throw new ErreurMetier("Aucune des portées de ce jeton n'est plus ouverte au connecteur : créez un nouveau jeton.");
    const duree = Math.min(ancien.expire_le.getTime() - ancien.cree_le.getTime(), 365 * 86400 * 1000);
    const n = nouveauJeton(ctx.compte.pays);
    const [j] = await tx<{ id: string; expire_le: Date }[]>`
      insert into jeton_api (connecteur, libelle, prefixe, empreinte, portees, cree_par, expire_le, remplace_id)
      values (${c.code}, ${ancien.libelle}, ${n.prefixe}, ${n.empreinte}, ${portees}::text[], ${ctx.compte.id},
              now() + ${`${Math.round(duree / 1000)} seconds`}::interval, ${ancien.id})
      returning id, expire_le`;
    const [a] = await tx<{ expire_le: Date }[]>`
      update jeton_api set expire_le = least(expire_le, now() + ${`${GRACE_RENOUVELLEMENT_MS / 1000} seconds`}::interval)
      where id = ${ancien.id} returning expire_le`;
    await journaliser(tx, {
      action: "interface",
      compteId: ctx.compte.id,
      entite: "jeton_api",
      entiteId: j!.id,
      adresseIp: ctx.adresseIp,
      details: { geste: "jeton_renouvele", connecteur: c.code, prefixe: n.prefixe, remplace: ancien.prefixe, ancien_expire_le: a!.expire_le.toISOString(), portees },
    });
    return { jeton: n.jeton, prefixe: n.prefixe, expireLe: j!.expire_le, ancienExpireLe: a!.expire_le };
  });
}

/** Révoque un jeton, motif à l'appui : effet immédiat. */
export async function revoquerJeton(ctx: ContexteInterfaces, id: string, motif: string, maintenant = new Date()): Promise<void> {
  exigerDroit(ctx.compte);
  const m = motif.trim();
  if (m.length < 3 || m.length > 500) throw new ErreurMetier("Dites en quelques mots pourquoi vous révoquez ce jeton.");
  await ctx.sql.begin(async (tx) => {
    const j = await verrouillerJeton(tx, id);
    const e = etatJeton(j, maintenant);
    if (e === "revoque") throw new ErreurMetier("Ce jeton est déjà révoqué.");
    if (e === "expire") throw new ErreurMetier("Ce jeton a déjà expiré : il ne sert plus.");
    await tx`update jeton_api set revoque_le = now(), revoque_par = ${ctx.compte.id}, motif_revocation = ${m} where id = ${j.id}`;
    await journaliser(tx, {
      action: "interface",
      compteId: ctx.compte.id,
      entite: "jeton_api",
      entiteId: j.id,
      adresseIp: ctx.adresseIp,
      details: { geste: "jeton_revoque", connecteur: j.connecteur, prefixe: j.prefixe, motif: m },
    });
  });
}

// ── Tester la connexion ───────────────────────────────────────────────────

/** Adresse IPv4 ou IPv6 privée, locale ou réservée : le test n'y va pas. */
export function adresseInterne(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const x = ip.toLowerCase();
  if (x.startsWith("::ffff:")) return adresseInterne(x.slice(7));
  return x === "::" || x === "::1" || x.startsWith("fc") || x.startsWith("fd") || x.startsWith("fe8") || x.startsWith("fe9") || x.startsWith("fea") || x.startsWith("feb") || x.startsWith("ff");
}

export type ResultatTest = { ok: boolean; message: string };

/**
 * Le test de la console : pour un connecteur appelé par le partenaire, l'état
 * de ses jetons et son dernier appel ; pour un échange par fichiers, le
 * dernier message ; pour un service, un appel à son adresse (https, nom
 * d'hôte public, cinq secondes au plus, sans suivre de redirection ; seuls le
 * code de réponse et la durée sont gardés).
 */
export async function testerConnecteur(ctx: ContexteInterfaces, code: string): Promise<ResultatTest> {
  exigerDroit(ctx.compte);
  const [c] = await lireConnecteurs(ctx.sql, code);
  if (!c) throw new Introuvable();
  const quand = (d: Date) => formatHorodatage(d, PAYS[ctx.compte.pays].fuseau);
  let r: ResultatTest;
  if (c.mode === "api") {
    const [x] = await ctx.sql<{ jetons: number; dernier: Date | null }[]>`
      select (select count(*) from jeton_api where connecteur = ${code} and revoque_le is null and expire_le > now())::int as jetons,
             (select max(le) from appel_api where connecteur = ${code} and statut < 400) as dernier`;
    if (c.etat !== "ouvert") r = { ok: false, message: "Le connecteur n'est pas ouvert : les appels du partenaire sont refusés." };
    else if (!x!.jetons) r = { ok: false, message: "Aucun jeton valable : créez-en un et remettez-le au partenaire." };
    else {
      r = {
        ok: true,
        message: `Prêt : ${x!.jetons} jeton${x!.jetons > 1 ? "s" : ""} valable${x!.jetons > 1 ? "s" : ""} ; ${x!.dernier ? `dernier appel abouti le ${quand(x!.dernier)}` : "aucun appel reçu pour l'instant"}.`,
      };
    }
  } else if (c.mode === "fichiers") {
    const [x] = await ctx.sql<{ dernier: Date | null }[]>`select max(cree_le) as dernier from message_e2b`;
    r =
      c.etat === "ouvert"
        ? { ok: true, message: `Échange par fichiers en service ; ${x!.dernier ? `dernier message le ${quand(x!.dernier)}` : "aucun message pour l'instant"}.` }
        : { ok: false, message: "Le connecteur n'est pas ouvert : la préparation des envois et l'import des lots sont refusés." };
  } else {
    r = await appelerService(c.adresse);
  }
  await journaliser(ctx.sql, {
    action: "interface",
    compteId: ctx.compte.id,
    entite: "connecteur",
    entiteId: code,
    adresseIp: ctx.adresseIp,
    details: { geste: "test", ok: r.ok, resultat: r.message },
  });
  return r;
}

async function appelerService(adresse: string | null): Promise<ResultatTest> {
  if (!adresse) return { ok: false, message: "Renseignez d'abord l'adresse du service." };
  if (!adresseValable(adresse)) return { ok: false, message: "Cette adresse n'est pas une adresse https publique." };
  const hote = new URL(adresse).hostname;
  try {
    const ips = await lookup(hote, { all: true });
    if (!ips.length || ips.some((i) => adresseInterne(i.address))) return { ok: false, message: "Cette adresse mène à un réseau interne : le test n'y va pas." };
  } catch {
    return { ok: false, message: `Le nom « ${hote} » ne se résout pas : vérifiez l'adresse.` };
  }
  const debut = performance.now();
  try {
    const rep = await fetch(adresse, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(5000), headers: { "user-agent": "SIRI-test-connexion" } });
    await rep.body?.cancel();
    const ms = Math.round(performance.now() - debut);
    return { ok: rep.status < 500, message: `Le service répond (HTTP ${rep.status}) en ${ms} ms.` };
  } catch (e) {
    const delai = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    return { ok: false, message: delai ? "Le service ne répond pas en cinq secondes." : "Le service est injoignable : vérifiez l'adresse et le réseau." };
  }
}

/** Un connecteur ouvert, ou le refus à afficher (échanges par fichiers : VigiFlow). */
export async function exigerConnecteurOuvert(sql: Sql | Tx, code: string): Promise<void> {
  const [c] = await sql<{ etat: EtatConnecteur; libelle: string }[]>`select etat, libelle from connecteur where code = ${code}`;
  if (c && c.etat !== "ouvert") {
    throw new ErreurMetier(`Les échanges avec ${c.libelle} sont ${c.etat === "coupe" ? "coupés" : "fermés"} : voyez Administration → Interfaces.`);
  }
}
