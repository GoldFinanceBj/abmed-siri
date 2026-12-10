"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { compteCourant } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import type { Contexte } from "@/modules/demarches/demarches";
import { detacherEig, gesteEssai, rattacherEig } from "@/modules/demarches/essais";
import { CODES_GESTES_ESSAI, GESTES_ESSAI, type GesteEssai } from "@/modules/demarches/essais-regles";

// Registre des essais cliniques (lot 6, #6d) : gestes du registre et
// événements indésirables graves, depuis le dossier de l'essai. Le module
// relit le droit (essais.registre) et l'état de l'essai sous verrou.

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
const estGeste = (x: string): x is GesteEssai => (CODES_GESTES_ESSAI as string[]).includes(x);

export async function gesteEssaiAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const geste = texte(fd, "geste");
  if (!estGeste(geste)) return { erreur: "Geste inconnu : rechargez la page.", n: Date.now() };
  try {
    await gesteEssai(c, texte(fd, "essai"), geste, { le: texte(fd, "le"), motif: texte(fd, "motif") });
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath(page(texte(fd, "numero")));
  return { ok: `${GESTES_ESSAI[geste].libelle} : inscrit au registre, le promoteur est prévenu.`, n: Date.now() };
}

export async function rattacherEigAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  let cas: string;
  try {
    cas = await rattacherEig(c, texte(fd, "essai"), { cas: texte(fd, "cas") });
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath(page(texte(fd, "numero")));
  return { ok: `Cas ${cas} rattaché à l'essai.`, n: Date.now() };
}

export async function detacherEigAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  try {
    await detacherEig(c, texte(fd, "eig"), { motif: texte(fd, "motif") });
  } catch (e) {
    return refus(e, fd);
  }
  revalidatePath(page(texte(fd, "numero")));
  return { ok: "Cas détaché ; le rattachement reste lisible avec son motif.", n: Date.now() };
}
