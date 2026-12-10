"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { compteCourant, peutGererInstances } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { DISPARU, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { aujourdhui } from "@/lib/format";
import { produireApres } from "@/lib/produire-apres";
import { adresseIp } from "@/lib/requete";
import { paysCourant } from "@/lib/requete-pays";
import {
  ajouterInvite,
  ajouterMandat,
  annulerSeance,
  arreterAvis,
  cloturerSeance,
  convoquerMembre,
  creerSeance,
  deplacerPoint,
  enregistrerInstance,
  envoyerConvocations,
  inscrireDossier,
  modifierPoint,
  modifierSeance,
  ouvrirSeance,
  repondreALAvis,
  retirerInvite,
  retirerPoint,
  signerDeclaration,
  terminerMandat,
  voter,
  type ContexteCommission,
} from "@/modules/homologation/commission";
import type { Resultat } from "@/modules/homologation/instruction";
import { arreterAvisCas, inscrireCas, modifierPointCas, retirerPointCas } from "@/modules/vigilance/comites";

// Gestes de la commission, appelés par composants/commission/*.tsx et par
// l'administration des instances. Chaque geste relit le compte et le pays ;
// le module relit, sous le verrou de la séance, le droit du geste
// (peutTenirSeances, peutSieger, peutGererInstances) et l'état de la séance.

export type RetourCommission = { ok?: string; erreurs?: Record<string, string>; id?: string };

const SESSION_FINIE = "Votre session a pris fin : reconnectez-vous, puis recommencez.";
const PLUS_POSSIBLE = "Ce geste n'est plus possible sur cette séance : rechargez la page.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERO = /^[A-Z]{2,10}-\d{4}-\d{5,}$/;
const CODE = /^[a-z0-9_]{1,60}$/;

async function contexte(): Promise<(ContexteCommission & { pays: NonNullable<ContexteCommission["pays"]> }) | null> {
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

const id = (x: unknown) => (typeof x === "string" && UUID.test(x) ? x : null);
const texte = (x: unknown, max = 8000) => (typeof x === "string" ? x.slice(0, max) : "");
const ids = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === "string" && UUID.test(y)).slice(0, 500) : []);

async function geste<T extends object>(
  cle: string | null,
  f: (c: ContexteCommission, cle: string) => Promise<Resultat<T>>,
  ok: (r: T) => string,
  extra?: (r: T) => Partial<RetourCommission>,
): Promise<RetourCommission> {
  const c = await contexte();
  if (!c) return { erreurs: { _: SESSION_FINIE } };
  if (!cle) return { erreurs: { _: PLUS_POSSIBLE } };
  let r: Resultat<T>;
  try {
    r = await f(c, cle);
  } catch (e) {
    if (e instanceof ErreurMetier) return { erreurs: { _: e.message } };
    if (e instanceof Introuvable) return { erreurs: { _: PLUS_POSSIBLE } };
    throw e;
  }
  if (!r.ok) return { erreurs: r.erreurs };
  produireApres(c.pays, r.documents);
  refresh();
  return { ok: ok(r), ...extra?.(r) };
}

// ── Préparation de la séance ────────────────────────────────────────────

export async function creerSeanceAction(instance: string, contenu: string): Promise<RetourCommission> {
  return geste(
    typeof instance === "string" && CODE.test(instance) ? instance : null,
    (c, code) => creerSeance(c, code, lire(contenu)),
    () => "Séance créée : inscrivez les dossiers, puis convoquez.",
    (r) => ({ id: r.id }),
  );
}

export async function modifierSeanceAction(seance: string, contenu: string): Promise<RetourCommission> {
  return geste(id(seance), (c, s) => modifierSeance(c, s, lire(contenu)), () => "Séance enregistrée.");
}

export async function annulerSeanceAction(seance: string, motif: string): Promise<RetourCommission> {
  return geste(id(seance), (c, s) => annulerSeance(c, s, texte(motif, 500)), () => "Séance annulée : ses dossiers redeviennent prêts pour une autre séance.");
}

export async function inscrireAction(seance: string, numero: string): Promise<RetourCommission> {
  const n = typeof numero === "string" && NUMERO.test(numero) ? numero : "";
  return geste(id(seance), (c, s) => inscrireDossier(c, s, n), () => `${n} inscrit à l'ordre du jour.`);
}

