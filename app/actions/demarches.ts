"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { compteCourant, peutParametrerDemarches } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { ErreurMetier } from "@/lib/erreurs";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import { deposerDemarche, enregistrerDemarche, ouvrirDemarche, type Contexte } from "@/modules/demarches/demarches";
import { ajouterLigne, deciderDemarche, retirerLigne } from "@/modules/demarches/decisions";
import { abandonnerBrouillon, enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/demarches/parametrage";
import { lireFormulaire } from "@/modules/homologation/saisie";
import type { Auteur } from "@/modules/referentiels/saisie";

// Démarches des six autres fonctions (lot 6). Au portail, l'usager ouvre sa
// démarche, la complète et la dépose ; à l'agence, un agent qui tient le
// droit d'ouverture de la fonction l'ouvre pour un demandeur ou d'office.
// Réglages : droit parametrage.demarches, relu à chaque geste. Chaque geste
// relit le compte ; le module relit le droit du geste.

const HORS_SESSION = "Votre session a expiré : reconnectez-vous à votre espace.";
const SANS_DROIT = "Vous n'avez pas le droit de modifier les réglages des démarches : demandez-le à l'administrateur.";
const PAGE_REGLAGES = "/parametrage/demarches";
const texte = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

async function contexte(): Promise<Contexte | null> {
  const compte = await compteCourant();
  if (!compte) return null;
  const { pays, infos } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), adresseIp: adresseIp(await headers()) };
}

const pageDossier = (c: Contexte, numero: string) => (c.compte.espace === "agents" ? `/dossiers/${numero}` : `/mon-espace/${numero}`);

/** Nouvelle démarche : le dossier naît avec son numéro ; d'office, il part aussitôt. */
export async function ouvrirDemarcheAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const agent = c.compte.espace === "agents";
  let r: { numero: string; mode: "depot" | "office" };
  try {
    r = await ouvrirDemarche(c, {
      typeCode: texte(fd, "type"),
      representationId: agent ? null : texte(fd, "organisation") || null,
      organisationId: agent ? texte(fd, "organisation") || null : null,
      etablissementId: texte(fd, "etablissement") || null,
      produitId: texte(fd, "produit") || null,
      precision: texte(fd, "precision") || null,
      formulaire: lireFormulaire(fd),
    });
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${pageDossier(c, r.numero)}?fait=${r.mode === "office" ? "ouverte_office" : "ouverte"}`);
}

/** Formulaire de la démarche, tant qu'elle n'est pas déposée. */
export async function enregistrerDemarcheAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = texte(fd, "numero");
  try {
    await enregistrerDemarche(c, numero, lireFormulaire(fd));
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath(pageDossier(c, numero));
  return { ok: "Enregistré. Ce qui manque encore pour déposer est indiqué à côté.", n: Date.now() };
}

/** Dépôt : formulaire complet, pièces obligatoires jointes ; l'instruction commence. */
export async function deposerDemarcheAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now() };
  const numero = texte(fd, "numero");
  try {
    await deposerDemarche(c, numero);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${pageDossier(c, numero)}?fait=deposee`);
}

// ── Produits à importer, puis décision (lot 6, #6b) ─────────────────────

/** Ajoute un produit à importer, tant que la démarche n'est pas déposée. */
export async function ajouterLigneAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = texte(fd, "numero");
  try {
    await ajouterLigne(c, numero, { designation: texte(fd, "designation"), amm: texte(fd, "amm"), quantite: texte(fd, "quantite") });
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath(pageDossier(c, numero));
  return { ok: "Produit ajouté.", n: Date.now() };
}

export async function retirerLigneAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now() };
  const numero = texte(fd, "numero");
  try {
    await retirerLigne(c, numero, texte(fd, "ligne"));
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath(pageDossier(c, numero));
  return { n: Date.now() };
}

/** Délivrer : la décision s'applique au référentiel et le circuit avance. */
// Champs des formulaires « Délivrer » (licences, essais, lots, textes).
const CHAMPS_DECISION = [
  "le", "nom", "categorie", "adresse", "commune", "departement", "responsable", "qualite", "conditions", "motif", "motif_ecart",
  "titre", "titre_public", "phase", "produit", "pathologie", "participants", "sites", "investigateur", "fin_prevue",
  "essai", "objet", "termine_le", "resultats",
  "lot", "fabrique_le", "perime_le", "doses",
  "nature", "reference", "resume", "domaine", "signe_le", "diffusion", "abroge",
] as const;

export async function deciderDemarcheAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = texte(fd, "numero");
  const brut: Record<string, unknown> = { retenues: fd.getAll("retenues").map(String) };
  for (const k of CHAMPS_DECISION) {
    if (fd.has(k)) brut[k] = texte(fd, k);
  }
  try {
    await deciderDemarche(c, numero, brut, texte(fd, "etape") || undefined);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${pageDossier(c, numero)}?fait=decidee`);
}

// ── Réglages (Paramétrage → Démarches) ──────────────────────────────────

async function contexteReglages(): Promise<{ sql: ReturnType<typeof base>; qui: Auteur } | null> {
  const compte = await compteCourant();
  if (!compte || !peutParametrerDemarches(compte)) return null;
  const { pays } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), qui: { compteId: compte.id, adresseIp: adresseIp(await headers()) } };
}

const sansDroit = (fd: FormData): EtatForm => ({ erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) });
const numeroLu = (fd: FormData) => Number(fd.get("numero") ?? 0);

export async function ouvrirBrouillonDemarchesAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexteReglages();
  if (!c) return sansDroit(fd);
  try {
    await ouvrirBrouillon(c.sql, c.qui);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${PAGE_REGLAGES}?fait=brouillon`);
}

/** Enregistre le brouillon modifié à l'écran (appelé directement par l'éditeur). */
export async function enregistrerBrouillonDemarchesAction(numero: number, contenu: string): Promise<{ erreur?: string }> {
  const c = await contexteReglages();
  if (!c) return { erreur: SANS_DROIT };
  if (typeof contenu !== "string" || contenu.length > 1_000_000) return { erreur: "Réglages trop volumineux." };
  let brut: unknown;
  try {
    brut = JSON.parse(contenu);
  } catch {
    return { erreur: "Réglages illisibles : rechargez la page." };
  }
  try {
    await enregistrerBrouillon(c.sql, Number(numero), brut);
  } catch (e) {
    if (e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  return {};
}

export async function abandonnerBrouillonDemarchesAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexteReglages();
  if (!c) return sansDroit(fd);
  try {
    await abandonnerBrouillon(c.sql, c.qui, numeroLu(fd));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${PAGE_REGLAGES}?fait=abandon`);
}

export async function publierBrouillonDemarchesAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexteReglages();
  if (!c) return sansDroit(fd);
  let n: number;
  try {
    n = await publierBrouillon(c.sql, c.qui, numeroLu(fd));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${PAGE_REGLAGES}?fait=publie&n=${n}`);
}
