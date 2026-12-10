"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { compteCourant, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import {
  abandonnerBrouillon,
  creerCircuit,
  enregistrerEtape,
  enregistrerTransition,
  ouvrirBrouillon,
  publierBrouillon,
  reglerBrouillon,
  retirerEtape,
  retirerTransition,
} from "@/modules/parametrage/circuits";
import type { Auteur } from "@/modules/referentiels/saisie";

// Paramétrage des circuits : droit parametrage.circuits, relu à chaque geste.
// Toute modification porte sur le brouillon ; seule la publication change la
// version en vigueur.

const SANS_DROIT = "Vous n'avez pas le droit de modifier les circuits : demandez-le à l'administrateur.";

async function contexte(): Promise<{ sql: ReturnType<typeof base>; qui: Auteur } | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== "agents" || !peut(compte, "parametrage.circuits")) return null;
  const { pays } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), qui: { compteId: compte.id, adresseIp: adresseIp(await headers()) } };
}

const s = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const sansDroit = (fd: FormData): EtatForm => ({ erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) });
const fiche = (code: string, fait: string, extra = "") =>
  `/parametrage/circuits/${encodeURIComponent(code)}?fait=${fait}${extra}`;

export async function creerCircuitAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  let code: string;
  try {
    code = await creerCircuit(c.sql, c.qui, { code: s(fd, "code"), fonction: s(fd, "fonction"), libelle: s(fd, "libelle") });
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(code, "cree"));
}

export async function ouvrirBrouillonAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const code = s(fd, "circuit");
  try {
    await ouvrirBrouillon(c.sql, c.qui, code);
  } catch (e) {
    return refus(e, fd);
  }
  redirect(fiche(code, "brouillon"));
}

function etape(fd: FormData) {
  return {
    code: s(fd, "code"),
    libelle: s(fd, "libelle"),
    acteur: s(fd, "acteur"),
    role: s(fd, "role"),
    delai: s(fd, "delai"),
    unite: s(fd, "unite") || "ouvres",
    relances: s(fd, "relances"),
    escalade_apres: s(fd, "escalade_apres"),
    escalade_role: s(fd, "escalade_role"),
    finale: fd.get("finale") === "on",
    issue: s(fd, "issue"),
  };
}

export async function enregistrerEtapeAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const code = s(fd, "circuit");
  let e: string;
  try {
    e = await enregistrerEtape(c.sql, code, s(fd, "ancien") || null, etape(fd));
  } catch (x) {
    return refus(x, fd);
  }
  redirect(fiche(code, "etape", `&e=${encodeURIComponent(e)}`));
}

export async function retirerEtapeAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const code = s(fd, "circuit");
  try {
    await retirerEtape(c.sql, code, s(fd, "etape"));
  } catch (x) {
    return refus(x, fd);
  }
  redirect(fiche(code, "etape_retiree"));
}

export async function enregistrerTransitionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const code = s(fd, "circuit");
  let cle: string;
  try {
    cle = await enregistrerTransition(c.sql, code, s(fd, "ancienne") || null, {
      de: s(fd, "de"),
      vers: s(fd, "vers"),
      action: s(fd, "action"),
      libelle: s(fd, "libelle"),
      motif: s(fd, "motif"),
      documents: fd.getAll("documents").map(String),
      declencheur: s(fd, "declencheur"),
    });
  } catch (x) {
    return refus(x, fd);
  }
  redirect(fiche(code, "suite", `&e=${encodeURIComponent(cle.split("/")[0]!)}`));
}

export async function retirerTransitionAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const code = s(fd, "circuit");
  try {
    await retirerTransition(c.sql, code, s(fd, "cle"));
  } catch (x) {
    return refus(x, fd);
  }
  redirect(fiche(code, "suite_retiree"));
}

export async function reglerBrouillonAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const code = s(fd, "circuit");
  try {
    await reglerBrouillon(c.sql, code, {
      libelle: s(fd, "libelle"),
      initiale: s(fd, "initiale"),
      delai_global: s(fd, "delai_global"),
      unite: s(fd, "unite") || "ouvres",
    });
  } catch (x) {
    return refus(x, fd);
  }
  redirect(fiche(code, "reglages"));
}

export async function abandonnerBrouillonAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const code = s(fd, "circuit");
  try {
    await abandonnerBrouillon(c.sql, c.qui, code);
  } catch (x) {
    return refus(x, fd);
  }
  redirect(fiche(code, "abandon"));
}

export async function publierBrouillonAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte();
  if (!c) return sansDroit(fd);
  const code = s(fd, "circuit");
  let n: number;
  try {
    n = await publierBrouillon(c.sql, c.qui, code, Number(s(fd, "numero")));
  } catch (x) {
    return refus(x, fd);
  }
  redirect(fiche(code, "publie", `&n=${n}`));
}
