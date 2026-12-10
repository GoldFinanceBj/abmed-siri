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
import type { Contexte } from "@/modules/demarches/demarches";
import {
  ajouterPrelevement,
  confierAnalyse,
  confierPrelevement,
  demanderAnalyseLot,
  inscrireResultat,
  rangerEchantillons,
  rendreResultat,
  repondreAnalyse,
  retirerPrelevement,
  terminerPrelevements,
} from "@/modules/demarches/laboratoire";

// Surveillance du marché et laboratoire (lot 6, #6c). Chaque geste relit le
// compte ; le module relit le droit du geste (étape tenue, représentation du
// laboratoire partenaire) sous le verrou de l'objet.

const HORS_SESSION = "Votre session a expiré : reconnectez-vous à votre espace.";
const texte = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

async function contexte(): Promise<Contexte | null> {
  const compte = await compteCourant();
  if (!compte) return null;
  const { pays, infos } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), adresseIp: adresseIp(await headers()) };
}

const page = (numero: string) => `/dossiers/${numero}`;

function lire(fd: FormData, cles: readonly string[]): Record<string, string> {
  return Object.fromEntries(cles.map((k) => [k, texte(fd, k)]));
}

// ── Campagne de prélèvement ─────────────────────────────────────────────

const CHAMPS_PRELEVEMENT = ["designation", "amm_numero", "lot", "peremption", "etablissement_id", "lieu", "departement", "quantite", "preleve_le", "scelle", "observation"] as const;

export async function ajouterPrelevementAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = texte(fd, "numero");
  let code: string;
  try {
    code = await ajouterPrelevement(c, numero, lire(fd, CHAMPS_PRELEVEMENT));
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath(page(numero));
  return { ok: `Prélèvement ${code} inscrit. Confiez-le au laboratoire quand l'échantillon part.`, n: Date.now() };
}

export async function retirerPrelevementAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now() };
  const numero = texte(fd, "numero");
  try {
    await retirerPrelevement(c, numero, texte(fd, "prelevement"));
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath(page(numero));
  return { n: Date.now() };
}

export async function confierPrelevementAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = texte(fd, "numero");
  let analyse: string;
  try {
    analyse = await confierPrelevement(c, numero, texte(fd, "prelevement"), { essais: texte(fd, "essais") });
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath(page(numero));
  return { ok: `Confié au laboratoire : demande d'analyse ${analyse}.`, n: Date.now() };
}

export async function terminerPrelevementsAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now() };
  const numero = texte(fd, "numero");
  try {
    await terminerPrelevements(c, numero, texte(fd, "etape") || undefined);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${page(numero)}?fait=prelevements_termines`);
}

// ── Demande d'analyse (agence) ──────────────────────────────────────────

export async function rangerEchantillonsAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = texte(fd, "numero");
  try {
    await rangerEchantillons(c, numero, { emplacement: texte(fd, "emplacement") });
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath(page(numero));
  return { ok: "Emplacement enregistré.", n: Date.now() };
}

export async function confierAnalyseAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = texte(fd, "numero");
  try {
    await confierAnalyse(c, numero, lire(fd, ["laboratoire_id", "reponse_attendue"]));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${page(numero)}?fait=analyse_confiee`);
}

export async function inscrireResultatAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = texte(fd, "numero");
  try {
    await inscrireResultat(c, numero, lire(fd, ["resultat", "conclusion"]), texte(fd, "etape") || undefined);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${page(numero)}?fait=resultat_inscrit`);
}

export async function rendreResultatAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now() };
  const numero = texte(fd, "numero");
  try {
    await rendreResultat(c, numero, texte(fd, "etape") || undefined);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${page(numero)}?fait=resultat_rendu`);
}

// ── Libération d'un lot : l'analyse demandée au laboratoire ────────────

export async function demanderAnalyseLotAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = texte(fd, "numero");
  let analyse: string;
  try {
    analyse = await demanderAnalyseLot(c, numero, lire(fd, ["essais", "echantillons"]));
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath(page(numero));
  return { ok: `Analyse du lot demandée au laboratoire : ${analyse}. Son résultat rendu fera avancer ce dossier.`, n: Date.now() };
}

// ── Portail du laboratoire partenaire ──────────────────────────────────

export async function repondreAnalyseAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = texte(fd, "numero");
  try {
    await repondreAnalyse(c, numero, lire(fd, ["resultat", "conclusion"]));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/mon-espace/analyses/${numero}?fait=repondu`);
}