export async function pointAction(point: string, modif: { rapporteur?: string; synthese?: string }): Promise<RetourCommission> {
  const brut: { rapporteur?: unknown; synthese?: unknown } = {};
  if (modif && "rapporteur" in modif) brut.rapporteur = id(modif.rapporteur) ?? "";
  if (modif && "synthese" in modif) brut.synthese = texte(modif.synthese);
  return geste(id(point), (c, p) => modifierPoint(c, p, brut), () => ("synthese" in brut ? "Synthèse enregistrée." : "Rapporteur changé."));
}

export async function deplacerAction(point: string, sens: number): Promise<RetourCommission> {
  return geste(id(point), (c, p) => deplacerPoint(c, p, sens < 0 ? -1 : 1), () => "Ordre du jour réordonné.");
}

export async function retirerPointAction(point: string, motif: string): Promise<RetourCommission> {
  return geste(id(point), (c, p) => retirerPoint(c, p, texte(motif, 500)), () => "Dossier retiré de l'ordre du jour : il redevient prêt.");
}

export async function convoquerAction(seance: string, mandat: string, convoquer: boolean): Promise<RetourCommission> {
  const m = id(mandat) ?? "";
  return geste(id(seance), (c, s) => convoquerMembre(c, s, m, convoquer === true), () => (convoquer ? "Membre convoqué." : "Membre retiré de la convocation."));
}

export async function inviterAction(seance: string, nom: string, qualite: string): Promise<RetourCommission> {
  return geste(id(seance), (c, s) => ajouterInvite(c, s, { nom: texte(nom, 200), qualite: texte(qualite, 200) }), () => "Invité ajouté.");
}

export async function retirerInviteAction(invite: string): Promise<RetourCommission> {
  return geste(id(invite), (c, i) => retirerInvite(c, i), () => "Invité retiré.");
}

export async function convocationsAction(seance: string): Promise<RetourCommission> {
  return geste(
    id(seance),
    (c, s) => envoyerConvocations(c, s),
    (r) => `Convocations envoyées : ${r.envoyees} ${r.envoyees > 1 ? "personnes prévenues" : "personne prévenue"}.`,
  );
}

// ── En séance ───────────────────────────────────────────────────────────

export async function ouvrirAction(seance: string, presents: string[], invites: string[]): Promise<RetourCommission> {
  return geste(id(seance), (c, s) => ouvrirSeance(c, s, { presents: ids(presents), invites: ids(invites) }), (r) => (r.dossiers ? "Séance ouverte : les membres présents peuvent voter." : "Séance ouverte : le secrétariat arrête les avis."));
}

export async function avisAction(point: string, avis: string, motif: string): Promise<RetourCommission> {
  return geste(id(point), (c, p) => arreterAvis(c, p, { avis: texte(avis, 60), motif: texte(motif, 4000) }), () => "Avis arrêté : il s'appliquera au dossier à la clôture.");
}

export async function cloturerAction(seance: string): Promise<RetourCommission> {
  return geste(
    id(seance),
    (c, s) => cloturerSeance(c, s),
    (r) =>
      `Séance close : ${r.appliques} ${r.appliques > 1 ? "avis appliqués" : "avis appliqué"}${r.reportes ? `, ${r.reportes} ${r.reportes > 1 ? "dossiers reportés" : "dossier reporté"}` : ""} ; procès-verbal arrêté.`,
  );
}

// ── Cas de vigilance soumis à l'instance (0031) ────────────────────────

export async function inscrireCasAction(seance: string, saisine: string): Promise<RetourCommission> {
  const sc = id(saisine) ?? "";
  return geste(id(seance), (c, s) => inscrireCas(c, s, sc), () => "Cas inscrit à l'ordre du jour.");
}

export async function pointCasAction(point: string, modif: { rapporteur?: string; synthese?: string }): Promise<RetourCommission> {
  const brut: { rapporteur?: unknown; synthese?: unknown } = {};
  if (modif && "rapporteur" in modif) brut.rapporteur = id(modif.rapporteur) ?? "";
  if (modif && "synthese" in modif) brut.synthese = texte(modif.synthese);
  return geste(id(point), (c, p) => modifierPointCas(c, p, brut), () => ("synthese" in brut ? "Synthèse enregistrée." : "Rapporteur changé."));
}

export async function retirerPointCasAction(point: string, motif: string): Promise<RetourCommission> {
  return geste(id(point), (c, p) => retirerPointCas(c, p, texte(motif, 500)), () => "Cas retiré de l'ordre du jour : il attend une autre séance.");
}

