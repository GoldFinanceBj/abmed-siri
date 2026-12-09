import { ErreurMetier, Introuvable } from "@/lib/erreurs";

// État d'un formulaire de saisie (composants/formulaire.tsx) : une saisie
// refusée revient avec ce qui avait été tapé et la phrase qui dit quoi corriger.

export type EtatForm = { erreur?: string; ok?: string; n: number; valeurs?: Record<string, string | string[]> };

export const DISPARU = "Cet élément n'existe plus : rechargez la page.";

/** Ce qui avait été saisi (les champs « $… » de React sont laissés de côté). */
export function valeursSaisies(fd: FormData): Record<string, string | string[]> {
  const r: Record<string, string | string[]> = {};
  for (const k of new Set(fd.keys())) {
    if (k.startsWith("$")) continue;
    const v = fd.getAll(k).map(String);
    r[k] = v.length > 1 ? v : v[0]!;
  }
  return r;
}

/** Refus métier → message à l'écran ; toute autre erreur remonte. */
export function refus(e: unknown, fd: FormData): EtatForm {
  if (e instanceof ErreurMetier) return { erreur: e.message, n: Date.now(), valeurs: valeursSaisies(fd) };
  if (e instanceof Introuvable) return { erreur: DISPARU, n: Date.now(), valeurs: valeursSaisies(fd) };
  throw e;
}
