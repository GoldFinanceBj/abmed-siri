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
import { enregistrerDemande, ouvrirDemande, payerEtDeposer, type Contexte } from "@/modules/homologation/depot";
import { finirRepresentation, inviterRepresentant } from "@/modules/homologation/portail";
import { lireFormulaire, lireProduit } from "@/modules/homologation/saisie";

// Portail du titulaire : ouvrir une demande d'homologation, la compléter, la
// payer et la déposer ; le responsable invite ses collaborateurs. Chaque geste
// relit le compte ; le module relit la représentation et le droit du geste.

const HORS_SESSION = "Votre session a expiré : reconnectez-vous à votre espace.";
const texte = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

async function contexte(): Promise<Contexte | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "usagers") return null;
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
      representationId: texte(fd, "representation"),
      autorisationId: texte(fd, "autorisation") || null,
      produit: lireProduit(fd),
      formulaire: lireFormulaire(fd),
    }));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/mon-espace/demandes/${numero}?fait=ouverte`);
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
  revalidatePath(`/mon-espace/demandes/${numero}`);
  return { ok: "Enregistré. Ce qui manque encore pour déposer est indiqué plus bas.", n: Date.now() };
}

/** Paie la redevance (plateforme nationale, ou simulation en développement) et dépose. */
export async function payerEtDeposerAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now() };
  const numero = texte(fd, "numero");
  try {
    await payerEtDeposer(c, numero);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/mon-espace/${numero}?fait=deposee`);
}

/** Le responsable d'un titulaire invite un utilisateur. */
export async function inviterRepresentantAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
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
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now() };
  try {
    await finirRepresentation(c, texte(fd, "representation"), texte(fd, "cible"));
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath("/mon-espace/mandats");
  return { ok: "Représentation terminée.", n: Date.now() };
}
