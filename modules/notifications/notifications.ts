import "server-only";
import type { Sql } from "@/lib/base";
import type { Expediteur } from "@/lib/courriel";
import { formatHorodatage, pluriel } from "@/lib/format";
import { journaliser } from "@/lib/journal";
import type { Espace } from "@/lib/pays";

// Notifications d'un compte : la cloche de l'application et, si le pays a un
// serveur de courriel, un courriel récapitulatif des notifications non lues.
// Une notification ne porte qu'un titre et un lien vers le dossier (ou, hors
// dossier, vers la page de l'objet : un signalement, migration 0021), jamais
// le contenu d'un message ou d'un document (migration 0004). Elle n'appartient
// qu'à son destinataire ; le dossier vers lequel elle mène refait ses propres
// contrôles de droits (404 si le compte ne le voit plus).

export type Niveau = "crit" | "warn" | "info";

const NIVEAUX: Record<string, Niveau> = {
  depassement: "crit",
  risque_immediat: "crit",
  mesure_conservatoire: "crit",
  escalade: "crit",
  piece_bloquee: "crit",
  document_echec: "crit",
  signalement_retard: "crit",
  importation_retard: "crit",
  alerte_qualite: "crit",
  relance: "warn",
  signalement: "warn",
  importation: "warn",
  action_demandeur: "warn",
};

export function niveauDe(type: string): Niveau {
  return NIVEAUX[type] ?? "info";
}

export type NotificationVue = {
  id: string;
  type: string;
  titre: string;
  /** Le titre sans le numéro du dossier qui le termine (« Nouvelle pièce · BJ-… » → « Nouvelle pièce »). */
  libelle: string;
  niveau: Niveau;
  /** Numéro du dossier concerné, s'il y en a un. */
  numero: string | null;
  /** Page de l'objet concerné quand ce n'est pas un dossier (un signalement). */
  lien: string | null;
  creeLe: string;
  lue: boolean;
};

type Ligne = { id: string; type: string; titre: string; numero: string | null; lien: string | null; cree_le: Date; lue_le: Date | null };

export function libelleDe(titre: string, numero: string | null): string {
  const suffixe = numero ? ` · ${numero}` : "";
  return suffixe && titre.endsWith(suffixe) && titre.length > suffixe.length ? titre.slice(0, -suffixe.length) : titre;
}

function vue(l: Ligne): NotificationVue {
  return {
    id: l.id,
    type: l.type,
    titre: l.titre,
    libelle: libelleDe(l.titre, l.numero),
    niveau: niveauDe(l.type),
    numero: l.numero,
    lien: l.lien,
    creeLe: l.cree_le.toISOString(),
    lue: l.lue_le !== null,
  };
}

/** Où mène une notification : la page de l'objet, sinon le dossier, vu depuis l'espace du compte. */
export function cheminDe(espace: Espace, numero: string | null, lien: string | null = null): string {
  if (lien) return lien;
  if (!numero) return "/notifications";
  return espace === "agents" ? `/dossiers/${encodeURIComponent(numero)}` : `/mon-espace/${encodeURIComponent(numero)}`;
}

/** Ce que montre la cloche : le nombre de non lues et les plus récentes d'entre elles. */
export async function resumeNotifications(
  sql: Sql,
  compteId: string,
  limite = 8,
): Promise<{ nonLues: number; dernieres: NotificationVue[] }> {
  const [[n], lignes] = await Promise.all([
    sql<{ n: number }[]>`select count(*)::int as n from notification where compte_id = ${compteId} and lue_le is null`,
    sql<Ligne[]>`
      select n.id, n.type, n.titre, d.numero, n.lien, n.cree_le, n.lue_le
      from notification n left join dossier d on d.id = n.dossier_id
      where n.compte_id = ${compteId} and n.lue_le is null
      order by n.cree_le desc limit ${limite}`,
  ]);
  return { nonLues: n?.n ?? 0, dernieres: lignes.map(vue) };
}

/** L'historique des notifications d'un compte, les plus récentes d'abord. */
export async function listeNotifications(
  sql: Sql,
  compteId: string,
  o: { nonLuesSeules?: boolean; limite?: number } = {},
): Promise<NotificationVue[]> {
  const lignes = await sql<Ligne[]>`
    select n.id, n.type, n.titre, d.numero, n.lien, n.cree_le, n.lue_le
    from notification n left join dossier d on d.id = n.dossier_id
    where n.compte_id = ${compteId} ${o.nonLuesSeules ? sql`and n.lue_le is null` : sql``}
    order by n.cree_le desc limit ${o.limite ?? 100}`;
  return lignes.map(vue);
}

