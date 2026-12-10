"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { compteCourant, type Compte } from "@/lib/autorisation";
import { base, type Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { DISPARU, type EtatForm, valeursSaisies } from "@/lib/etat-form";
import { aujourdhui } from "@/lib/format";
import { PAYS } from "@/lib/pays";
import { adresseIp } from "@/lib/requete";
import { paysCourant } from "@/lib/requete-pays";
import {
  agirSurDemande,
  creerCampagne,
  creerDemande,
  declarerVolume,
  enregistrerReglageSupport,
  fermerCampagne,
  fixerFinPapier,
  majTraitement,
  repondreQuestionnaire,
} from "@/modules/support/support";
import { AFFIRMATIONS_SUS, gabarit } from "@/modules/support/regles";

// Support et usages (0039). Chaque module relit les droits : les demandes de
// support sont ouvertes à tout compte actif (l'auteur ne lit que les
// siennes), le reste exige administration.support.

type Ctx = { sql: Sql; compte: Compte; jour: string; adresseIp: string | null };
const SESSION = "Votre session a expiré : reconnectez-vous.";
const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

async function contexte(): Promise<Ctx | null> {
  const compte = await compteCourant();
  const { pays } = await paysCourant();
  if (!compte || compte.pays !== pays) return null;
  return { sql: base(pays), compte, jour: aujourdhui(new Date(), PAYS[pays].fuseau), adresseIp: adresseIp(await headers()) };
}

async function agir(fd: FormData, f: (c: Ctx) => Promise<string>): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SESSION, n: Date.now() };
  let ok: string;
  try {
    ok = await f(c);
  } catch (e) {
    if (e instanceof ErreurMetier) return { erreur: e.message, n: Date.now(), valeurs: valeursSaisies(fd) };
    if (e instanceof Introuvable) return { erreur: DISPARU, n: Date.now() };
    throw e;
  }
  refresh();
  return { ok, n: Date.now() };
}

const pageSupport = (c: Compte) => (c.espace === "usagers" ? "/mon-espace/support" : "/support");

export async function creerDemandeAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return { erreur: SESSION, n: Date.now() };
  let numero: string;
  try {
    const depuis = s(fd, "ecran");
    ({ numero } = await creerDemande(c.sql, c, c.jour, {
      titre: s(fd, "titre"),
      description: s(fd, "description"),
      priorite: s(fd, "priorite") || undefined,
      ecran: depuis ? gabarit(depuis) : null,
    }));
  } catch (e) {
    if (e instanceof ErreurMetier) return { erreur: e.message, n: Date.now(), valeurs: valeursSaisies(fd) };
    throw e;
  }
  redirect(`${pageSupport(c.compte)}/${numero}?fait=envoyee`);
}

export async function agirDemandeAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const geste = s(fd, "geste");
  const ok: Record<string, string> = {
    message: "Message envoyé.",
    prise_en_charge: "Demande prise en charge : la personne qui l'a écrite est prévenue.",
    requalification: "Priorité changée ; les échéances sont recalculées.",
    resolution: "Demande résolue : la personne qui l'a écrite est prévenue.",
    reouverture: "Demande rouverte : le support est prévenu.",
  };
  return agir(fd, async (c) => {
    await agirSurDemande(c.sql, c, c.jour, s(fd, "numero"), {
      geste,
      ...(fd.has("texte") ? { texte: s(fd, "texte") } : {}),
      ...(fd.has("priorite") ? { priorite: s(fd, "priorite") } : {}),
    });
    return ok[geste] ?? "Enregistré.";
  });
}

const delai = (fd: FormData, k: string) => {
  const v = s(fd, `${k}_valeur`);
  return v ? { valeur: Number(v), unite: s(fd, `${k}_unite`) } : null;
};

export async function reglerEngagementsAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return agir(fd, async (c) => {
    const prise = { bloquant: delai(fd, "prise_bloquant"), majeur: delai(fd, "prise_majeur"), mineur: delai(fd, "prise_mineur") };
    if (!prise.bloquant || !prise.majeur) throw new ErreurMetier("Donnez un délai de prise en charge pour les demandes bloquantes et majeures.");
    await enregistrerReglageSupport(c.sql, c, {
      horaires: { debut: s(fd, "debut"), fin: s(fd, "fin") },
      priseEnCharge: prise,
      resolution: { bloquant: delai(fd, "resolution_bloquant"), majeur: delai(fd, "resolution_majeur"), mineur: delai(fd, "resolution_mineur") },
      garantieJusquAu: s(fd, "garantie") || null,
    });
    return "Engagements enregistrés : ils s'appliquent aux nouvelles demandes.";
  });
}

export async function creerCampagneAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return agir(fd, async (c) => {
    await creerCampagne(c.sql, c, c.jour, { titre: s(fd, "titre"), ouverte_le: s(fd, "ouverte_le"), fermee_le: s(fd, "fermee_le") });
    return "Campagne enregistrée : les agents verront le questionnaire dans « Mes tâches » pendant ces dates.";
  });
}

export async function fermerCampagneAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return agir(fd, async (c) => {
    await fermerCampagne(c.sql, c, c.jour, s(fd, "id"));
    return "Campagne fermée.";
  });
}

export async function repondreQuestionnaireAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const notes = AFFIRMATIONS_SUS.map((_a, i) => Number(fd.get(`q${i + 1}`) ?? 0));
  if (notes.some((n) => !n)) return { erreur: "Répondez aux dix affirmations : une case par ligne.", n: Date.now(), valeurs: valeursSaisies(fd) };
  return agir(fd, async (c) => {
    await repondreQuestionnaire(c.sql, c, c.jour, { campagne: s(fd, "campagne"), notes });
    return "Merci : votre réponse compte dans le score, sans votre nom.";
  });
}

export async function declarerVolumeAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return agir(fd, async (c) => {
    await declarerVolume(c.sql, c, c.jour, { fonction: s(fd, "fonction"), mois: s(fd, "mois"), nombre: s(fd, "nombre"), note: s(fd, "note") });
    return "Volume enregistré.";
  });
}

export async function fixerFinPapierAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return agir(fd, async (c) => {
    await fixerFinPapier(c.sql, c, { fonction: s(fd, "fonction"), fin_papier_le: s(fd, "fin_papier_le"), note: s(fd, "note") });
    return "Date de fin du papier enregistrée.";
  });
}

export async function majTraitementAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return agir(fd, async (c) => {
    await majTraitement(c.sql, c, c.jour, {
      code: s(fd, "code"),
      finalite: s(fd, "finalite"),
      personnes: s(fd, "personnes"),
      donnees: s(fd, "donnees"),
      base_legale: s(fd, "base_legale"),
      destinataires: s(fd, "destinataires"),
      conservation: s(fd, "conservation"),
      securite: s(fd, "securite"),
      analyse_impact: s(fd, "analyse_impact"),
      analyse_le: s(fd, "analyse_le"),
    });
    return "Registre mis à jour.";
  });
}
