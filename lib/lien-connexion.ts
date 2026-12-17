import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { Sql } from "@/lib/base";
import type { Expediteur } from "@/lib/courriel";
import { suiteSure } from "@/lib/flux-connexion";
import { journaliser } from "@/lib/journal";
import type { Espace } from "@/lib/pays";

// Connexion par un lien envoyé par courriel, pour une instance sans Keycloak
// (préproduction sur Vercel et Supabase). Le lien porte un jeton aléatoire de
// 256 bits ; la base n'en garde que l'empreinte (migration 0045). Il vaut
// quinze minutes, une fois, et seul le dernier demandé pour une adresse est
// accepté. Le lien ouvre une page de confirmation : c'est le bouton, pas
// l'ouverture du lien, qui connecte (les filtres de messagerie qui ouvrent les
// liens d'un courriel ne consomment rien).
//
// Ce qui ne se révèle pas : qu'une adresse a un compte. La réponse à une
// demande est la même, que le lien parte ou non.

export const DUREE_LIEN_MIN = 15;
/** Une adresse ne reçoit pas plus d'un lien par minute. */
const INTERVALLE_ADRESSE_S = 60;
/** Une connexion ne demande pas plus de dix liens par quart d'heure. */
const LIENS_PAR_IP = 10;

export type IssueDemande = "envoye" | "adresse" | "trop" | "indisponible";

export type IssueLien =
  | { ok: true; compteId: string; espace: Espace; suite: string }
  /** Premier accès d'un usager : son compte naîtra quand il aura donné son nom. */
  | { ok: "inscription"; courriel: string; suite: string }
  | { ok: false; raison: "lien" | "inconnu" | "inactif" };

const empreinte = (jeton: string) => createHash("sha256").update(jeton).digest();

export function normaliserCourriel(brut: unknown): string | null {
  if (typeof brut !== "string") return null;
  const c = brut.trim().toLowerCase();
  return c.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c) ? c : null;
}

/** Forme d'un jeton de lien (32 octets en base64url) ; le reste n'atteint pas la base. */
export function jetonValide(j: unknown): j is string {
  return typeof j === "string" && /^[A-Za-z0-9_-]{43}$/.test(j);
}

/**
 * Envoie un lien de connexion à l'adresse, si elle peut se connecter : agent
 * au compte ouvert et actif, ou usager (actif, ou pas encore inscrit).
 */
export async function demanderLien(
  sql: Sql,
  envoyer: Expediteur | null,
  d: { espace: Espace; courriel: unknown; suite?: unknown; adresseIp: string | null; origine: string; agence: string },
): Promise<IssueDemande> {
  const courriel = normaliserCourriel(d.courriel);
  if (!courriel) return "adresse";
  if (!envoyer) return "indisponible";
  if (d.adresseIp) {
    const [n] = await sql<{ n: number }[]>`
      select count(*)::int as n from lien_connexion
      where adresse_ip = ${d.adresseIp}::inet and demande_le > now() - interval '15 minutes'`;
    if ((n?.n ?? 0) >= LIENS_PAR_IP) return "trop";
  }
  const [recent] = await sql`
    select 1 from lien_connexion
    where espace = ${d.espace} and courriel = ${courriel} and demande_le > now() - make_interval(secs => ${INTERVALLE_ADRESSE_S})`;
  if (recent) return "envoye";
  const [compte] = await sql<{ actif: boolean }[]>`select actif from compte where espace = ${d.espace} and courriel = ${courriel}`;
  if (!(compte ? compte.actif : d.espace === "usagers")) return "envoye";

  const jeton = randomBytes(32).toString("base64url");
  await sql`
    insert into lien_connexion (espace, courriel, empreinte, suite, expire_le, adresse_ip)
    values (${d.espace}, ${courriel}, ${empreinte(jeton)}, ${suiteSure(d.suite)},
            now() + make_interval(mins => ${DUREE_LIEN_MIN}), ${d.adresseIp}::inet)`;
  try {
    await envoyer({ a: courriel, ...rendreCourrielLien({ agence: d.agence, lien: `${d.origine}/connexion/lien?j=${jeton}`, nouveau: !compte }) });
  } catch (e) {
    console.error("[lien]", e instanceof Error ? e.message : e);
    return "indisponible";
  }
  return "envoye";
}

/**
 * Utilise un lien : il est marqué utilisé (une fois, dans les quinze
 * minutes, s'il est le dernier demandé pour son adresse), puis le compte est
 * relu. Chaque connexion, et chaque refus d'un compte, est journalisé.
 */
