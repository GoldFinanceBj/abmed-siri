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
import type { ContexteVigilance } from "@/modules/vigilance/cas";
import { numeroDeSaisie, slugCas } from "@/modules/vigilance/cas-regles";
import {
  annulerMesure,
  cloreSignal,
  constaterMesure,
  deciderMesure,
  designerPilote,
  detacherCas,
  mettreAJourConstat,
  ouvrirSignal,
  rattacherCas,
  rattacherCasASignal,
  reprendreSignal,
  retirerSaisineSignal,
  saisirInstanceSignal,
  surveillerSignal,
  validerSignal,
} from "@/modules/vigilance/signaux";
import { lienSignal, numeroSignalDeSaisie } from "@/modules/vigilance/signaux-regles";

// Signaux et mesures (0032) : chaque geste relit le compte ; le module relit
// le signal sous verrou et le droit du geste (lib/autorisation.ts).

const SANS_DROIT = "Vous n'avez pas le droit de faire ce geste : demandez-le à l'administrateur.";
const texte = (fd: FormData, k: string) => String(fd.get(k) ?? "");

async function contexte(): Promise<ContexteVigilance | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "agents") return null;
  const { pays, infos } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), adresseIp: adresseIp(await headers()) };
}

/** Numéros de cas saisis à la suite : virgules, points-virgules, espaces ou retours à la ligne. */
const listeDeCas = (s: string) =>
  s
    .split(/[,;\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);

export async function ouvrirSignalAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  let numero: string;
  try {
    ({ numero } = await ouvrirSignal(c, {
      produit: texte(fd, "produit"),
      effet: texte(fd, "effet"),
      titre: texte(fd, "titre"),
      code_meddra: texte(fd, "code_meddra"),
      origine: texte(fd, "origine"),
      precision_origine: texte(fd, "precision_origine"),
      constat: texte(fd, "constat"),
      cas: listeDeCas(texte(fd, "cas")),
      pilote: texte(fd, "pilote"),
    }));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${lienSignal(numero)}?fait=ouvert`);
}

/** Un geste sur un signal, puis retour à sa fiche avec le message du geste fait. */
async function geste(fd: FormData, faire: (c: ContexteVigilance, slug: string) => Promise<unknown>, fait: string): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = numeroSignalDeSaisie(texte(fd, "signal"));
  if (!numero) return refus(new Introuvable(), fd);
  try {
    await faire(c, numero);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${lienSignal(numero)}?fait=${fait}`);
}

export async function designerPiloteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => designerPilote(c, s, { pilote: texte(fd, "pilote") }), "pilote");
}

export async function validerSignalAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => validerSignal(c, s, { constat: texte(fd, "constat") }), "valide");
}

export async function constatSignalAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => mettreAJourConstat(c, s, { constat: texte(fd, "constat") }), "constat");
}

export async function surveillerSignalAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => surveillerSignal(c, s, { revoir_le: texte(fd, "revoir_le"), motif: texte(fd, "motif") }), "surveillance");
}

export async function reprendreSignalAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => reprendreSignal(c, s, { motif: texte(fd, "motif") }), "reprise");
}

export async function saisirInstanceSignalAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => saisirInstanceSignal(c, s, { instance: texte(fd, "instance"), question: texte(fd, "question") }), "saisine");
}

export async function retirerSaisineSignalAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => retirerSaisineSignal(c, s, { motif: texte(fd, "motif") }), "saisine_retiree");
}

export async function deciderMesureAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(
    fd,
    (c, s) => deciderMesure(c, s, { type: texte(fd, "type"), autorisation: texte(fd, "autorisation"), description: texte(fd, "description"), echeance: texte(fd, "echeance") }),
    "mesure",
  );
}

export async function constaterMesureAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => constaterMesure(c, s, texte(fd, "mesure"), { bilan: texte(fd, "bilan") }), "mesure_appliquee");
}

export async function annulerMesureAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => annulerMesure(c, s, texte(fd, "mesure"), { motif: texte(fd, "motif") }), "mesure_annulee");
}

export async function rattacherCasSignalAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => rattacherCas(c, s, { cas: texte(fd, "cas") }), "rattache");
}

export async function detacherCasSignalAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => detacherCas(c, s, { cas: texte(fd, "cas"), motif: texte(fd, "motif") }), "detache");
}

export async function cloreSignalAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => cloreSignal(c, s, { conclusion: texte(fd, "conclusion"), motif: texte(fd, "motif") }), "clos");
}

/** Depuis la fiche d'un cas : le rattacher à un signal ouvert, puis retour au cas. */
export async function rattacherCasASignalAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = numeroDeSaisie(texte(fd, "cas"));
  if (!numero) return refus(new Introuvable(), fd);
  try {
    await rattacherCasASignal(c, slugCas(numero), { signal: texte(fd, "signal") });
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/vigilance/cas/${slugCas(numero)}?fait=signal`);
}
