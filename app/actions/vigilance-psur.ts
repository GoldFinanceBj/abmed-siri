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
import { stockage } from "@/lib/stockage";
import {
  conclurePsur,
  demanderComplementsPsur,
  deposerPsur,
  designerEvaluateurPsur,
  enregistrerPsur,
  ouvrirSignalDuPsur,
  repondrePsur,
  reprendrePsur,
  transmettrePsur,
  type ContextePsur,
} from "@/modules/vigilance/psur";
import { lienPsur, lienPsurPortail, numeroPsurDeSaisie } from "@/modules/vigilance/psur-regles";
import { lienSignal } from "@/modules/vigilance/signaux-regles";

// Rapports périodiques (0033) : chaque geste relit le compte ; le module
// relit le rapport sous verrou et le droit du geste (lib/autorisation.ts).

const SANS_DROIT = "Vous n'avez pas le droit de faire ce geste : demandez-le à l'administrateur.";
const HORS_SESSION = "Votre session a expiré : reconnectez-vous à votre espace.";
const texte = (fd: FormData, k: string) => String(fd.get(k) ?? "");

async function contexte(espace: "agents" | "usagers"): Promise<ContextePsur | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== espace) return null;
  const { pays, infos } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), stockage: stockage(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), adresseIp: adresseIp(await headers()) };
}

const periode = (fd: FormData) => ({
  periode_debut: texte(fd, "periode_debut"),
  periode_fin: texte(fd, "periode_fin"),
});
const resume = (fd: FormData) => ({
  exposition: texte(fd, "exposition"),
  securite: texte(fd, "securite"),
  conclusion: texte(fd, "conclusion"),
  pages: texte(fd, "pages"),
});

/** La vigilance enregistre un rapport reçu hors plateforme, puis y dépose le fichier. */
export async function enregistrerPsurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("agents");
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  let numero: string;
  try {
    ({ numero } = await enregistrerPsur(c, {
      autorisation: texte(fd, "autorisation"),
      ...periode(fd),
      recu_le: texte(fd, "recu_le"),
      canal: texte(fd, "canal"),
      ...resume(fd),
    }));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${lienPsur(numero)}?fait=enregistre`);
}

/** Le titulaire dépose un rapport au portail, puis son fichier. */
export async function deposerPsurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("usagers");
  if (!c) return { erreur: HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  let numero: string;
  try {
    ({ numero } = await deposerPsur(c, { autorisation: texte(fd, "autorisation"), ...periode(fd), ...resume(fd) }));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${lienPsurPortail(numero)}?fait=depose`);
}

/** L'homologation transmet le dernier PSUR d'un renouvellement à la vigilance. */
export async function transmettrePsurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("agents");
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  const dossier = texte(fd, "dossier");
  try {
    await transmettrePsur(c, dossier, {
      piece: texte(fd, "piece"),
      ...periode(fd),
      repondre_avant: texte(fd, "repondre_avant"),
      question: texte(fd, "question"),
    });
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/dossiers/${encodeURIComponent(dossier)}?fait=psur`);
}

/** Un geste sur un rapport, puis retour à sa fiche (vigilance ou portail). */
async function geste(
  fd: FormData,
  espace: "agents" | "usagers",
  faire: (c: ContextePsur, slug: string) => Promise<unknown>,
  fait: string,
): Promise<EtatForm> {
  const c = await contexte(espace);
  if (!c) return { erreur: espace === "agents" ? SANS_DROIT : HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = numeroPsurDeSaisie(texte(fd, "rapport"));
  if (!numero) return refus(new Introuvable(), fd);
  try {
    await faire(c, numero);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${espace === "agents" ? lienPsur(numero) : lienPsurPortail(numero)}?fait=${fait}`);
}

export async function designerEvaluateurPsurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, "agents", (c, s) => designerEvaluateurPsur(c, s, { evaluateur: texte(fd, "evaluateur") }), "evaluateur");
}

export async function conclurePsurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, "agents", (c, s) => conclurePsur(c, s, { decision: texte(fd, "decision"), commentaire: texte(fd, "commentaire") }), "evalue");
}

export async function signalPsurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("agents");
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = numeroPsurDeSaisie(texte(fd, "rapport"));
  if (!numero) return refus(new Introuvable(), fd);
  let signal: string;
  try {
    ({ signal } = await ouvrirSignalDuPsur(c, numero, { effet: texte(fd, "effet"), commentaire: texte(fd, "commentaire"), pilote: texte(fd, "pilote") }));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${lienSignal(signal)}?fait=ouvert`);
}

export async function complementsPsurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, "agents", (c, s) => demanderComplementsPsur(c, s, { demande: texte(fd, "demande"), repondre_avant: texte(fd, "repondre_avant") }), "complements");
}

export async function reprendrePsurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, "agents", (c, s) => reprendrePsur(c, s, { reponse: texte(fd, "reponse") }), "reprise");
}

export async function repondrePsurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, "usagers", (c, s) => repondrePsur(c, s, { reponse: texte(fd, "reponse") }), "reponse");
}