export async function utiliserLien(sql: Sql, jeton: unknown, adresseIp: string | null): Promise<IssueLien> {
  if (!jetonValide(jeton)) return { ok: false, raison: "lien" };
  return sql.begin(async (tx) => {
    const [l] = await tx<{ espace: Espace; courriel: string; suite: string }[]>`
      update lien_connexion l set utilise_le = now()
      where l.empreinte = ${empreinte(jeton)} and l.utilise_le is null and l.expire_le > now()
        and not exists (
          select 1 from lien_connexion r
          where r.espace = l.espace and r.courriel = l.courriel and r.demande_le > l.demande_le)
      returning l.espace, l.courriel, l.suite`;
    if (!l) return { ok: false as const, raison: "lien" as const };
    const [c] = await tx<{ id: string; actif: boolean }[]>`
      select id, actif from compte where espace = ${l.espace} and courriel = ${l.courriel} for update`;
    if (!c && l.espace === "usagers") return { ok: "inscription" as const, courriel: l.courriel, suite: l.suite };
    if (!c || !c.actif) {
      const raison = c ? ("inactif" as const) : ("inconnu" as const);
      await journaliser(tx, {
        action: "refus_connexion",
        compteId: c?.id ?? null,
        adresseIp,
        details: { espace: l.espace, raison, courriel: l.courriel, mode: "lien" },
      });
      return { ok: false as const, raison };
    }
    await tx`update compte set derniere_connexion_le = now() where id = ${c.id}`;
    await journaliser(tx, { action: "connexion", compteId: c.id, adresseIp, details: { espace: l.espace, mode: "lien" } });
    return { ok: true as const, compteId: c.id, espace: l.espace, suite: l.suite };
  });
}

/** Premier accès d'un usager venu par un lien : son compte naît avec le nom qu'il donne. */
export async function inscrireUsager(
  sql: Sql,
  d: { courriel: string; prenom: unknown; nom: unknown; adresseIp: string | null },
): Promise<{ ok: true; compteId: string } | { ok: false; raison: "champs" | "inactif" }> {
  const prenom = typeof d.prenom === "string" ? d.prenom.trim().replace(/\s+/g, " ") : "";
  const nom = typeof d.nom === "string" ? d.nom.trim().replace(/\s+/g, " ") : "";
  if (!prenom || prenom.length > 100 || !nom || nom.length > 200) return { ok: false, raison: "champs" };
  return sql.begin(async (tx) => {
    // Deux envois du formulaire : le second retrouve le compte créé par le premier.
    const [existant] = await tx<{ id: string; actif: boolean }[]>`
      select id, actif from compte where espace = 'usagers' and courriel = ${d.courriel} for update`;
    if (existant && !existant.actif) return { ok: false as const, raison: "inactif" as const };
    const compteId =
      existant?.id ??
      (
        await tx<{ id: string }[]>`
          insert into compte (espace, courriel, nom, prenom, derniere_connexion_le)
          values ('usagers', ${d.courriel}, ${nom}, ${prenom}, now())
          returning id`
      )[0]!.id;
    if (existant) await tx`update compte set derniere_connexion_le = now() where id = ${compteId}`;
    await journaliser(tx, {
      action: "connexion",
      compteId,
      adresseIp: d.adresseIp,
      details: { espace: "usagers", mode: "lien", ...(existant ? {} : { premier_acces: true }) },
    });
    return { ok: true as const, compteId };
  });
}

const echapper = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Le courriel du lien : ni nom, ni contenu, seulement le lien et sa durée. */
export function rendreCourrielLien(p: { agence: string; lien: string; nouveau: boolean }): { sujet: string; texte: string; html: string } {
  const sujet = `SIRI · Votre lien de connexion (${p.agence})`;
  const intro = p.nouveau
    ? `Vous avez demandé à accéder à SIRI (${p.agence}). Ouvrez ce lien pour créer votre espace :`
    : `Vous avez demandé à vous connecter à SIRI (${p.agence}). Ouvrez ce lien pour continuer :`;
  const fin =
    `Ce lien vaut ${DUREE_LIEN_MIN} minutes et ne sert qu'une fois. ` +
    "Si vous n'avez rien demandé, ignorez ce courriel : personne ne peut se connecter sans ouvrir ce lien.";
  const texte = ["Bonjour,", "", intro, "", p.lien, "", fin, ""].join("\n");
  const note = "color:#7d8d92;font-size:13px;line-height:1.5;margin:0";
  const html =
    `<!doctype html><html lang="fr"><body style="margin:0;padding:0;background:#f3f5f2">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5f2"><tr><td align="center" style="padding:32px 16px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:18px;` +
    `border:1px solid #e6e9e7;font:15px/1.5 Arial,Helvetica,sans-serif;color:#0e1b20"><tr><td style="padding:28px 32px">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" style="margin-bottom:20px"><tr>` +
    `<td style="width:36px;height:36px;border-radius:11px;background:#c9a24a;color:#0b2a31;text-align:center;vertical-align:middle;font:600 19px/36px Georgia,serif">S</td>` +
    `<td style="padding-left:10px;font:600 17px Georgia,serif;letter-spacing:.04em;color:#0e1b20">SIRI <span style="font:13px Arial,sans-serif;color:#7d8d92;letter-spacing:0">${echapper(p.agence)}</span></td></tr></table>` +
    `<p style="margin:0 0 12px">Bonjour,</p><p style="margin:0 0 12px">${echapper(intro)}</p>` +
    `<p style="margin:24px 0"><a href="${echapper(p.lien)}" style="background:#12505e;color:#ffffff;padding:12px 22px;border-radius:21px;` +
    `font-weight:bold;text-decoration:none;display:inline-block">${p.nouveau ? "Créer mon espace" : "Me connecter"}</a></p>` +
    `<p style="${note};margin-bottom:12px;word-break:break-all">${echapper(p.lien)}</p>` +
    `<p style="${note}">${echapper(fin)}</p>` +
    `</td></tr></table></td></tr></table></body></html>`;
  return { sujet, texte, html };
}
