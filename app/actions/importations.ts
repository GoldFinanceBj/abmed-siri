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
  controlerImport,
  deciderImport,
  deposerDemandeImport,
  enregistrerDemandeImport,
  programmerImport,
  type ContexteImport,
} from "@/modules/inspection/importations";
import { lireLots, numeroImportDeSaisie, slugImport } from "@/modules/inspection/importations-regles";

// Contrôle à l'importation : le dépôt par l'importateur (son espace) ou par
// un agent, et les gestes de l'inspection. Chaque geste relit le compte ; le
// module relit la demande sous verrou et le droit du geste (lib/autorisation.ts).

const SANS_DROIT = "Vous n'avez pas le droit de faire ce geste : demandez-le à l'administrateur.";
const texte = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const CHAMPS = [
  "etablissement",
  "autorisation_numero",
  "provenance",
  "point_entree",
  "lieu_controle",
  "arrivee_jour",
  "arrivee_heure",
  "temperature",
  "observations",
] as const;

function saisie(fd: FormData, champs: readonly string[]) {
  return {
    ...Object.fromEntries(champs.map((k) => [k, texte(fd, k)])),
    chaine_froid: texte(fd, "chaine_froid"),
    lots: lireLots(fd.get("lots")),
  };
}

async function contexte(espace: "agents" | "usagers"): Promise<ContexteImport | null> {
  const compte = await compteCourant();
  if (!compte || compte.espace !== espace) return null;
  const { pays, infos } = await paysCourant();
  if (compte.pays !== pays) return null;
  return { sql: base(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), fuseau: infos.fuseau, adresseIp: adresseIp(await headers()) };
}

/** L'importateur, depuis son espace. */
export async function deposerDemandeImportAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("usagers");
  if (!c) return { erreur: "Connectez-vous à votre espace pour demander un contrôle.", n: Date.now(), valeurs: valeursSaisies(fd) };
  let numero: string;
  try {
    ({ numero } = await deposerDemandeImport(c, saisie(fd, CHAMPS)));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/mon-espace/importations/${slugImport(numero)}?fait=depose`);
}

/** Un agent, pour une demande reçue par courriel, courrier ou à l'agence. */
export async function enregistrerDemandeImportAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const c = await contexte("agents");
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  let numero: string;
  try {
    ({ numero } = await enregistrerDemandeImport(c, saisie(fd, [...CHAMPS, "canal"])));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/inspection/importations/${slugImport(numero)}?fait=enregistre`);
}

/** Un geste sur une demande, puis retour à sa fiche avec le message du geste fait. */
async function geste(fd: FormData, faire: (c: ContexteImport, slug: string) => Promise<unknown>, fait: string): Promise<EtatForm> {
  const c = await contexte("agents");
  if (!c) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  const numero = numeroImportDeSaisie(texte(fd, "controle"));
  if (!numero) return refus(new Introuvable(), fd);
  try {
    await faire(c, slugImport(numero));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`/inspection/importations/${slugImport(numero)}?fait=${fait}`);
}

export async function programmerImportAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(
    fd,
    (c, s) => programmerImport(c, s, { priorite: texte(fd, "priorite"), controle_prevu: texte(fd, "controle_prevu"), inspecteurs: fd.getAll("inspecteurs").map(String) }),
    "programme",
  );
}

export async function controlerImportAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(
    fd,
    (c, s) =>
      controlerImport(c, s, {
        documentaire: texte(fd, "documentaire"),
        physique: texte(fd, "physique"),
        lots_non_conformes: fd.getAll("lots_non_conformes").map(String),
        constats: texte(fd, "constats"),
      }),
    "controle",
  );
}

export async function deciderImportAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  return geste(fd, (c, s) => deciderImport(c, s, { decision: texte(fd, "decision"), motif: texte(fd, "motif") }), "decide");
}
