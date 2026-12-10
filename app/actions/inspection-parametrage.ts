"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { compteCourant, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { ErreurMetier } from "@/lib/erreurs";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import { abandonnerBrouillon, enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/inspection/parametrage";
import type { Auteur } from "@/modules/referentiels/saisie";

// Réglages de l'inspection : droit parametrage.inspection, relu à chaque geste.
// Toute modification porte sur le brouillon ; seule la publication change la
// version en vigueur.

const SANS_DROIT = "Vous n'avez pas le droit de modifier les réglages de l'inspection : demandez-le à l'administrateur.";
const PAGE = "/parametrage/inspection";

async function contexte(): Promise<{ sql: ReturnType<typeof base>; qui: Auteur } | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "agents" || !peut(compte, "parametrage.inspection")) return null;
  const { pays } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), qui: { compteId: compte.id, adresseIp: adresseIp(await headers()) } };
}

const sansDroit = (fd: FormData): EtatForm => ({ erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) });
const numero = (fd: FormData) => Number(fd.get("numero") ?? 0);

export async function ouvrirBrouillonInspectionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  try {
    await ouvrirBrouillon(c.sql, c.qui);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${PAGE}?fait=brouillon`);
}

/** Enregistre le brouillon modifié à l'écran (appelé directement par l'éditeur). */
export async function enregistrerBrouillonInspectionAction(numeroLu: number, contenu: string): Promise<{ erreur?: string }> {
  const c = await contexte();
  if (!c) return { erreur: SANS_DROIT };
  if (typeof contenu !== "string" || contenu.length > 1_000_000) return { erreur: "Réglages trop volumineux." };
  let brut: unknown;
  try {
    brut = JSON.parse(contenu);
  } catch {
    return { erreur: "Réglages illisibles : rechargez la page." };
  }
  try {
    await enregistrerBrouillon(c.sql, Number(numeroLu), brut);
  } catch (e) {
    if (e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  return {};
}

export async function abandonnerBrouillonInspectionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  try {
    await abandonnerBrouillon(c.sql, c.qui, numero(fd));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${PAGE}?fait=abandon`);
}

export async function publierBrouillonInspectionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  let n: number;
  try {
    n = await publierBrouillon(c.sql, c.qui, numero(fd));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${PAGE}?fait=publie&n=${n}`);
}
