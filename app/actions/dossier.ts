"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { after } from "next/server";
import { z } from "zod";
import { compteCourant, peutAgirSurEtape, peutAttribuer } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { aujourdhui } from "@/lib/format";
import { configPays, type CodePays } from "@/lib/pays";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import { stockage } from "@/lib/stockage";
import { attribuer, franchir } from "@/modules/circuits/moteur";
import { produireDocument } from "@/modules/documents/documents";
import { annulerDocument, produireALaDemande } from "@/modules/documents/gestes";
import { gotenberg } from "@/modules/documents/gotenberg";
import { ecrireMessage } from "@/modules/dossiers/echanges";
import { ficheLisible } from "@/modules/dossiers/fiche";

// Les gestes sur un dossier. Chaque action relit le compte et passe par
// lib/autorisation.ts ; les droits d'étape s'évaluent sous le verrou du
// dossier (rappel `autoriser` du moteur).

/** Réponse d'un geste : `n` change à chaque réponse ; `texte` rend la saisie (motif, message) après un refus. */
export type EtatAction = { erreur?: string; ok?: string; n?: number; texte?: string };

const SESSION_FINIE = "Votre session a pris fin : reconnectez-vous, puis recommencez.";
const PLUS_POSSIBLE = "Cette action n'est plus possible sur ce dossier : rechargez la page.";

async function contexte() {
  const compte = await compteCourant();
  if (!compte) return null;
  const { pays, infos, origine } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { compte, pays, origine, sql: base(pays), jour: aujourdhui(new Date(), infos.fuseau), ip: adresseIp(await headers()) };
}

/**
 * Produit les PDF après la réponse : le geste n'attend pas Gotenberg. Ce qui
 * échoue ici (service arrêté, délai) reste « en préparation » et la cron
 * (/api/taches) le reprend.
 */
function produireApres(pays: CodePays, ids: string[]) {
  const adresse = configPays(pays).gotenberg;
  if (!ids.length || !adresse) return;
  after(async () => {
    const convertir = gotenberg(adresse);
    for (const id of ids) {
      await produireDocument(base(pays), stockage(pays), convertir, pays, id).catch((e) => console.error("[documents]", e));
    }
  });
}

function enErreur(e: unknown, texte?: string): EtatAction {
  if (e instanceof ErreurMetier) return { erreur: e.message, texte, n: Date.now() };
  if (e instanceof Introuvable) return { erreur: PLUS_POSSIBLE, texte, n: Date.now() };
  throw e;
}

const texte = (max: number) => z.string().trim().max(max);
const schemaGeste = z.object({
  dossier: z.uuid(),
  etape: z.string().min(1).max(60),
  action: z.string().min(1).max(60),
  motif: texte(2000).optional(),
});

export async function agirSurEtape(_: EtatAction, f: FormData): Promise<EtatAction> {
  const ctx = await contexte();
  if (!ctx) return { erreur: SESSION_FINIE, n: Date.now() };
  const p = schemaGeste.safeParse({
    dossier: f.get("dossier"),
    etape: f.get("etape"),
    action: f.get("action"),
    motif: f.get("motif") ?? undefined,
  });
  if (!p.success) return { erreur: PLUS_POSSIBLE, n: Date.now() };
  let documents: string[];
  try {
    ({ documents } = await franchir(ctx.sql, {
      dossierId: p.data.dossier,
      etapeLue: p.data.etape,
      action: p.data.action,
      motif: p.data.motif,
      compteId: ctx.compte.id,
      jour: ctx.jour,
      adresseIp: ctx.ip,
      autoriser: ({ dossier, etape, ouverte }) => peutAgirSurEtape(ctx.compte, dossier, etape, ouverte),
      pays: ctx.pays,
      origine: ctx.origine,
    }));
  } catch (e) {
    return enErreur(e, p.data.motif);
  }
  produireApres(ctx.pays, documents);
  refresh();
  return {
    ok: documents.length
      ? `C'est fait : le dossier passe à l'étape suivante ; ${documents.length > 1 ? "les documents sont" : "le document est"} en cours de production.`
      : "C'est fait : le dossier passe à l'étape suivante.",
    n: Date.now(),
  };
}

