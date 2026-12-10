"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { compteCourant } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import { slugMission } from "@/modules/inspection/programmation";
import {
  ajouterEcart,
  approuverRapport,
  enregistrerRapport,
  marquerDiscutes,
  modifierEcart,
  ouvrirRapport,
  relireRapport,
  remettrePreliminaire,
  renvoyerRapport,
  retirerEcart,
  soumettreRapport,
  verserConstat,
  type ContexteRapport,
} from "@/modules/inspection/rapport";

// Rapport d'inspection : chaque geste relit le compte ; le module relit la
// mission, l'équipe et le droit du geste (lib/autorisation.ts) au moment où il
// est fait. Hors de ses droits, l'objet est « introuvable ».

const SANS_DROIT = "Vous n'avez pas le droit de faire ce geste : demandez-le à l'administrateur.";
const texte = (fd: FormData, k: string) => String(fd.get(k) ?? "");

async function contexte(): Promise<ContexteRapport | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "agents") return null;
  const { pays, infos } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), fuseau: infos.fuseau, adresseIp: adresseIp(await headers()) };
}

const vers = (reference: string, etablissement: string, fait: string, ancre = "") =>
  `/inspection/missions/${slugMission(reference)}/rapport?e=${encodeURIComponent(etablissement)}&fait=${fait}${ancre}`;

async function geste(fd: FormData, faire: (c: ContexteRapport, reference: string, etablissement: string) => Promise<unknown>, fait: string, ancre = ""): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  const reference = texte(fd, "reference");
  const etablissement = texte(fd, "etablissement");
  try {
    await faire(c, reference, etablissement);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(vers(reference, etablissement, fait, ancre));
}

/** Saisie d'un écart lue du formulaire. */
function saisieEcart(fd: FormData) {
  return {
    texte: texte(fd, "texte"),
    article: texte(fd, "article"),
    constat: texte(fd, "constat"),
    reponses: fd.getAll("reponses").map(String),
    gravite: texte(fd, "gravite") || undefined,
    motif_gravite: texte(fd, "motif_gravite"),
    discute: fd.get("discute") === "on",
    discute_le: texte(fd, "discute_le") || null,
    discute_avec: texte(fd, "discute_avec"),
  };
}

export async function ouvrirRapportAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => ouvrirRapport(c, r, e), "ouvert");
}

export async function verserConstatAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => verserConstat(c, r, e, texte(fd, "constat_id"), saisieEcart(fd)), "verse", "#ecarts");
}

export async function ajouterEcartAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => ajouterEcart(c, r, e, saisieEcart(fd)), "ajoute", "#ecarts");
}

export async function modifierEcartAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => modifierEcart(c, r, e, texte(fd, "ecart"), saisieEcart(fd)), "modifie", "#ecarts");
}

export async function retirerEcartAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => retirerEcart(c, r, e, texte(fd, "ecart")), "retire", "#ecarts");
}

export async function marquerDiscutesAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => marquerDiscutes(c, r, e, { le: texte(fd, "le"), avec: texte(fd, "avec") }), "discutes", "#ecarts");
}

/** Enregistre la conclusion (risque, diffusion, motivation…) ; « soumettre » enchaîne la soumission. */
export async function conclusionRapportAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const soumettre = fd.get("geste") === "soumettre";
  return geste(
    fd,
    async (c, r, e) => {
      await enregistrerRapport(c, r, e, {
        observations: texte(fd, "observations"),
        niveau_risque: texte(fd, "niveau_risque") || null,
        diffusion: texte(fd, "diffusion"),
        conclusion: texte(fd, "conclusion") || null,
        motivation: texte(fd, "motivation"),
      });
      if (soumettre) await soumettreRapport(c, r, e);
    },
    soumettre ? "soumis" : "enregistre",
  );
}

export async function remettrePreliminaireAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => remettrePreliminaire(c, r, e), "preliminaire");
}

export async function relireRapportAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => relireRapport(c, r, e), "relu");
}

export async function approuverRapportAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => approuverRapport(c, r, e), "approuve");
}

export async function renvoyerRapportAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, r, e) => renvoyerRapport(c, r, e, texte(fd, "motif")), "renvoye");
}
