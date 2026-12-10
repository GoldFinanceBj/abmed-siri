"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { compteCourant } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { paysCourant } from "@/lib/requete-pays";
import { cheminDe, lireNotification, toutLire } from "@/modules/notifications/notifications";

// Gestes sur ses propres notifications. Une notification n'appartient qu'à son
// destinataire (les requêtes filtrent sur le compte) ; le dossier vers lequel
// elle mène refait ses propres contrôles de droits.

async function contexte() {
  const compte = await compteCourant();
  if (!compte) redirect("/connexion");
  const { pays } = await paysCourant();
  if (compte.pays !== pays) redirect("/connexion");
  return { compte, sql: base(pays) };
}

/** Ouvre une notification : la marque comme lue, puis mène au dossier (ou à la liste). */
export async function ouvrirNotification(fd: FormData): Promise<void> {
  const { compte, sql } = await contexte();
  const r = await lireNotification(sql, compte.id, String(fd.get("id") ?? ""));
  redirect(r ? cheminDe(compte.espace, r.numero, r.lien) : "/notifications");
}

/** Marque toutes les notifications du compte comme lues. */
export async function lireToutes(): Promise<void> {
  const { compte, sql } = await contexte();
  await toutLire(sql, compte.id);
  refresh();
}