const schemaAttribution = z.object({
  dossier: z.uuid(),
  etape: z.string().min(1).max(60),
  a: z.union([z.uuid(), z.literal("")]),
});

export async function attribuerEtape(_: EtatAction, f: FormData): Promise<EtatAction> {
  const ctx = await contexte();
  if (!ctx) return { erreur: SESSION_FINIE, n: Date.now() };
  const p = schemaAttribution.safeParse({ dossier: f.get("dossier"), etape: f.get("etape"), a: f.get("a") ?? "" });
  if (!p.success) return { erreur: PLUS_POSSIBLE, n: Date.now() };
  const a = p.data.a || null;
  try {
    await attribuer(ctx.sql, {
      dossierId: p.data.dossier,
      etapeLue: p.data.etape,
      a,
      compteId: ctx.compte.id,
      jour: ctx.jour,
      adresseIp: ctx.ip,
      autoriser: ({ etape, ouverte }) => peutAttribuer(ctx.compte, etape, ouverte, a),
    });
  } catch (e) {
    return enErreur(e);
  }
  refresh();
  return { ok: a ? "Étape attribuée." : "Étape rendue à l'équipe.", n: Date.now() };
}

const schemaMessage = z.object({ numero: z.string().min(1).max(40), texte: z.string().max(8000) });

export async function envoyerMessage(_: EtatAction, f: FormData): Promise<EtatAction> {
  const ctx = await contexte();
  if (!ctx) return { erreur: SESSION_FINIE, n: Date.now() };
  const p = schemaMessage.safeParse({ numero: f.get("numero"), texte: f.get("texte") });
  if (!p.success) return { erreur: PLUS_POSSIBLE, n: Date.now() };
  try {
    const fiche = await ficheLisible(ctx.sql, ctx.compte, p.data.numero);
    if (!fiche) throw new Introuvable();
    await ecrireMessage(ctx.sql, { fiche, compte: ctx.compte, texte: p.data.texte, jour: ctx.jour, adresseIp: ctx.ip });
  } catch (e) {
    return enErreur(e, p.data.texte);
  }
  refresh();
  return { ok: "Message envoyé ; l'autre partie est prévenue, sans le contenu du message.", n: Date.now() };
}

const schemaProduction = z.object({ numero: z.string().min(1).max(40), modele: z.string().min(1).max(60) });

export async function produireDocumentSurDossier(_: EtatAction, f: FormData): Promise<EtatAction> {
  const ctx = await contexte();
  if (!ctx) return { erreur: SESSION_FINIE, n: Date.now() };
  const p = schemaProduction.safeParse({ numero: f.get("numero"), modele: f.get("modele") });
  if (!p.success) return { erreur: "Choisissez un modèle de document.", n: Date.now() };
  let id: string;
  try {
    ({ id } = await produireALaDemande(
      { sql: ctx.sql, stockage: stockage(ctx.pays), compte: ctx.compte, jour: ctx.jour, adresseIp: ctx.ip, pays: ctx.pays, origine: ctx.origine },
      p.data.numero,
      p.data.modele,
    ));
  } catch (e) {
    return enErreur(e);
  }
  produireApres(ctx.pays, [id]);
  refresh();
  return { ok: "Document demandé : il sera prêt dans quelques secondes.", n: Date.now() };
}

const schemaAnnulation = z.object({ document: z.uuid(), motif: texte(2000) });

export async function annulerDocumentEmis(_: EtatAction, f: FormData): Promise<EtatAction> {
  const ctx = await contexte();
  if (!ctx) return { erreur: SESSION_FINIE, n: Date.now() };
  const p = schemaAnnulation.safeParse({ document: f.get("document"), motif: f.get("motif") ?? "" });
  if (!p.success) return { erreur: PLUS_POSSIBLE, n: Date.now() };
  try {
    await annulerDocument(
      { sql: ctx.sql, stockage: stockage(ctx.pays), compte: ctx.compte, jour: ctx.jour, adresseIp: ctx.ip, pays: ctx.pays, origine: ctx.origine },
      p.data.document,
      p.data.motif,
    );
  } catch (e) {
    return enErreur(e, p.data.motif);
  }
  refresh();
  return { ok: "Document annulé : la page de vérification l'indique désormais.", n: Date.now() };
}
