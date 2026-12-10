"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { compteCourant } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import { enregistrerDemande, enregistrerQuittance, ouvrirDemande, ouvrirMesure, payerEtDeposer, type Contexte } from "@/modules/homologation/depot";
import { finirRepresentation, inviterRepresentant } from "@/modules/homologation/portail";
import { enregistrerRepresentation, finirRepresentationParAgent } from "@/modules/homologation/representants";
import { lireFormulaire, lireProduit } from "@/modules/homologation/saisie";

// Demandes d'homologation. Au portail, le titulaire ouvre sa demande, la
// complète, la paie et la dépose ; son responsable invite ses collaborateurs.
// À l'agence, un agent saisit une demande reçue sur papier, enregistre une
// quittance, enregistre ou termine un représentant sur la foi d'un mandat.
// Chaque geste relit le compte ; le module relit le droit du geste.

const HORS_SESSION = "Votre session a expiré : reconnectez-vous à votre espace.";
const texte = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

async function contexte(espace?: "usagers" | "agents"): Promise<Contexte | null> {
  const compte = await compteCourant();
  if (!compte || (espace && compte.espace !== espace)) return null;
  const { pays, infos } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), adresseIp: adresseIp(await headers()) };
}

/** Nouvelle demande : le dossier naît avec son numéro, puis se complète sur sa page de préparation. */
export async function ouvrirDemandeAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  let numero: string;
  try {
    ({ numero } = await ouvrirDemande(c, {
      typeCode: texte(fd, "type"),
      representationId: c.compte.espace === "usagers" ? texte(fd, "representation") : undefined,
      organisationId: c.compte.espace === "agents" ? texte(fd, "organisation") : undefined,
      autorisationId: texte(fd, "autorisation") || null,
      produit: lireProduit(fd),
      formulaire: lireFormulaire(fd),
    }));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(c.compte.espace === "agents" ? `/dossiers/${numero}/demande?fait=ouverte` : `/mon-espace/demandes/${numero}?fait=ouverte`);
}

/** Mesure ouverte d'office sur une autorisation : le dossier naît déposé, au circuit du type. */
export async function ouvrirMesureAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("agents");
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  let numero: string;
  try {
    ({ numero } = await ouvrirMesure(c, {
      typeCode: texte(fd, "type"),
      autorisationId: texte(fd, "autorisation"),
      origine: texte(fd, "origine"),
      formulaire: lireFormulaire(fd),
      mesureSignalId: texte(fd, "mesure_signal") || null,
    }));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/dossiers/${numero}`);
}

/** Identification du produit et formulaire du type, tant que la demande n'est pas déposée. */
export async function enregistrerDemandeAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = texte(fd, "numero");
  try {
    await enregistrerDemande(c, numero, { produit: fd.has("nom") ? lireProduit(fd) : undefined, formulaire: lireFormulaire(fd) });
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath(c.compte.espace === "agents" ? `/dossiers/${numero}/demande` : `/mon-espace/demandes/${numero}`);
  return { ok: "Enregistré. Ce qui manque encore pour déposer est indiqué plus bas.", n: Date.now() };
}

/**
 * Paie la redevance (plateforme nationale, ou simulation en développement) et
 * dépose. À l'agence, jamais de simulation : la redevance est réglée par une
 * quittance, ou nulle.
 */
export async function payerEtDeposerAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now() };
  const numero = texte(fd, "numero");
  const agent = c.compte.espace === "agents";
  try {
    await payerEtDeposer(c, numero, agent ? { simulation: false } : undefined);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(agent ? `/dossiers/${numero}?fait=deposee` : `/mon-espace/${numero}?fait=deposee`);
}

/** Une redevance réglée à l'agence : la quittance la règle, et la demande part si rien d'autre ne manque. */
export async function enregistrerQuittanceAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("agents");
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = texte(fd, "numero");
  let r: { reference: string; deposee: boolean };
  try {
    r = await enregistrerQuittance(c, numero, { quittance: texte(fd, "quittance") });
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath(`/dossiers/${numero}`);
  revalidatePath(`/dossiers/${numero}/demande`);
  return {
    ok: r.deposee
      ? `Quittance enregistrée (${r.reference}) : la demande est déposée.`
      : `Quittance enregistrée (${r.reference}). La demande partira dès que le reste sera complet.`,
    n: Date.now(),
  };
}

/** Le responsable d'un titulaire invite un utilisateur. */
export async function inviterRepresentantAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("usagers");
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const courriel = texte(fd, "courriel");
  try {
    await inviterRepresentant(c, texte(fd, "representation"), {
      courriel,
      nom: texte(fd, "nom"),
      prenom: texte(fd, "prenom"),
      qualite: texte(fd, "qualite"),
      produits: fd.getAll("produits").map(String),
    });
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath("/mon-espace/mandats");
  return { ok: `${courriel} peut agir pour le titulaire : la connexion au portail se fait avec cette adresse.`, n: Date.now() };
}

/** Le responsable met fin à la représentation d'un utilisateur. */
export async function finirRepresentationAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("usagers");
  if (!c) return { erreur: HORS_SESSION, n: Date.now() };
  try {
    await finirRepresentation(c, texte(fd, "representation"), texte(fd, "cible"));
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath("/mon-espace/mandats");
  return { ok: "Représentation terminée.", n: Date.now() };
}

/** L'agence enregistre un représentant du titulaire, sur la foi d'un mandat. */
export async function enregistrerRepresentationAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("agents");
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const organisation = texte(fd, "organisation");
  const courriel = texte(fd, "courriel");
  try {
    await enregistrerRepresentation(c, organisation, {
      courriel,
      nom: texte(fd, "nom"),
      prenom: texte(fd, "prenom"),
      qualite: texte(fd, "qualite"),
      produits: fd.getAll("produits").map(String),
      reference: texte(fd, "reference"),
    });
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/referentiels/organisations?id=${encodeURIComponent(organisation)}&fait=representant`);
}

/** L'agence met fin à une représentation. */
export async function finirRepresentationAgentAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("agents");
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  let organisationId: string;
  try {
    ({ organisationId } = await finirRepresentationParAgent(c, texte(fd, "representation"), texte(fd, "motif")));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/referentiels/organisations?id=${organisationId}&fait=fin`);
}
