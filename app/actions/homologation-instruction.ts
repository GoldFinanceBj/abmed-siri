"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { compteCourant } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { aujourdhui } from "@/lib/format";
import { produireApres } from "@/lib/produire-apres";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import {
  affecterExperts,
  declarerInterets,
  enregistrerExamen,
  enregistrerRapport,
  prendreRendezVous,
  receptionnerEchantillons,
  repondreAuxQuestions,
  retirerExpert,
  type ContexteInstruction,
  type Resultat,
} from "@/modules/homologation/instruction";

// Gestes de l'instruction d'une demande d'homologation, appelés par les
// écrans de composants/homologation/instruction*.tsx. Chaque geste relit le
// compte ; le module relit, sous le verrou du dossier, l'étape lue par
// l'écran et le droit du geste (lib/autorisation.ts). Une saisie refusée
// revient avec ses erreurs, champ par champ.

export type RetourGeste = { ok?: string; erreurs?: Record<string, string> };

const SESSION_FINIE = "Votre session a pris fin : reconnectez-vous, puis recommencez.";
const PLUS_POSSIBLE = "Ce geste n'est plus possible sur ce dossier : rechargez la page.";
const NUMERO = /^[A-Z]{2,10}-\d{4}-\d{5,}$/;
const CODE = /^[a-z0-9_]{1,60}$/;

async function contexte(): Promise<ContexteInstruction | null> {
  const compte = await compteCourant();
  if (!compte) return null;
  const { pays, infos, origine } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), adresseIp: adresseIp(await headers()), pays, origine };
}

function lire(contenu: unknown): unknown {
  if (typeof contenu !== "string" || contenu.length > 200_000) return null;
  try {
    return JSON.parse(contenu);
  } catch {
    return null;
  }
}

async function geste<T extends object>(
  numero: unknown,
  f: (c: ContexteInstruction, numero: string) => Promise<Resultat<T>>,
  ok: (r: T) => string,
): Promise<RetourGeste> {
  const c = await contexte();
  if (!c) return { erreurs: { _: SESSION_FINIE } };
  if (typeof numero !== "string" || !NUMERO.test(numero)) return { erreurs: { _: PLUS_POSSIBLE } };
  let r: Resultat<T>;
  try {
    r = await f(c, numero);
  } catch (e) {
    if (e instanceof ErreurMetier) return { erreurs: { _: e.message } };
    if (e instanceof Introuvable) return { erreurs: { _: PLUS_POSSIBLE } };
    throw e;
  }
  if (!r.ok) return { erreurs: r.erreurs };
  if (c.pays) produireApres(c.pays, r.documents);
  refresh();
  return { ok: ok(r) };
}

const etape = (x: unknown) => (typeof x === "string" && CODE.test(x) ? x : "");

/** Examen de complétude ou évaluation administrative : brouillon, ou conclusion. */
export async function examenAction(numero: string, etapeLue: string, contenu: string, conclure: boolean): Promise<RetourGeste> {
  return geste(
    numero,
    (c, n) => enregistrerExamen(c, n, etape(etapeLue), lire(contenu), conclure === true),
    (r) =>
      r.conclusion === null
        ? "Brouillon enregistré : rien n'est encore envoyé au demandeur."
        : r.conclusion === "conforme"
          ? "C'est fait : le dossier passe à l'étape suivante."
          : r.conclusion === "questions"
            ? "Questions envoyées au demandeur : l'horloge est arrêtée jusqu'à sa réponse."
            : "Rejet prononcé : le demandeur en est informé.",
  );
}

export async function repondreAction(numero: string, etapeLue: string, reponse: string): Promise<RetourGeste> {
  return geste(numero, (c, n) => repondreAuxQuestions(c, n, etape(etapeLue), { reponse }), () => "Réponse transmise : l'agence reprend l'examen.");
}

export async function rendezVousAction(numero: string, etapeLue: string, rendezVous: string, lots: string): Promise<RetourGeste> {
  return geste(numero, (c, n) => prendreRendezVous(c, n, etape(etapeLue), { rendez_vous: rendezVous, lots }), () => "Rendez-vous confirmé : apportez les échantillons ce jour-là.");
}

export async function receptionAction(numero: string, etapeLue: string, contenu: string): Promise<RetourGeste> {
  return geste(
    numero,
    (c, n) => receptionnerEchantillons(c, n, etape(etapeLue), lire(contenu)),
    (r) => (r.conforme ? "Échantillons enregistrés : le dossier passe à l'évaluation administrative." : "Échantillons refusés : le demandeur reprend rendez-vous."),
  );
}

export async function affectationAction(numero: string, etapeLue: string, experts: string[]): Promise<RetourGeste> {
  return geste(numero, (c, n) => affecterExperts(c, n, etape(etapeLue), { experts }), () => "Experts désignés et prévenus.");
}

export async function declarationAction(numero: string, lien: boolean, declaration: string): Promise<RetourGeste> {
  return geste(
    numero,
    (c, n) => declarerInterets(c, n, { lien: lien === true, declaration }),
    (r) => (r.recuse ? "Lien d'intérêts déclaré : vous êtes déchargé de ce dossier." : "Déclaration signée : le rapport vous est ouvert."),
  );
}

export async function rapportAction(numero: string, contenu: string, transmettre: boolean): Promise<RetourGeste> {
  return geste(
    numero,
    (c, n) => enregistrerRapport(c, n, lire(contenu), transmettre === true),
    () => (transmettre ? "Rapport signé et transmis à l'agence." : "Brouillon du rapport enregistré."),
  );
}

export async function retraitAction(numero: string, expertise: string, motif: string): Promise<RetourGeste> {
  return geste(
    numero,
    (c, n) => retirerExpert(c, n, typeof expertise === "string" && /^[0-9a-f-]{36}$/.test(expertise) ? expertise : "00000000-0000-0000-0000-000000000000", typeof motif === "string" ? motif : ""),
    () => "Expert retiré : il ne voit plus le dossier.",
  );
}