export async function avisCasAction(point: string, contenu: string): Promise<RetourCommission> {
  return geste(id(point), (c, p) => arreterAvisCas(c, p, lire(contenu)), () => "Avis arrêté : il s'appliquera au cas à la clôture.");
}

// ── Membre de l'instance ────────────────────────────────────────────────

export async function declarationSeanceAction(seance: string, conflits: string[], precisions: string): Promise<RetourCommission> {
  return geste(
    id(seance),
    (c, s) => signerDeclaration(c, s, { conflits: ids(conflits), precisions: texte(precisions, 2000) }),
    (r) => (r.conflits ? "Déclaration signée : les dossiers liés vous restent fermés." : "Déclaration signée : les dossiers vous sont ouverts."),
  );
}

export async function voterAction(seance: string, contenu: string): Promise<RetourCommission> {
  return geste(id(seance), (c, s) => voter(c, s, lire(contenu)), (r) => `${r.votes > 1 ? `${r.votes} votes transmis` : "Vote transmis"} au secrétariat.`);
}

// ── Demandeur ───────────────────────────────────────────────────────────

export async function reponseAvisAction(numero: string, etapeLue: string, reponse: string): Promise<RetourCommission> {
  const etape = typeof etapeLue === "string" && CODE.test(etapeLue) ? etapeLue : "";
  return geste(
    typeof numero === "string" && NUMERO.test(numero) ? numero : null,
    (c, n) => repondreALAvis(c, n, etape, { reponse: texte(reponse) }),
    () => "Réponse transmise : l'agence reprend le dossier.",
  );
}

// ── Administration : instances et mandats (droit administration.instances) ─

const SANS_DROIT = "Vous n'avez pas le droit de gérer les instances : demandez-le à l'administrateur.";
const s = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const refusForm = (erreurs: Record<string, string>, fd: FormData): EtatForm => ({
  erreur: erreurs._ ?? Object.values(erreurs).join(" "),
  n: Date.now(),
  valeurs: valeursSaisies(fd),
});

async function contexteAdmin(fd: FormData): Promise<ContexteCommission | EtatForm> {
  const c = await contexte();
  if (!c || c.compte.espace !== "agents" || !peutGererInstances(c.compte)) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  return c;
}

async function admin<T extends object>(fd: FormData, f: (c: ContexteCommission) => Promise<Resultat<T>>, ensuite: (r: T) => string): Promise<EtatForm> {
  const c = await contexteAdmin(fd);
  if ("n" in c) return c;
  let r: Resultat<T>;
  try {
    r = await f(c);
  } catch (e) {
    if (e instanceof ErreurMetier) return { erreur: e.message, n: Date.now(), valeurs: valeursSaisies(fd) };
    if (e instanceof Introuvable) return { erreur: DISPARU, n: Date.now(), valeurs: valeursSaisies(fd) };
    throw e;
  }
  if (!r.ok) return refusForm(r.erreurs, fd);
  redirect(ensuite(r));
}

const FICHE = (code: string, fait: string) => `/administration/instances/${encodeURIComponent(code)}?fait=${fait}`;

export async function instanceAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const existant = id(s(fd, "id"));
  return admin(
    fd,
    (c) =>
      enregistrerInstance(c, existant, {
        // Sans code saisi, celui du sigle (« CNHPS » → « cnhps »).
        code: s(fd, "code").trim() || s(fd, "sigle").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""),
        libelle: s(fd, "libelle"),
        sigle: s(fd, "sigle"),
        role_secretariat: s(fd, "role_secretariat"),
        quorum: s(fd, "quorum"),
        actif: existant ? fd.get("actif") === "on" : true,
      }),
    (r) => FICHE(r.code, existant ? "reglages" : "creee"),
  );
}

export async function mandatAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const instance = id(s(fd, "instance")) ?? "";
  return admin(
    fd,
    (c) =>
      ajouterMandat(c, instance, {
        compte_id: s(fd, "compte_id"),
        qualite: s(fd, "qualite"),
        discipline: s(fd, "discipline"),
        debut: s(fd, "debut"),
        fin: s(fd, "fin"),
        acte: s(fd, "acte"),
      }),
    () => FICHE(s(fd, "code"), "mandat"),
  );
}

export async function finMandatAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const mandat = id(s(fd, "mandat")) ?? "";
  return admin(fd, (c) => terminerMandat(c, mandat, { fin: s(fd, "fin"), motif: s(fd, "motif") }), () => FICHE(s(fd, "code"), "fin"));
}
