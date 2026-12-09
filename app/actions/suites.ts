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
import { slugMission } from "@/modules/inspection/programmation";
import {
  accorderProlongation,
  accuserReception,
  attesterSignature,
  cloturerInspection,
  designerEvaluateur,
  donnerAvis,
  envoyerTransmission,
  preparerCloture,
  preparerTransmission,
  relancer,
  saisirReponse,
  terminerEvaluation,
  type ContexteSuites,
} from "@/modules/inspection/suites";

// Suites du rapport (plan d'actions) : chaque geste relit le compte ; le module
// relit la mission, le plan et le droit du geste (lib/autorisation.ts) sous
// verrou. Les lettres produites partent en PDF après la réponse.

const SANS_DROIT = "Vous n'avez pas le droit de faire ce geste : demandez-le à l'administrateur.";
const texte = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const ouNull = (fd: FormData, k: string) => texte(fd, k) || null;

async function contexte(): Promise<ContexteSuites | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "agents") return null;
  const { pays, infos, origine } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), fuseau: infos.fuseau, adresseIp: adresseIp(await headers()), pays, origine };
}

const vers = (reference: string, etablissement: string, fait: string) =>
  `/inspection/missions/${slugMission(reference)}/rapport?e=${encodeURIComponent(etablissement)}&fait=${fait}#suites`;

/** Un geste : ce qu'il produit (lettres) part en PDF ; `fait` peut dépendre de son issue. */
async function geste(
  fd: FormData,
  faire: (c: ContexteSuites, reference: string, etablissement: string) => Promise<{ documents?: string[]; fait?: string } | void>,
  fait: string,
): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  const reference = texte(fd, "reference");
  const etablissement = texte(fd, "etablissement");
  let r: { documents?: string[]; fait?: string } | void;
  try {
    r = await faire(c, reference, etablissement);
  } catch (e) {
    return refus(e, fd);
  }
  if (r?.documents?.length) produireApres(c.pays, r.documents);
  // Signée depuis le parapheur du directeur général : on y revient.
  redirect(texte(fd, "retour") === "parapheur" ? `/parapheur?fait=${r?.fait ?? fait}` : vers(reference, etablissement, r?.fait ?? fait));
}

export async function preparerTransmissionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => preparerTransmission(c, r, e), "transmission");
}

export async function attesterSignatureAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => attesterSignature(c, r, e, texte(fd, "courrier"), { le: texte(fd, "le") }), "signee");
}

export async function envoyerTransmissionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(
    fd,
    (c, r, e) => envoyerTransmission(c, r, e, { envoye_le: texte(fd, "envoye_le"), canal: texte(fd, "canal"), recu_le: ouNull(fd, "recu_le") }),
    fd.get("recu_le") ? "diffuse_recu" : "diffuse",
  );
}

export async function accuserReceptionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => accuserReception(c, r, e, { recu_le: texte(fd, "recu_le") }), "recu");
}

export async function designerEvaluateurAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => designerEvaluateur(c, r, e, texte(fd, "evaluateur")), "evaluateur");
}

export async function accorderProlongationAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, async (c, r, e) => void (await accorderProlongation(c, r, e, { jours: texte(fd, "jours"), motif: texte(fd, "motif") })), "prolonge");
}

export async function relancerAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => relancer(c, r, e, { envoye_le: texte(fd, "envoye_le"), canal: texte(fd, "canal") }), "relance");
}

/** Réponse de l'établissement : une ligne par écart (champs « <écart>.<champ> »), vides laissées de côté par le module. */
export async function saisirReponseAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const champ = (id: string, k: string) => texte(fd, `${id}.${k}`);
  const actions = fd.getAll("ecart").map(String).map((id) => ({
    ecart: id,
    cause: champ(id, "cause"),
    correction: champ(id, "correction"),
    action: champ(id, "action"),
    responsable: champ(id, "responsable"),
    echeance: champ(id, "echeance") || null,
    preuve: champ(id, "preuve"),
  }));
  return geste(fd, (c, r, e) => saisirReponse(c, r, e, { recue_le: texte(fd, "recue_le"), canal: texte(fd, "canal"), actions }).then(() => undefined), "reponse");
}

export async function donnerAvisAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => donnerAvis(c, r, e, texte(fd, "action"), { avis: texte(fd, "avis"), motif: texte(fd, "motif") }), "avis");
}

export async function terminerEvaluationAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(
    fd,
    async (c, r, e) => {
      const envoi = fd.get("envoye_le") ? { envoye_le: texte(fd, "envoye_le"), canal: texte(fd, "canal") } : {};
      const x = await terminerEvaluation(c, r, e, envoi);
      return { documents: x.documents, fait: x.issue === "acceptee" ? "accepte" : "complement" };
    },
    "evalue",
  );
}

export async function preparerClotureAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => preparerCloture(c, r, e, { motif: texte(fd, "motif") }), "cloture_preparee");
}

export async function cloturerAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const suivi = fd.get("suivi") === "on";
  return geste(
    fd,
    (c, r, e) => cloturerInspection(c, r, e, { envoye_le: texte(fd, "envoye_le"), canal: texte(fd, "canal"), suivi, suivi_le: suivi ? ouNull(fd, "suivi_le") : null }),
    "close",
  );
}
