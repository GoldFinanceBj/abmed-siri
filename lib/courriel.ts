import "server-only";
import nodemailer from "nodemailer";
import { configPays, type CodePays } from "@/lib/pays";

// Courriel sortant d'un pays : le serveur SMTP du pays (configuration
// {PAYS}_SMTP_URL), jamais un service tiers. Sans configuration, aucun
// courriel ne part et les notifications restent dans l'application.

export type Courriel = { a: string; sujet: string; texte: string; html: string };

/** Envoie un courriel ; lève une erreur si le serveur le refuse. */
export type Expediteur = (c: Courriel) => Promise<void>;

const BOUCLE = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const expediteurs = new Map<CodePays, Expediteur>();

/**
 * Transport SMTP d'après son URL. Le chiffrement est exigé (STARTTLS, ou TLS
 * direct en smtps), sauf vers un relais local (boucle locale), qui n'emprunte
 * pas le réseau.
 */
export function transportSmtp(url: string, expediteur: string): Expediteur {
  const u = new URL(url);
  const direct = u.protocol === "smtps:";
  const t = nodemailer.createTransport(
    {
      host: u.hostname.replace(/^\[|\]$/g, ""),
      port: Number(u.port) || (direct ? 465 : 587),
      secure: direct,
      requireTLS: !direct && !BOUCLE.has(u.hostname),
      auth: u.username ? { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password) } : undefined,
      connectionTimeout: 15_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
    },
    { from: expediteur },
  );
  return async (c) => {
    await t.sendMail({ to: c.a, subject: c.sujet, text: c.texte, html: c.html });
  };
}

/** Le courriel sortant du pays, ou null s'il n'est pas configuré. */
export function expediteurDuPays(pays: CodePays): Expediteur | null {
  const smtp = configPays(pays).smtp;
  if (!smtp) return null;
  let e = expediteurs.get(pays);
  if (!e) {
    e = transportSmtp(smtp.url, smtp.expediteur);
    expediteurs.set(pays, e);
  }
  return e;
}