/**
 * Marque une notification du compte comme lue et rend le numéro du dossier
 * vers lequel elle mène ; null si elle n'existe pas ou n'est pas à lui.
 */
export async function lireNotification(
  sql: Sql,
  compteId: string,
  id: string,
): Promise<{ numero: string | null; lien: string | null } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [l] = await sql<{ numero: string | null; lien: string | null }[]>`
    with n as (
      update notification set lue_le = coalesce(lue_le, now())
      where id = ${id} and compte_id = ${compteId}
      returning dossier_id, lien)
    select d.numero, n.lien from n left join dossier d on d.id = n.dossier_id`;
  return l ?? null;
}

/** Marque toutes les notifications du compte comme lues ; rend leur nombre. */
export async function toutLire(sql: Sql, compteId: string): Promise<number> {
  const r = await sql`update notification set lue_le = now() where compte_id = ${compteId} and lue_le is null`;
  return r.count;
}

// ── Courriel ────────────────────────────────────────────────────────────

/** Au-delà, une notification non lue n'est plus envoyée par courriel (reprise après une panne du serveur). */
export const FENETRE_COURRIEL_JOURS = 7;
const DANS_LE_COURRIEL = 10;

export type ContenuCourriel = { sujet: string; texte: string; html: string };

const echapper = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Le courriel récapitulatif d'un compte (sans contenu de document ni de message). */
export function rendreCourriel(p: {
  prenom: string | null;
  nom: string;
  espace: Espace;
  agence: string;
  origine: string;
  fuseau: string;
  notifications: { titre: string; numero: string | null; lien?: string | null; creeLe: Date }[];
}): ContenuCourriel {
  const n = p.notifications.length;
  const sujet = n === 1 ? `SIRI · ${p.notifications[0]!.titre}` : `SIRI · ${n} nouvelles notifications`;
  const salut = `Bonjour ${p.prenom || p.nom},`;
  const intro = `${n === 1 ? "Vous avez une nouvelle notification" : `Vous avez ${n} nouvelles notifications`} dans SIRI (${p.agence}) :`;
  const montrees = p.notifications.slice(0, DANS_LE_COURRIEL);
  const reste = n - montrees.length;
  const lien = (x: { numero: string | null; lien?: string | null }) => `${p.origine}${cheminDe(p.espace, x.numero, x.lien ?? null)}`;
  const tout = `${p.origine}/notifications`;
  const fin =
    "Ce courriel reprend les notifications que vous n'avez pas encore lues dans SIRI. Il ne contient aucun document : " +
    "ouvrez SIRI pour les consulter.";

  const texte = [
    salut,
    "",
    intro,
    "",
    ...montrees.flatMap((x) => [`- ${formatHorodatage(x.creeLe, p.fuseau)} — ${x.titre}`, `  ${lien(x)}`]),
    ...(reste > 0 ? [`- et ${pluriel(reste, "autre notification", "autres notifications")}`] : []),
    "",
    `Toutes vos notifications : ${tout}`,
    "",
    fin,
    "",
  ].join("\n");

  const note = "color:#7d8d92;font-size:13px;line-height:1.5;margin:0";
  const lignes = montrees
    .map(
      (x) =>
        `<tr><td style="padding:10px 0;border-top:1px solid #e6e9e7">` +
        `<a href="${echapper(lien(x))}" style="color:#12505e;font-weight:bold;text-decoration:none">${echapper(x.titre)}</a>` +
        `<div style="${note}">${echapper(formatHorodatage(x.creeLe, p.fuseau))}</div></td></tr>`,
    )
    .join("");
  const autres = reste > 0 ? `<p style="${note};margin-top:8px">et ${echapper(pluriel(reste, "autre notification", "autres notifications"))}</p>` : "";
  const html =
    `<!doctype html><html lang="fr"><body style="margin:0;padding:0;background:#f3f5f2">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5f2"><tr><td align="center" style="padding:32px 16px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:18px;` +
    `border:1px solid #e6e9e7;font:15px/1.5 Arial,Helvetica,sans-serif;color:#0e1b20"><tr><td style="padding:28px 32px">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" style="margin-bottom:20px"><tr>` +
    `<td style="width:36px;height:36px;border-radius:11px;background:#c9a24a;color:#0b2a31;text-align:center;vertical-align:middle;font:600 19px/36px Georgia,serif">S</td>` +
    `<td style="padding-left:10px;font:600 17px Georgia,serif;letter-spacing:.04em;color:#0e1b20">SIRI <span style="font:13px Arial,sans-serif;color:#7d8d92;letter-spacing:0">${echapper(p.agence)}</span></td></tr></table>` +
    `<p style="margin:0 0 12px">${echapper(salut)}</p><p style="margin:0 0 12px">${echapper(intro)}</p>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${lignes}</table>${autres}` +
    `<p style="margin:24px 0"><a href="${echapper(tout)}" style="background:#12505e;color:#ffffff;padding:12px 22px;border-radius:21px;` +
    `font-weight:bold;text-decoration:none;display:inline-block">Ouvrir mes notifications</a></p>` +
    `<p style="${note}">${echapper(fin)}</p>` +
    `</td></tr></table></td></tr></table></body></html>`;
  return { sujet, texte, html };
}

