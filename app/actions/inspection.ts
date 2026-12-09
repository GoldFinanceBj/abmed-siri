"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { compteCourant, peut, peutAnnulerMission, peutPreparerMission, type Compte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import type { Droit } from "@/lib/droits";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import {
  annulerMission,
  choisirFormat,
  cocherPreparation,
  corrigerMission,
  ficheMission,
  programmerMission,
  renvoyerMission,
  validerMission,
} from "@/modules/inspection/missions";
import { slugMission, type StatutMission } from "@/modules/inspection/programmation";
import {
  abandonnerProgramme,
  enregistrerProgramme,
  ouvrirProgramme,
  renvoyerProgramme,
  signerProgramme,
  soumettreProgramme,
  viserProgramme,
} from "@/modules/inspection/programme";
import type { Auteur } from "@/modules/referentiels/saisie";

// Programme annuel et missions d'inspection : chaque geste relit le compte et
// son droit (lib/autorisation.ts) au moment où il est fait.

const SANS_DROIT = "Vous n'avez pas le droit de faire ce geste : demandez-le à l'administrateur.";

type Contexte = { sql: ReturnType<typeof base>; qui: Auteur; compte: Compte; jour: string };

async function contexte(permis: (c: Compte) => boolean): Promise<Contexte | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "agents" || !permis(compte)) return null;
  const { pays, infos } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), qui: { compteId: compte.id, adresseIp: adresseIp(await headers()) }, compte, jour: aujourdhui(new Date(), infos.fuseau) };
}

const avec = (d: Droit) => (c: Compte) => peut(c, d);
const sansDroit = (fd: FormData): EtatForm => ({ erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) });
const entier = (fd: FormData, k: string) => Number(fd.get(k) ?? 0);
const texte = (fd: FormData, k: string) => String(fd.get(k) ?? "");

// ── Programme annuel ───────────────────────────────────────────────────

const PROGRAMME = (annee: number, fait: string) => `/inspection/programme?annee=${annee}&fait=${fait}`;

async function gesteProgramme(fd: FormData, d: Droit, geste: (c: Contexte, annee: number, version: number) => Promise<unknown>, fait: string): Promise<EtatForm> {
  const c = await contexte(avec(d));
  if (!c) return sansDroit(fd);
  const annee = entier(fd, "annee");
  try {
    await geste(c, annee, entier(fd, "version"));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(PROGRAMME(annee, fait));
}

export async function ouvrirProgrammeAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return gesteProgramme(fd, "inspection.programmer", (c, a) => ouvrirProgramme(c.sql, c.qui, a), "ouvert");
}

export async function enregistrerProgrammeAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const prevus = [1, 2, 3, 4].map((t) => {
    const x = texte(fd, `t${t}`).trim();
    return x === "" ? 0 : Number(x);
  });
  return gesteProgramme(
    fd,
    "inspection.programmer",
    (c, a, v) => enregistrerProgramme(c.sql, c.qui, a, v, { objectifs: texte(fd, "objectifs"), equipes: texte(fd, "equipes"), prevus }),
    "enregistre",
  );
}

export async function soumettreProgrammeAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return gesteProgramme(fd, "inspection.programmer", (c, a, v) => soumettreProgramme(c.sql, c.qui, a, v), "soumis");
}

export async function abandonnerProgrammeAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return gesteProgramme(fd, "inspection.programmer", (c, a, v) => abandonnerProgramme(c.sql, c.qui, a, v), "abandonne");
}

export async function viserProgrammeAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return gesteProgramme(fd, "inspection.valider", (c, a, v) => viserProgramme(c.sql, c.qui, a, v), "vise");
}

export async function signerProgrammeAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return gesteProgramme(fd, "inspection.signer", (c, a, v) => signerProgramme(c.sql, c.qui, a, v), "signe");
}

export async function renvoyerProgrammeAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const depuis = texte(fd, "depuis") === "vise" ? "vise" : "soumis";
  return gesteProgramme(
    fd,
    depuis === "vise" ? "inspection.signer" : "inspection.valider",
    (c, a, v) => renvoyerProgramme(c.sql, c.qui, a, v, depuis, texte(fd, "motif")),
    "renvoye",
  );
}

// ── Missions ───────────────────────────────────────────────────────────

const MISSION = (reference: string, fait: string) => `/inspection/missions/${slugMission(reference)}?fait=${fait}`;

export type RetourProgrammation = { erreur?: string; reference?: string; statut?: StatutMission; avertissements?: string[] };

/** Programmer une mission, ou corriger une mission à valider ou à revoir (appelé par l'écran en trois étapes). */
export async function programmerMissionAction(saisie: unknown, reference: string | null): Promise<RetourProgrammation> {
  const c = await contexte(avec("inspection.programmer"));
  if (!c) return { erreur: SANS_DROIT };
  try {
    if (reference) {
      const r = await corrigerMission(c.sql, c.qui, reference, saisie, c.jour);
      return { reference, statut: "a_valider", avertissements: r.avertissements };
    }
    return await programmerMission(c.sql, c.qui, saisie, c.jour);
  } catch (e) {
    if (e instanceof ErreurMetier) return { erreur: e.message };
    if (e instanceof Introuvable) return { erreur: "Cette mission n'existe plus : rechargez la page." };
    throw e;
  }
}

async function gesteMission(fd: FormData, permis: (c: Compte) => boolean, geste: (c: Contexte, reference: string) => Promise<unknown>, fait: string): Promise<EtatForm> {
  const c = await contexte(permis);
  if (!c) return sansDroit(fd);
  const reference = texte(fd, "reference");
  try {
    await geste(c, reference);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(MISSION(reference, fait));
}

export async function validerMissionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return gesteMission(fd, avec("inspection.valider"), (c, r) => validerMission(c.sql, c.qui, r, c.jour), "validee");
}

export async function renvoyerMissionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return gesteMission(fd, avec("inspection.valider"), (c, r) => renvoyerMission(c.sql, c.qui, r, texte(fd, "motif")), "renvoyee");
}

export async function annulerMissionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return gesteMission(fd, peutAnnulerMission, (c, r) => annulerMission(c.sql, c.qui, r, texte(fd, "motif")), "annulee");
}

/** Format et points de préparation : l'équipe de la mission est relue avant d'autoriser. */
async function gestePreparation(fd: FormData, geste: (c: Contexte, reference: string) => Promise<unknown>, fait: string): Promise<EtatForm> {
  const c = await contexte((x) => x.espace === "agents");
  if (!c) return sansDroit(fd);
  const reference = texte(fd, "reference");
  const m = await ficheMission(c.sql, reference);
  if (!m || !peutPreparerMission(c.compte, m.equipe.map((x) => x.id))) return sansDroit(fd);
  return gesteMission(fd, () => true, geste, fait);
}

export async function choisirFormatAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return gestePreparation(fd, (c, r) => choisirFormat(c.sql, c.qui, r, texte(fd, "format")), "format");
}

export async function cocherPreparationAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return gestePreparation(fd, (c, r) => cocherPreparation(c.sql, c.qui, r, texte(fd, "point")), "preparation");
}
