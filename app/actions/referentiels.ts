"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { compteCourant, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import { estUuid } from "@/modules/referentiels/referentiels";
import {
  changerStatutAutorisation,
  enregistrerEtablissement,
  enregistrerOrganisation,
  enregistrerProduit,
  inscrireAutorisation,
  type Auteur,
} from "@/modules/referentiels/saisie";

// Saisie des référentiels : droit referentiels.modifier, relu à chaque geste.
// Une saisie refusée revient avec ce qui avait été tapé.

export type EtatForm = { erreur?: string; ok?: string; n: number; valeurs?: Record<string, string | string[]> };

const SANS_DROIT = "Vous n'avez pas le droit de modifier les référentiels : demandez-le à l'administrateur.";
const DISPARU = "Cet élément n'existe plus : rechargez la page.";

async function contexte(): Promise<{ sql: ReturnType<typeof base>; qui: Auteur } | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "agents" || !peut(compte, "referentiels.modifier")) return null;
  const { pays } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), qui: { compteId: compte.id, adresseIp: adresseIp(await headers()) } };
}

function valeurs(fd: FormData): Record<string, string | string[]> {
  const r: Record<string, string | string[]> = {};
  for (const k of new Set(fd.keys())) {
    if (k.startsWith("$")) continue;
    const v = fd.getAll(k).map(String);
    r[k] = v.length > 1 ? v : v[0]!;
  }
  return r;
}

function refus(e: unknown, fd: FormData): EtatForm {
  if (e instanceof ErreurMetier) return { erreur: e.message, n: Date.now(), valeurs: valeurs(fd) };
  if (e instanceof Introuvable) return { erreur: DISPARU, n: Date.now(), valeurs: valeurs(fd) };
  throw e;
}

const s = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const idDe = (fd: FormData) => {
  const id = s(fd, "id");
  return estUuid(id) ? id : null;
};

export async function enregistrerOrganisationAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeurs(fd) };
  let id: string;
  try {
    id = await enregistrerOrganisation(c.sql, c.qui, idDe(fd), {
      raison_sociale: s(fd, "raison_sociale"),
      sigle: s(fd, "sigle"),
      types: fd.getAll("types").map(String),
      pays: s(fd, "pays"),
      identifiant_national: s(fd, "identifiant_national"),
      adresse: s(fd, "adresse"),
      ville: s(fd, "ville"),
      courriel: s(fd, "courriel"),
      telephone: s(fd, "telephone"),
      actif: fd.get("actif") === "on",
    });
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/referentiels/organisations?id=${id}`);
}

export async function enregistrerEtablissementAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeurs(fd) };
  let id: string;
  try {
    id = await enregistrerEtablissement(c.sql, c.qui, idDe(fd), {
      nom: s(fd, "nom"),
      categorie: s(fd, "categorie"),
      organisation_id: s(fd, "organisation_id"),
      adresse: s(fd, "adresse"),
      commune: s(fd, "commune"),
      departement: s(fd, "departement"),
      latitude: s(fd, "latitude"),
      longitude: s(fd, "longitude"),
      responsable_nom: s(fd, "responsable_nom"),
      responsable_qualite: s(fd, "responsable_qualite"),
      statut: s(fd, "statut"),
    });
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/referentiels/etablissements?id=${id}`);
}

/** Lignes de composition lues (dci0…dci9) ; le formulaire en montre autant qu'il faut. */
const SUBSTANCES_SAISIES = 10;

export async function enregistrerProduitAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeurs(fd) };
  let id: string;
  try {
    id = await enregistrerProduit(c.sql, c.qui, idDe(fd), {
      nom: s(fd, "nom"),
      categorie: s(fd, "categorie"),
      titulaire_id: s(fd, "titulaire_id"),
      forme: s(fd, "forme"),
      voie: s(fd, "voie"),
      code_atc: s(fd, "code_atc"),
      substances: Array.from({ length: SUBSTANCES_SAISIES }, (_, i) => ({
        dci: s(fd, `dci${i}`),
        dosage: s(fd, `dosage${i}`),
        unite: s(fd, `unite${i}`),
      })),
    });
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/referentiels/produits?id=${id}`);
}

/** Inscrit une autorisation, puis revient à la fiche de ce qu'elle vise. */
export async function inscrireAutorisationAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeurs(fd) };
  const produit = s(fd, "produit_id");
  const etablissement = s(fd, "etablissement_id");
  const organisation = s(fd, "organisation_id");
  try {
    await inscrireAutorisation(c.sql, c.qui, {
      type: s(fd, "type"),
      numero: s(fd, "numero"),
      statut: s(fd, "statut"),
      delivree_le: s(fd, "delivree_le"),
      expire_le: s(fd, "expire_le"),
      conditions: s(fd, "conditions"),
      organisation_id: organisation,
      produit_id: produit,
      etablissement_id: etablissement,
    });
  } catch (e) {
    return refus(e, fd);
  }
  redirect(
    estUuid(produit)
      ? `/referentiels/produits?id=${produit}`
      : estUuid(etablissement)
        ? `/referentiels/etablissements?id=${etablissement}`
        : `/referentiels/organisations?id=${organisation}`,
  );
}

export async function changerStatutAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeurs(fd) };
  try {
    await changerStatutAutorisation(c.sql, c.qui, s(fd, "id"), { statut: s(fd, "statut"), motif: s(fd, "motif") });
  } catch (e) {
    return refus(e, fd);
  }
  refresh();
  return { ok: "Statut changé, inscrit au journal.", n: Date.now() };
}