export type BilanCourriels = { comptes: number; notifications: number; echecs: number; nonConfigure: boolean; interrompu: boolean };

/** Échecs de suite au-delà desquels le passage s'arrête (serveur de courriel injoignable). */
const ECHECS_DE_SUITE_MAX = 3;

/**
 * Envoie à chaque compte actif un courriel récapitulant ses notifications non
 * lues et pas encore envoyées (des {@link FENETRE_COURRIEL_JOURS} derniers
 * jours). Un compte, une transaction : les notifications ne sont marquées
 * envoyées que si le serveur a accepté le courriel, et l'envoi est journalisé.
 * Rejouable : ce qui est parti ne repart pas.
 */
export async function envoyerCourriels(
  sql: Sql,
  envoyer: Expediteur | null,
  p: { agence: string; origine: string; fuseau: string },
): Promise<BilanCourriels> {
  const bilan: BilanCourriels = { comptes: 0, notifications: 0, echecs: 0, nonConfigure: !envoyer, interrompu: false };
  let deSuite = 0;
  if (!envoyer) return bilan;
  const comptes = await sql<{ id: string }[]>`
    select distinct n.compte_id as id
    from notification n join compte c on c.id = n.compte_id
    where n.lue_le is null and n.courriel_envoye_le is null and c.actif
      and n.cree_le > now() - make_interval(days => ${FENETRE_COURRIEL_JOURS})`;
  for (const { id } of comptes) {
    try {
      const n = await sql.begin(async (tx) => {
        const [c] = await tx<{ courriel: string; prenom: string | null; nom: string; espace: Espace }[]>`
          select courriel, prenom, nom, espace from compte where id = ${id} and actif`;
        if (!c) return 0;
        const l = await tx<{ id: string; type: string; titre: string; numero: string | null; lien: string | null; cree_le: Date }[]>`
          select n.id, n.type, n.titre, d.numero, n.lien, n.cree_le
          from notification n left join dossier d on d.id = n.dossier_id
          where n.compte_id = ${id} and n.lue_le is null and n.courriel_envoye_le is null
            and n.cree_le > now() - make_interval(days => ${FENETRE_COURRIEL_JOURS})
          order by n.cree_le desc
          for update of n skip locked`;
        if (!l.length) return 0;
        const contenu = rendreCourriel({
          ...c,
          ...p,
          notifications: l.map((x) => ({ titre: x.titre, numero: x.numero, lien: x.lien, creeLe: x.cree_le })),
        });
        await envoyer({ a: c.courriel, ...contenu });
        await tx`update notification set courriel_envoye_le = now() where id in ${tx(l.map((x) => x.id))}`;
        await journaliser(tx, {
          action: "notification_courriel",
          entite: "compte",
          entiteId: id,
          details: { nombre: l.length, types: [...new Set(l.map((x) => x.type))].sort() },
        });
        return l.length;
      });
      if (n) {
        bilan.comptes++;
        bilan.notifications += n;
      }
      deSuite = 0;
    } catch {
      // Serveur indisponible ou adresse refusée : rien n'est marqué, le prochain passage réessaie.
      bilan.echecs++;
      if (++deSuite >= ECHECS_DE_SUITE_MAX) {
        bilan.interrompu = true;
        break;
      }
    }
  }
  return bilan;
}
