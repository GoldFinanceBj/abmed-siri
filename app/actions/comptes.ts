"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { compteCourant, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { aujourdhui } from "@/lib/format";
import { identitesKeycloak, type EtatIdentite, type Identites } from "@/lib/keycloak-admin";
import { PAYS } from "@/lib/pays";
import { adresseIp } from "@/lib/requete";
import { paysCourant } from "@/lib/requete-pays";
import {
  ajouterAffectation,
  ajouterSuppleance,
  arreterSuppleance,
  basculerCompte,
  ouvrirCompte,
  reglerIdentite,
  synchroniserIdentite,
  terminerAffectation,
} from "@/modules/administration/comptes";
import type { Auteur } from "@/modules/referentiels/saisie";

// Comptes des agents : droit administration.comptes, relu à chaque geste.

const SANS_DROIT = "Vous n'avez pas le droit de gérer les comptes : demandez-le à l'administrateur.";

type Contexte = { sql: ReturnType<typeof base>; qui: Auteur; jour: string; identites: Identites };

async function contexte(): Promise<Contexte | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "agents" || !peut(compte, "administration.comptes")) return null;
  const { pays } = await paysCourant();
  if (compte.pays !== pays) return null;
  return {
    sql: base(pays),
    qui: { compteId: compte.id, adresseIp: adresseIp(await headers()) },
    jour: aujourdhui(new Date(), PAYS[pays].fuseau),
    identites: identitesKeycloak(pays),
  };
}

const s = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const sansDroit = (fd: FormData): EtatForm => ({ erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) });
const fiche = (id: string, fait: string, kc?: EtatIdentite) =>
  `/administration/comptes/${id}?fait=${fait}${kc ? `&kc=${kc}` : ""}`;

export async function ouvrirCompteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  let r: { id: string; keycloak: EtatIdentite };
  try {
    r = await ouvrirCompte(
      c.sql,
      c.qui,
      { courriel: s(fd, "courriel"), nom: s(fd, "nom"), prenom: s(fd, "prenom"), role: s(fd, "role"), direction: s(fd, "direction"), debut: s(fd, "debut") },
      c.identites,
      c.jour,
    );
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(r.id, "ouvert", r.keycloak));
}

export async function reglerIdentiteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const id = s(fd, "compte");
  try {
    await reglerIdentite(c.sql, c.qui, id, { nom: s(fd, "nom"), prenom: s(fd, "prenom") });
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(id, "identite"));
}

export async function ajouterAffectationAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const id = s(fd, "compte");
  try {
    await ajouterAffectation(c.sql, c.qui, id, { role: s(fd, "role"), direction: s(fd, "direction"), debut: s(fd, "debut"), fin: s(fd, "fin") }, c.jour);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(id, "affecte"));
}

export async function terminerAffectationAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const id = s(fd, "compte");
  let issue: "terminee" | "annulee";
  try {
    issue = await terminerAffectation(c.sql, c.qui, s(fd, "affectation"), s(fd, "fin"), c.jour);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(id, issue === "annulee" ? "affectation-annulee" : "affectation-terminee"));
}

export async function ajouterSuppleanceAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const id = s(fd, "compte");
  try {
    await ajouterSuppleance(c.sql, c.qui, id, { suppleant: s(fd, "suppleant"), debut: s(fd, "debut"), fin: s(fd, "fin"), motif: s(fd, "motif") }, c.jour);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(id, "suppleance"));
}

export async function arreterSuppleanceAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const id = s(fd, "compte");
  let issue: "annulee" | "arretee";
  try {
    issue = await arreterSuppleance(c.sql, c.qui, s(fd, "suppleance"), c.jour);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(id, issue === "annulee" ? "suppleance-annulee" : "suppleance-arretee"));
}

async function basculer(fd: FormData, actif: boolean): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const id = s(fd, "compte");
  let kc: EtatIdentite;
  try {
    kc = await basculerCompte(c.sql, c.qui, id, actif, c.identites, c.jour);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(id, actif ? "reactive" : "desactive", kc));
}

export async function desactiverCompteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return basculer(fd, false);
}

export async function reactiverCompteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return basculer(fd, true);
}

export async function synchroniserIdentiteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const id = s(fd, "compte");
  let kc: EtatIdentite;
  try {
    kc = await synchroniserIdentite(c.sql, c.qui, id, c.identites);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(id, "keycloak", kc));
}
