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
import {
  classer,
  controlerSuite,
  deciderSuivi,
  notifierDecision,
  preparerCertificat,
  preparerDecision,
  retirerDecision,
  signerDecision,
  transmettreSuite,
  type ContexteDecisions,
} from "@/modules/inspection/decisions";

// Décisions et suites d'une inspection close : chaque geste relit le compte ;
// le module relit l'inspection, la décision et le droit du geste
// (lib/autorisation.ts) sous verrou. Les documents produits partent en PDF
// après la réponse.

const SANS_DROIT = "Vous n'avez pas le droit de faire ce geste : demandez-le à l'administrateur.";
const texte = (fd: FormData, k: string) => String(fd.get(k) ?? "");

async function contexte(): Promise<ContexteDecisions | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "agents") return null;
  const { pays, infos, origine } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), fuseau: infos.fuseau, adresseIp: adresseIp(await headers()), pays, origine };
}

/** Retour à l'écran d'où vient le geste : le parapheur du directeur général, ou Décisions et suites. */
function vers(fd: FormData, fait: string): string {
  const ancre = /^[0-9a-f-]{36}$/.test(texte(fd, "rapport")) ? `#r-${texte(fd, "rapport")}` : "";
  return texte(fd, "retour") === "parapheur" ? `/parapheur?fait=${fait}` : `/inspection/decisions?fait=${fait}${ancre}`;
}

async function geste(fd: FormData, faire: (c: ContexteDecisions) => Promise<{ documents?: string[]; fait?: string } | void>, fait: string): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  let r: { documents?: string[]; fait?: string } | void;
  try {
    r = await faire(c);
  } catch (e) {
    return refus(e, fd);
  }
  if (r?.documents?.length) produireApres(c.pays, r.documents);
  redirect(vers(fd, r?.fait ?? fait));
}

export async function preparerCertificatAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c) => preparerCertificat(c, texte(fd, "rapport"), { perimetre: texte(fd, "perimetre") }), "certificat");
}

export async function preparerDecisionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const suites = fd.getAll("suite").map((x) => {
    const code = String(x);
    return { code, duree_jours: texte(fd, `${code}.duree`), montant: texte(fd, `${code}.montant`) };
  });
  return geste(fd, (c) => preparerDecision(c, texte(fd, "rapport"), { motivation: texte(fd, "motivation"), suites }), "decision");
}

export async function deciderSuiviAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c) => deciderSuivi(c, texte(fd, "rapport"), { suivi_le: texte(fd, "suivi_le") }), "suivi");
}

export async function classerAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c) => classer(c, texte(fd, "rapport"), { motif: texte(fd, "motif") }), "classement");
}

export async function signerDecisionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c) => signerDecision(c, texte(fd, "decision"), { le: texte(fd, "le") }), "signee");
}

export async function notifierDecisionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c) => notifierDecision(c, texte(fd, "decision"), { le: texte(fd, "le"), canal: texte(fd, "canal") }), "notifiee");
}

export async function retirerDecisionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c) => retirerDecision(c, texte(fd, "decision"), { motif: texte(fd, "motif") }), "retiree");
}

export async function transmettreSuiteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c) => transmettreSuite(c, texte(fd, "suite"), { le: texte(fd, "le"), pieces: fd.getAll("piece").map(String) }), "transmise");
}

export async function controlerSuiteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(
    fd,
    async (c) => ({ fait: (await controlerSuite(c, texte(fd, "suite"), { le: texte(fd, "le"), resultat: texte(fd, "resultat"), observation: texte(fd, "observation") })) === "executee" ? "executee" : "non_executee" }),
    "executee",
  );
}
