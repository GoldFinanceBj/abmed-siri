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
  coterSignalement,
  deposerSignalementPublic,
  designerInstructeur,
  direRecevabilite,
  enregistrerSignalement,
  rattacherEtablissement,
  rattacherMission,
  suiviSignalement,
  transmettreResultats,
  type ContexteSignalements,
} from "@/modules/inspection/signalements";
import { numeroDeSaisie, slugSignalement, type EtatSignalement } from "@/modules/inspection/signalements-regles";
import { normaliserCode } from "@/modules/documents/gabarit";

// Signalements : le dépôt et le suivi publics (sans compte), les gestes de
// l'instruction. Chaque geste relit le compte ; le module relit le
// signalement sous verrou et le droit du geste (lib/autorisation.ts).

const SANS_DROIT = "Vous n'avez pas le droit de faire ce geste : demandez-le à l'administrateur.";
const texte = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const saisie = (fd: FormData, champs: readonly string[]) => Object.fromEntries(champs.map((k) => [k, texte(fd, k)]));

const CHAMPS = ["origine", "objet", "lieu", "commune", "produit", "faits_le", "description", "signalant_nom", "signalant_contact"] as const;

/** État du formulaire public : en cas de succès, le numéro et le code de suivi, montrés une seule fois. */
export type EtatDepot = EtatForm & { numero?: string; code?: string };

export async function deposerSignalementAction(_: EtatDepot, fd: FormData): Promise<EtatDepot> {
  const { pays, infos } = await paysCourant();
  try {
    const r = await deposerSignalementPublic(base(pays), saisie(fd, [...CHAMPS, "site_web"]), {
      jour: aujourdhui(new Date(), infos.fuseau),
      adresseIp: adresseIp(await headers()),
    });
    return { n: Date.now(), ...r };
  } catch (e) {
    return refus(e, fd);
  }
}

async function contexte(): Promise<ContexteSignalements | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "agents") return null;
  const { pays, infos } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), fuseau: infos.fuseau, adresseIp: adresseIp(await headers()) };
}

export async function enregistrerSignalementAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  let numero: string;
  try {
    ({ numero } = await enregistrerSignalement(c, saisie(fd, [...CHAMPS, "canal", "etablissement"])));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/inspection/signalements/${slugSignalement(numero)}?fait=enregistre`);
}

/** Un geste sur un signalement, puis retour à sa fiche avec le message du geste fait. */
async function geste(fd: FormData, faire: (c: ContexteSignalements, slug: string) => Promise<void>, fait: string): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = numeroDeSaisie(texte(fd, "signalement"));
  if (!numero) return refus(new Introuvable(), fd);
  try {
    await faire(c, slugSignalement(numero));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/inspection/signalements/${slugSignalement(numero)}?fait=${fait}`);
}

export async function designerInstructeurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => designerInstructeur(c, s, { inspecteur: texte(fd, "inspecteur") }), "designation");
}

export async function direRecevabiliteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const decision = texte(fd, "decision");
  return geste(fd, (c, s) => direRecevabilite(c, s, { decision, motif: texte(fd, "motif") }), decision === "non_recevable" ? "classe" : "recevable");
}

export async function rattacherEtablissementAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => rattacherEtablissement(c, s, { etablissement: texte(fd, "etablissement") }), "etablissement");
}

export async function coterSignalementAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => coterSignalement(c, s, { risque: texte(fd, "risque"), qualification: texte(fd, "qualification") }), "cote");
}

export async function rattacherMissionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => rattacherMission(c, s, { mission: texte(fd, "mission") }), "mission");
}

export async function transmettreResultatsAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => transmettreResultats(c, s, { direction: texte(fd, "direction"), resultats: texte(fd, "resultats") }), "transmis");
}

/** État de la page de suivi : l'état en clair, ou rien si le numéro et le code ne vont pas ensemble. */
export type EtatSuivi = { n: number; numero?: string; recuLe?: string; etat?: EtatSignalement; introuvable?: boolean };

export async function suivreSignalementAction(_: EtatSuivi, fd: FormData): Promise<EtatSuivi> {
  const { pays } = await paysCourant();
  const numero = numeroDeSaisie(texte(fd, "numero"));
  const code = normaliserCode(texte(fd, "code"));
  const r = numero && code ? await suiviSignalement(base(pays), numero, code) : null;
  return r ? { n: Date.now(), numero: r.numero, recuLe: r.recuLe.toISOString(), etat: r.etat } : { n: Date.now(), introuvable: true };
}
