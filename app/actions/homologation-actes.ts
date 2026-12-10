"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { RetourGeste } from "@/app/actions/homologation-instruction";
import { compteCourant } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { aujourdhui } from "@/lib/format";
import { produireApres } from "@/lib/produire-apres";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import { preparerActe, publierActe, renvoyerActe, signerActe, type ContexteActes } from "@/modules/homologation/actes";
import type { Resultat } from "@/modules/homologation/instruction";

// Gestes des actes de l'homologation : préparer l'acte depuis le dossier,
// le signer (ou le renvoyer au rédacteur), le notifier et le publier. Appelés
// par la fiche du dossier (composants/homologation/actes-gestes.tsx) et, pour
// la signature, par le parapheur. Le module relit l'étape et les droits sous
// le verrou du dossier.

const SESSION_FINIE = "Votre session a pris fin : reconnectez-vous, puis recommencez.";
const PLUS_POSSIBLE = "Ce geste n'est plus possible sur ce dossier : rechargez la page.";
const NUMERO = /^[A-Z]{2,10}-\d{4}-\d{5,}$/;
const CODE = /^[a-z0-9_]{1,60}$/;

async function contexte(): Promise<ContexteActes | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "agents") return null;
  const { pays, infos, origine } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), adresseIp: adresseIp(await headers()), pays, origine };
}

const etape = (x: unknown) => (typeof x === "string" && CODE.test(x) ? x : "");

async function geste(numero: unknown, f: (c: ContexteActes, numero: string) => Promise<Resultat<object>>, ok: string): Promise<RetourGeste> {
  const c = await contexte();
  if (!c) return { erreurs: { _: SESSION_FINIE } };
  if (typeof numero !== "string" || !NUMERO.test(numero)) return { erreurs: { _: PLUS_POSSIBLE } };
  let r: Resultat<object>;
  try {
    r = await f(c, numero);
  } catch (e) {
    if (e instanceof ErreurMetier) return { erreurs: { _: e.message } };
    if (e instanceof Introuvable) return { erreurs: { _: PLUS_POSSIBLE } };
    throw e;
  }
  if (!r.ok) return { erreurs: r.erreurs };
  produireApres(c.pays, r.documents);
  refresh();
  return { ok };
}

export async function preparerActeAction(numero: string, etapeLue: string, saisie: { observations: string; nature_variation: string | null; prix: string | null; duree_mois?: string | null }): Promise<RetourGeste> {
  const s = typeof saisie === "object" && saisie ? saisie : { observations: "", nature_variation: null, prix: null, duree_mois: null };
  return geste(
    numero,
    (c, n) =>
      preparerActe(c, n, etape(etapeLue), {
        observations: typeof s.observations === "string" ? s.observations : "",
        nature_variation: typeof s.nature_variation === "string" && s.nature_variation ? s.nature_variation : null,
        prix: typeof s.prix === "string" && s.prix.trim() ? s.prix.replace(/[\s  ]/g, "") : null,
        duree_mois: typeof s.duree_mois === "string" && s.duree_mois.trim() ? s.duree_mois.trim() : null,
      }),
    "Acte préparé : il est au parapheur du signataire. Le PDF sera prêt dans un instant.",
  );
}

export async function signerActeAction(numero: string, etapeLue: string, le: string): Promise<RetourGeste> {
  return geste(numero, (c, n) => signerActe(c, n, etape(etapeLue), { le }), "Signature inscrite : l'acte a pris effet. Il reste à le notifier au titulaire et à le publier.");
}

export async function renvoyerActeAction(numero: string, etapeLue: string, motif: string): Promise<RetourGeste> {
  return geste(numero, (c, n) => renvoyerActe(c, n, etape(etapeLue), { motif }), "Acte renvoyé au rédacteur, avec votre motif : le document est annulé.");
}

export async function publierActeAction(numero: string, etapeLue: string, le: string): Promise<RetourGeste> {
  return geste(numero, (c, n) => publierActe(c, n, etape(etapeLue), { le }), "Acte notifié au titulaire, autorisation inscrite au répertoire public.");
}

/** Signature depuis le parapheur (formulaire) : retour au parapheur. */
export async function signerActeParapheurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SESSION_FINIE, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = String(fd.get("dossier") ?? "");
  if (!NUMERO.test(numero)) return { erreur: PLUS_POSSIBLE, n: Date.now(), valeurs: valeursSaisies(fd) };
  let r: Resultat;
  try {
    r = await signerActe(c, numero, etape(fd.get("etape")), { le: String(fd.get("le") ?? "") });
  } catch (e) {
    return refus(e, fd);
  }
  if (!r.ok) return { erreur: Object.values(r.erreurs)[0] ?? PLUS_POSSIBLE, n: Date.now(), valeurs: valeursSaisies(fd) };
  produireApres(c.pays, r.documents);
  redirect("/parapheur?fait=acte_signe");
}
