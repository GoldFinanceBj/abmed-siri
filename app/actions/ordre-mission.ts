"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { compteCourant } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { aujourdhui } from "@/lib/format";
import { produireApres } from "@/lib/produire-apres";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import { genererOrdreMission, retirerOrdreMission, signerOrdreMission, type ContexteOrdre } from "@/modules/inspection/ordre-mission";
import { referenceDeSlug, slugMission } from "@/modules/inspection/programmation";

// Ordre de mission : chaque geste relit le compte ; le module relit la
// mission, l'ordre et le droit du geste (lib/autorisation.ts) sous verrou.
// Le PDF part après la réponse.

const SANS_DROIT = "Vous n'avez pas le droit de faire ce geste : demandez-le à l'administrateur.";
const texte = (fd: FormData, k: string) => String(fd.get(k) ?? "");

async function contexte(): Promise<ContexteOrdre | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "agents") return null;
  const { pays, infos, origine } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), fuseau: infos.fuseau, adresseIp: adresseIp(await headers()), pays, origine };
}

/** Retour au parapheur, ou à la fiche de la mission (section Préparation). */
function vers(fd: FormData, fait: string): string {
  if (texte(fd, "retour") === "parapheur") return `/parapheur?fait=${fait}`;
  const reference = texte(fd, "reference");
  return referenceDeSlug(slugMission(reference)) === reference ? `/inspection/missions/${slugMission(reference)}?fait=${fait}#ordre` : "/inspection/missions";
}

async function geste(fd: FormData, faire: (c: ContexteOrdre) => Promise<{ documents?: string[] } | void>, fait: string): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  let r: { documents?: string[] } | void;
  try {
    r = await faire(c);
  } catch (e) {
    return refus(e, fd);
  }
  if (r?.documents?.length) produireApres(c.pays, r.documents);
  redirect(vers(fd, fait));
}

export async function genererOrdreMissionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c) => genererOrdreMission(c, texte(fd, "reference")), "ordre_genere");
}

export async function signerOrdreMissionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c) => signerOrdreMission(c, texte(fd, "ordre"), { le: texte(fd, "le") }), "ordre_signe");
}

export async function retirerOrdreMissionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c) => retirerOrdreMission(c, texte(fd, "ordre"), { motif: texte(fd, "motif") }), "ordre_retire");
}
