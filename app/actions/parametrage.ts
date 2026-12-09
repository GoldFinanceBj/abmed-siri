"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { compteCourant, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import { ajouterFerie, enregistrerElement, estListe, reprendreFeries, retirerFerie } from "@/modules/parametrage/listes";
import type { Auteur } from "@/modules/referentiels/saisie";

// Paramétrage des listes et du calendrier : droit parametrage.referentiels,
// relu à chaque geste.

const SANS_DROIT = "Vous n'avez pas le droit de modifier le paramétrage : demandez-le à l'administrateur.";

async function contexte(): Promise<{ sql: ReturnType<typeof base>; qui: Auteur } | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "agents" || !peut(compte, "parametrage.referentiels")) return null;
  const { pays } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), qui: { compteId: compte.id, adresseIp: adresseIp(await headers()) } };
}

const s = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const sansDroit = (fd: FormData): EtatForm => ({ erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) });

export async function enregistrerElementAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const liste = s(fd, "liste");
  if (!estListe(liste)) return { erreur: "Liste inconnue : rechargez la page.", n: Date.now() };
  let code: string;
  try {
    code = await enregistrerElement(c.sql, c.qui, liste, s(fd, "ancien") || null, {
      code: s(fd, "code"),
      libelle: s(fd, "libelle"),
      ordre: s(fd, "ordre"),
      actif: fd.get("actif") === "on",
    });
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/parametrage/nomenclatures?liste=${liste}&fait=${encodeURIComponent(code)}`);
}

export async function ajouterFerieAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  try {
    const f = await ajouterFerie(c.sql, c.qui, { jour: s(fd, "jour"), libelle: s(fd, "libelle") });
    refresh();
    return { ok: `${formatDate(f.jour)} ajouté au calendrier, inscrit au journal.`, n: Date.now() };
  } catch (e) {
    return refus(e, fd);
  }
}

export async function retirerFerieAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  let jour: string;
  try {
    jour = (await retirerFerie(c.sql, c.qui, s(fd, "jour"))).jour;
  } catch (e) {
    return refus(e, fd);
  }
  // La ligne disparaît : le message s'affiche en tête de l'écran.
  redirect(`/parametrage/calendrier?annee=${jour.slice(0, 4)}&retire=${jour}`);
}

export async function reprendreFeriesAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const depuis = Number(s(fd, "depuis"));
  let r: Awaited<ReturnType<typeof reprendreFeries>>;
  try {
    r = await reprendreFeries(c.sql, c.qui, depuis, fd.getAll("jours").map(String));
  } catch (e) {
    return refus(e, fd);
  }
  if (!r.repris.length) {
    const raisons = r.ecartes.map((x) => `${formatDate(x.jour)} (${x.raison})`).join(", ");
    return { erreur: `Aucun jour repris : ${raisons}.`, n: Date.now(), valeurs: valeursSaisies(fd) };
  }
  // Les jours repris quittent la liste à reprendre : le message s'affiche en tête de l'écran.
  redirect(`/parametrage/calendrier?annee=${depuis + 1}&repris=${r.repris.length}&ecartes=${r.ecartes.length}`);
}
