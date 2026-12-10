"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { compteCourant } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import {
  ajouterInformation,
  cloreCas,
  completerDepuisPortail,
  declarerDepuisPortail,
  demanderComplement,
  deposerDeclarationPublique,
  designerEvaluateur,
  enregistrerCas,
  evaluerCas,
  fusionnerCas,
  prendreCas,
  suiviCas,
  trierCas,
  type ContexteVigilance,
} from "@/modules/vigilance/cas";
import { annulerInvestigation, designerEnqueteur, ouvrirInvestigation, rendreInvestigation, retirerSaisine, saisirComite } from "@/modules/vigilance/comites";
import { numeroDeSaisie, slugCas, type EtatCas } from "@/modules/vigilance/cas-regles";

// Vigilance : la déclaration et le suivi publics (sans compte), la saisie et
// les gestes des agents, la déclaration du titulaire depuis son portail.
// Chaque geste relit le compte ; le module relit le cas sous verrou et le
// droit du geste (lib/autorisation.ts). Les contenus structurés (patient,
// produits, effets ; évaluation) arrivent en JSON, relus par leurs schémas.

const SANS_DROIT = "Vous n'avez pas le droit de faire ce geste : demandez-le à l'administrateur.";
const texte = (fd: FormData, k: string) => String(fd.get(k) ?? "");

function json(fd: FormData, k: string): unknown {
  const x = fd.get(k);
  if (typeof x !== "string" || x.length > 200_000) return null;
  try {
    return JSON.parse(x);
  } catch {
    return null;
  }
}

// ─── Public ───────────────────────────────────────────────────────────────

const CHAMPS_PUBLICS = ["declarant", "nature", "produit", "lot", "effet", "debut", "sexe", "age", "unite_age", "lieu", "declarant_nom", "declarant_contact", "site_web"] as const;

/** En cas de succès, le numéro et le code de suivi, montrés une seule fois. */
export type EtatDeclaration = EtatForm & { numero?: string; code?: string };

export async function deposerDeclarationAction(_: EtatDeclaration, fd: FormData): Promise<EtatDeclaration> {
  const { pays, infos } = await paysCourant();
  try {
    const brut = { ...Object.fromEntries(CHAMPS_PUBLICS.map((k) => [k, texte(fd, k)])), criteres: fd.getAll("criteres").map(String) };
    const r = await deposerDeclarationPublique(base(pays), brut, { jour: aujourdhui(new Date(), infos.fuseau), adresseIp: adresseIp(await headers()) });
    return { n: Date.now(), ...r };
  } catch (e) {
    return refus(e, fd);
  }
}

export type EtatSuiviCas = { n: number; numero?: string; recuLe?: string; etat?: EtatCas; introuvable?: boolean };

/** Le code part en POST : il n'entre ni dans l'adresse ni dans l'historique. */
export async function suivreDeclarationAction(_: EtatSuiviCas, fd: FormData): Promise<EtatSuiviCas> {
  const { pays } = await paysCourant();
  const r = await suiviCas(base(pays), texte(fd, "numero"), texte(fd, "code"));
  return r ? { n: Date.now(), numero: r.numero, recuLe: r.recuLe.toISOString(), etat: r.etat } : { n: Date.now(), introuvable: true };
}

// ─── Agents et portail ────────────────────────────────────────────────────

async function contexte(espace: "agents" | "usagers"): Promise<ContexteVigilance | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== espace) return null;
  const { pays, infos } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), adresseIp: adresseIp(await headers()) };
}

