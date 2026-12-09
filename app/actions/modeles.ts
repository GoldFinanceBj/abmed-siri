"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { compteCourant, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { aujourdhui, formatDate } from "@/lib/format";
import { PAYS, type CodePays } from "@/lib/pays";
import { adresseIp } from "@/lib/requete";
import { paysCourant } from "@/lib/requete-pays";
import {
  apercuModele,
  basculerModele,
  creerModele,
  enregistrerVersion,
  reglerModele,
  type Apercu,
} from "@/modules/parametrage/modeles";
import type { Auteur } from "@/modules/referentiels/saisie";

// Paramétrage des modèles de documents : droit parametrage.modeles, relu à
// chaque geste. L'aperçu ne lit ni n'écrit rien en base : il remplit le texte
// saisi avec un dossier fictif.

const SANS_DROIT = "Vous n'avez pas le droit de modifier les modèles de documents : demandez-le à l'administrateur.";

async function contexte(): Promise<{ sql: ReturnType<typeof base>; qui: Auteur; pays: CodePays } | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "agents" || !peut(compte, "parametrage.modeles")) return null;
  const { pays } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), qui: { compteId: compte.id, adresseIp: adresseIp(await headers()) }, pays };
}

const s = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const sansDroit = (fd: FormData): EtatForm => ({ erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) });
const fiche = (code: string, fait: string, extra = "") => `/parametrage/modeles/${encodeURIComponent(code)}?fait=${fait}${extra}`;

export async function creerModeleAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  let code: string;
  try {
    code = await creerModele(c.sql, c.qui, {
      libelle: s(fd, "libelle"),
      code: s(fd, "code"),
      fonction: s(fd, "fonction"),
      visibilite: s(fd, "visibilite"),
      depuis: s(fd, "depuis"),
    });
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(code, "cree"));
}

export async function enregistrerVersionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  // Le texte reste dans l'éditeur (état du navigateur) : rien à renvoyer.
  if (!c) return { erreur: SANS_DROIT, n: Date.now() };
  const code = s(fd, "modele");
  let numero: number;
  try {
    numero = await enregistrerVersion(c.sql, c.qui, code, Number(s(fd, "numero")), s(fd, "gabarit"));
  } catch (e) {
    return { ...refus(e, fd), valeurs: undefined };
  }
  redirect(fiche(code, "version", `&n=${numero}`));
}

export async function reglerModeleAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const code = s(fd, "modele");
  try {
    await reglerModele(c.sql, c.qui, code, { libelle: s(fd, "libelle"), fonction: s(fd, "fonction"), visibilite: s(fd, "visibilite") });
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(code, "reglages"));
}

async function basculer(fd: FormData, actif: boolean): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const code = s(fd, "modele");
  try {
    await basculerModele(c.sql, c.qui, code, actif);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(code, actif ? "repris" : "retire"));
}

export async function retirerModeleAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return basculer(fd, false);
}

export async function reprendreModeleAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return basculer(fd, true);
}

/** Aperçu du texte en cours de saisie, rempli avec le dossier fictif. */
export async function apercuModeleAction(titre: string, gabarit: string): Promise<Apercu> {
  const c = await contexte();
  if (!c) return { html: null, erreurs: [SANS_DROIT], manquants: [] };
  if (typeof gabarit !== "string" || gabarit.length > 200_000) {
    return { html: null, erreurs: ["Le modèle dépasse 200 000 caractères."], manquants: [] };
  }
  const jour = formatDate(aujourdhui(new Date(), PAYS[c.pays].fuseau));
  return apercuModele(c.pays, String(titre).slice(0, 200), gabarit, jour);
}
