"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { compteCourant } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import {
  abandonnerAlerte,
  accuserReception,
  completerAlerte,
  diffuserAlerte,
  inscrireAccuse,
  leverAlerte,
  modifierAlerte,
  redigerAlerte,
  relancerAlerte,
  transmettreAlerte,
} from "@/modules/vigilance/alertes";
import { lienAlerte, lienAlertePortail, numeroAlerteDeSaisie } from "@/modules/vigilance/alertes-regles";
import type { ContexteVigilance } from "@/modules/vigilance/cas";

// Alertes qualité (0034) : chaque geste relit le compte ; le module relit
// l'alerte sous verrou et le droit du geste (lib/autorisation.ts).

const SANS_DROIT = "Vous n'avez pas le droit de faire ce geste : demandez-le à l'administrateur.";
const HORS_SESSION = "Votre session a expiré : reconnectez-vous à votre espace.";
const texte = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const tous = (fd: FormData, k: string) => fd.getAll(k).map(String);

async function contexte(espace: "agents" | "usagers"): Promise<ContexteVigilance | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== espace) return null;
  const { pays, infos } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), adresseIp: adresseIp(await headers()) };
}

const redaction = (fd: FormData) => ({
  nature: texte(fd, "nature"),
  titre: texte(fd, "titre"),
  designation: texte(fd, "designation"),
  produit: texte(fd, "produit"),
  lots: texte(fd, "lots"),
  fabricant: texte(fd, "fabricant"),
  description: texte(fd, "description"),
  conseil: texte(fd, "conseil"),
  note_interne: texte(fd, "note_interne"),
  mesure: texte(fd, "mesure"),
  origine: texte(fd, "origine"),
  signal: texte(fd, "signal"),
  cas: texte(fd, "cas"),
  precision: texte(fd, "precision"),
});

/** Rédiger une alerte : le brouillon naît, rien ne sort avant la diffusion. */
export async function redigerAlerteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("agents");
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  let numero: string;
  try {
    ({ numero } = await redigerAlerte(c, redaction(fd)));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${lienAlerte(numero)}?fait=redigee`);
}

/** Un geste sur une alerte, puis retour à sa fiche (agence ou portail). */
async function geste(
  fd: FormData,
  espace: "agents" | "usagers",
  faire: (c: ContexteVigilance, numero: string) => Promise<unknown>,
  fait: string | ((r: unknown) => string),
): Promise<EtatForm> {
  const c = await contexte(espace);
  if (!c) return { erreur: espace === "agents" ? SANS_DROIT : HORS_SESSION, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = numeroAlerteDeSaisie(texte(fd, "alerte"));
  if (!numero) return refus(new Introuvable(), fd);
  let r: unknown;
  try {
    r = await faire(c, numero);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${espace === "agents" ? lienAlerte(numero) : lienAlertePortail(numero)}?fait=${typeof fait === "string" ? fait : fait(r)}`);
}

export async function modifierAlerteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, "agents", (c, n) => modifierAlerte(c, n, redaction(fd)), "modifiee");
}

export async function abandonnerAlerteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, "agents", (c, n) => abandonnerAlerte(c, n, { motif: texte(fd, "motif") }), "abandonnee");
}

export async function diffuserAlerteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(
    fd,
    "agents",
    (c, n) => diffuserAlerte(c, n, { publique: texte(fd, "publique"), categories: tous(fd, "categories"), departements: tous(fd, "departements") }),
    "diffusee",
  );
}

export async function transmettreAlerteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const choisi = texte(fd, "partenaire");
  const partenaire = choisi === "$autre" || choisi === "" ? texte(fd, "autre") : choisi;
  return geste(fd, "agents", (c, n) => transmettreAlerte(c, n, { partenaire, canal: texte(fd, "canal"), transmis_le: texte(fd, "transmis_le") }), "transmise");
}

export async function inscrireAccuseAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(
    fd,
    "agents",
    (c, n) =>
      inscrireAccuse(c, n, {
        destinataire: texte(fd, "destinataire"),
        recu_le: texte(fd, "recu_le"),
        canal: texte(fd, "canal"),
        detention: texte(fd, "detention"),
        quantite: texte(fd, "quantite"),
        observation: texte(fd, "observation"),
      }),
    "accuse",
  );
}

export async function relancerAlerteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, "agents", (c, n) => relancerAlerte(c, n, { message: texte(fd, "message") }), "relancee");
}

export async function completerAlerteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, "agents", (c, n) => completerAlerte(c, n, { texte: texte(fd, "texte") }), "completee");
}

export async function leverAlerteAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, "agents", (c, n) => leverAlerte(c, n, { motif: texte(fd, "motif") }), "levee");
}

/** Au portail : un établissement que le compte représente accuse réception. */
export async function accuserReceptionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(
    fd,
    "usagers",
    (c, n) =>
      accuserReception(c, n, {
        etablissement: texte(fd, "etablissement"),
        detention: texte(fd, "detention"),
        quantite: texte(fd, "quantite"),
        observation: texte(fd, "observation"),
      }),
    "accuse",
  );
}
