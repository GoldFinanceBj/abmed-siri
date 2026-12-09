"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { compteCourant, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { aujourdhui } from "@/lib/format";
import { PAYS } from "@/lib/pays";
import { adresseIp } from "@/lib/requete";
import { paysCourant } from "@/lib/requete-pays";
import { basculerRole, creerRole, definirDroits, reglerRole } from "@/modules/administration/roles";
import type { Auteur } from "@/modules/referentiels/saisie";

// Rôles et droits : droit administration.roles, relu à chaque geste.

const SANS_DROIT = "Vous n'avez pas le droit de modifier les rôles : demandez-le à l'administrateur.";

async function contexte(): Promise<{ sql: ReturnType<typeof base>; qui: Auteur; jour: string } | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "agents" || !peut(compte, "administration.roles")) return null;
  const { pays } = await paysCourant();
  if (compte.pays !== pays) return null;
  return {
    sql: base(pays),
    qui: { compteId: compte.id, adresseIp: adresseIp(await headers()) },
    jour: aujourdhui(new Date(), PAYS[pays].fuseau),
  };
}

const s = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const sansDroit = (fd: FormData): EtatForm => ({ erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) });
const fiche = (code: string, fait: string) => `/administration/roles/${encodeURIComponent(code)}?fait=${fait}`;

export async function creerRoleAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  let code: string;
  try {
    code = await creerRole(c.sql, c.qui, { libelle: s(fd, "libelle"), code: s(fd, "code"), profil: s(fd, "profil"), description: s(fd, "description") });
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(code, "cree"));
}

export async function reglerRoleAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const code = s(fd, "role");
  try {
    await reglerRole(c.sql, c.qui, code, { libelle: s(fd, "libelle"), profil: s(fd, "profil"), description: s(fd, "description") });
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(code, "reglages"));
}

/** Les cases d'une famille portent le nom « droits.<famille> » : on les réunit toutes. */
export async function definirDroitsAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const code = s(fd, "role");
  const droits = [...fd.entries()].filter(([k]) => k.startsWith("droits.")).map(([, v]) => String(v));
  try {
    await definirDroits(c.sql, c.qui, code, droits, c.jour);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(code, "droits"));
}

async function basculer(fd: FormData, actif: boolean): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const code = s(fd, "role");
  try {
    await basculerRole(c.sql, c.qui, code, actif, c.jour);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(code, actif ? "repris" : "retire"));
}

export async function retirerRoleAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return basculer(fd, false);
}

export async function reprendreRoleAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return basculer(fd, true);
}