/** Un agent saisit un cas reçu par courrier, courriel, téléphone, sur place ou sur fiche. */
export async function enregistrerCasAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("agents");
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  let numero: string;
  try {
    ({ numero } = await enregistrerCas(c, {
      canal: texte(fd, "canal"),
      declarant: texte(fd, "declarant"),
      nature: texte(fd, "nature"),
      declarant_nom: texte(fd, "declarant_nom"),
      declarant_contact: texte(fd, "declarant_contact"),
      contenu: json(fd, "contenu"),
    }));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/vigilance/cas/${slugCas(numero)}?fait=enregistre`);
}

/** Un geste sur un cas, puis retour à sa fiche avec le message du geste fait. */
async function geste(fd: FormData, faire: (c: ContexteVigilance, slug: string) => Promise<unknown>, fait: string): Promise<EtatForm> {
  const c = await contexte("agents");
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = numeroDeSaisie(texte(fd, "cas"));
  if (!numero) return refus(new Introuvable(), fd);
  try {
    await faire(c, slugCas(numero));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/vigilance/cas/${slugCas(numero)}?fait=${fait}`);
}

export async function trierCasAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const decision = texte(fd, "decision");
  return geste(
    fd,
    (c, s) => trierCas(c, s, { decision, nature: texte(fd, "nature"), grave: texte(fd, "grave"), evaluateur: texte(fd, "evaluateur"), motif: texte(fd, "motif") }),
    decision === "valide" ? "trie" : decision === "complement" ? "complement" : "non_retenu",
  );
}

export async function designerEvaluateurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => designerEvaluateur(c, s, { evaluateur: texte(fd, "evaluateur") }), "designation");
}

export async function prendreCasAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => prendreCas(c, s), "pris");
}

export async function demanderComplementAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => demanderComplement(c, s, { motif: texte(fd, "motif") }), "complement");
}

export async function ajouterInformationAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => ajouterInformation(c, s, json(fd, "contenu")), "version");
}

export async function fusionnerCasAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => fusionnerCas(c, s, { principal: texte(fd, "principal"), motif: texte(fd, "motif") }), "fusionne");
}

export async function evaluerCasAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => evaluerCas(c, s, json(fd, "evaluation")), "evalue");
}

export async function cloreCasAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => cloreCas(c, s), "clos");
}

// ─── MAPI et comités (0031) ───────────────────────────────────────────────

export async function ouvrirInvestigationAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => ouvrirInvestigation(c, s, { enqueteur: texte(fd, "enqueteur"), consignes: texte(fd, "consignes") }), "investigation");
}

export async function designerEnqueteurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => designerEnqueteur(c, s, { enqueteur: texte(fd, "enqueteur") }), "enqueteur");
}

export async function rendreInvestigationAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => rendreInvestigation(c, s, json(fd, "rapport")), "investigation_rendue");
}

export async function annulerInvestigationAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => annulerInvestigation(c, s, { motif: texte(fd, "motif") }), "investigation_annulee");
}

export async function saisirComiteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => saisirComite(c, s, { instance: texte(fd, "instance"), question: texte(fd, "question") }), "saisine");
}

export async function retirerSaisineAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => retirerSaisine(c, s, { motif: texte(fd, "motif") }), "saisine_retiree");
}

// ─── Portail du titulaire ─────────────────────────────────────────────────

const PORTAIL = "Connectez-vous à votre espace pour déclarer un cas.";

export async function declarerDepuisPortailAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("usagers");
  if (!c) return { erreur: PORTAIL, n: Date.now(), valeurs: valeursSaisies(fd) };
  let numero: string;
  try {
    ({ numero } = await declarerDepuisPortail(c, texte(fd, "organisation"), { nature: texte(fd, "nature"), contenu: json(fd, "contenu") }));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/mon-espace/vigilance/${slugCas(numero)}?fait=declare`);
}

export async function completerDepuisPortailAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("usagers");
  if (!c) return { erreur: PORTAIL, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = numeroDeSaisie(texte(fd, "cas"));
  if (!numero) return refus(new Introuvable(), fd);
  try {
    await completerDepuisPortail(c, slugCas(numero), json(fd, "contenu"));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/mon-espace/vigilance/${slugCas(numero)}?fait=complete`);
}
