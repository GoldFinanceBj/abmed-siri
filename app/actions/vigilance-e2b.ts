"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { compteCourant } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { refus, valeursSaisies, type EtatForm } from "@/lib/etat-form";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { adresseIp } from "@/lib/requete";
import { lienMessage, preparerEnvoi } from "@/modules/vigilance/e2b";

// Échanges E2B (0035) : préparer le lot des cas cochés (liste « À
// transmettre », fiche d'un cas, cas refusés d'un envoi). Le module relit
// le droit et chaque cas sous verrou.

const SANS_DROIT = "Vous n'avez pas le droit de faire ce geste : demandez-le à l'administrateur.";

export async function preparerEnvoiAction(_: EtatForm, fd: FormData): Promise<EtatForm> {
  const compte = await compteCourant();
  const { pays, infos } = await paysCourant();
  if (!compte || compte.espace !== "agents" || compte.pays !== pays) return { erreur: SANS_DROIT, n: Date.now(), valeurs: valeursSaisies(fd) };
  let numero: string;
  try {
    ({ numero } = await preparerEnvoi(
      { sql: base(pays), compte, jour: aujourdhui(new Date(), infos.fuseau), adresseIp: adresseIp(await headers()) },
      fd.getAll("cas").map(String),
    ));
  } catch (e) {
    return refus(e, fd);
  }
  redirect(`${lienMessage(numero)}?fait=prepare`);
}
