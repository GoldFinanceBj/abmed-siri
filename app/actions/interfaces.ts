"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { compteCourant } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { DISPARU, type EtatForm } from "@/lib/etat-form";
import { formatHorodatage } from "@/lib/format";
import { PAYS } from "@/lib/pays";
import { adresseIp } from "@/lib/requete";
import { paysCourant } from "@/lib/requete-pays";
import type { EtatJeton } from "@/composants/administration/interfaces";
import {
  basculerConnecteur,
  creerJeton,
  reglerConnecteur,
  renouvelerJeton,
  revoquerJeton,
  testerConnecteur,
  type ContexteInterfaces,
} from "@/modules/interfaces/interfaces";

// Console des interfaces (0036) : réglages, ouverture et coupure d'un
// connecteur, jetons des partenaires, test. Le module relit le droit
// administration.interfaces et le connecteur sous verrou. Un jeton créé
// n'est rendu qu'une fois, dans la réponse : il n'est gardé nulle part.

const SESSION = "Votre session a expiré : reconnectez-vous.";

async function contexte(): Promise<ContexteInterfaces | null> {
  const compte = await compteCourant();
  const { pays } = await paysCourant();
  if (!compte || compte.espace !== "agents" || compte.pays !== pays) return null;
  return { sql: base(pays), compte, adresseIp: adresseIp(await headers()) };
}

async function agir(f: (c: ContexteInterfaces) => Promise<string>): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SESSION, n: Date.now() };
  let ok: string;
  try {
    ok = await f(c);
  } catch (e) {
    if (e instanceof ErreurMetier) return { erreur: e.message, n: Date.now() };
    if (e instanceof Introuvable) return { erreur: DISPARU, n: Date.now() };
    throw e;
  }
  refresh();
  return { ok, n: Date.now() };
}

export async function reglerConnecteurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return agir(async (c) => {
    const n = await reglerConnecteur(c, String(fd.get("code") ?? ""), {
      adresse: String(fd.get("adresse") ?? ""),
      authentification: fd.get("authentification"),
      frequence: fd.get("frequence"),
      environnement: fd.get("environnement"),
      limite_minute: fd.get("limite_minute"),
      portees: fd.getAll("portees").map(String),
    });
    return n ? "Réglages enregistrés : ils s'appliquent dès maintenant." : "Aucun réglage n'a changé.";
  });
}

export async function basculerConnecteurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const ouvrir = fd.get("ouvrir") === "1";
  return agir(async (c) => {
    await basculerConnecteur(c, String(fd.get("code") ?? ""), ouvrir, String(fd.get("motif") ?? ""));
    return ouvrir ? "Connecteur ouvert." : "Connecteur coupé : ses appels sont refusés dès maintenant.";
  });
}

export async function testerConnecteurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SESSION, n: Date.now() };
  try {
    const r = await testerConnecteur(c, String(fd.get("code") ?? ""));
    return r.ok ? { ok: r.message, n: Date.now() } : { erreur: r.message, n: Date.now() };
  } catch (e) {
    if (e instanceof ErreurMetier) return { erreur: e.message, n: Date.now() };
    if (e instanceof Introuvable) return { erreur: DISPARU, n: Date.now() };
    throw e;
  }
}

async function jeton(f: (c: ContexteInterfaces) => Promise<{ jeton: string; prefixe: string; expireLe: Date; ancienExpireLe?: Date }>): Promise<EtatJeton> {
  const c = await contexte();
  if (!c) return { erreur: SESSION, n: Date.now() };
  try {
    const r = await f(c);
    const fuseau = PAYS[c.compte.pays].fuseau;
    refresh();
    return {
      n: Date.now(),
      jeton: r.jeton,
      prefixe: r.prefixe,
      expire: formatHorodatage(r.expireLe, fuseau),
      ancienExpire: r.ancienExpireLe ? formatHorodatage(r.ancienExpireLe, fuseau) : undefined,
    };
  } catch (e) {
    if (e instanceof ErreurMetier) return { erreur: e.message, n: Date.now() };
    if (e instanceof Introuvable) return { erreur: DISPARU, n: Date.now() };
    throw e;
  }
}

export async function creerJetonAction(_: EtatJeton, fd: FormData): Promise<EtatJeton> {
  return jeton((c) =>
    creerJeton(c, String(fd.get("code") ?? ""), {
      libelle: String(fd.get("libelle") ?? ""),
      portees: fd.getAll("portees").map(String),
      duree: String(fd.get("duree") ?? ""),
    }),
  );
}

export async function renouvelerJetonAction(_: EtatJeton, fd: FormData): Promise<EtatJeton> {
  return jeton((c) => renouvelerJeton(c, String(fd.get("jeton") ?? "")));
}

export async function revoquerJetonAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return agir(async (c) => {
    await revoquerJeton(c, String(fd.get("jeton") ?? ""), String(fd.get("motif") ?? ""));
    return "Jeton révoqué : ses appels sont refusés dès maintenant.";
  });
}
