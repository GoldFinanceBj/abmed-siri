// Calendrier des délais : jours ouvrés (lundi à vendredi, hors fériés du pays).
// Dates en chaînes AAAA-MM-JJ, sans fuseau : un délai réglementaire se compte
// en jours, pas en heures. Pur, sans base : testé seul.

export type Feries = ReadonlySet<string>;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function versDate(j: string): Date {
  if (!ISO.test(j)) throw new Error(`Date attendue au format AAAA-MM-JJ : ${j}`);
  const d = new Date(`${j}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== j) throw new Error(`Date invalide : ${j}`);
  return d;
}

const versChaine = (d: Date) => d.toISOString().slice(0, 10);

export function ajouterJours(j: string, n: number): string {
  const d = versDate(j);
  d.setUTCDate(d.getUTCDate() + n);
  return versChaine(d);
}

export function estOuvre(j: string, feries: Feries): boolean {
  const jour = versDate(j).getUTCDay();
  return jour !== 0 && jour !== 6 && !feries.has(j);
}

/**
 * Échéance d'un délai de n jours ouvrés commencé le jour j : le n-ième jour
 * ouvré après j (j exclu). Un dossier reçu le vendredi avec un jour de délai
 * est attendu le lundi. n = 0 : le jour même s'il est ouvré, sinon le suivant.
 */
export function ajouterJoursOuvres(j: string, n: number, feries: Feries): string {
  if (!Number.isInteger(n) || n < 0) throw new Error("Le délai est un nombre entier de jours, positif ou nul.");
  let courant = j;
  if (n === 0) {
    while (!estOuvre(courant, feries)) courant = ajouterJours(courant, 1);
    return courant;
  }
  let restants = n;
  while (restants > 0) {
    courant = ajouterJours(courant, 1);
    if (estOuvre(courant, feries)) restants--;
  }
  return courant;
}

/** Jours ouvrés écoulés de a (exclu) à b (inclus) ; négatif si b précède a. */
export function joursOuvresEntre(a: string, b: string, feries: Feries): number {
  if (a === b) return 0;
  const [debut, fin, signe] = a < b ? [a, b, 1] : [b, a, -1];
  let n = 0;
  for (let c = ajouterJours(debut, 1); c <= fin; c = ajouterJours(c, 1)) {
    if (estOuvre(c, feries)) n++;
  }
  return n * signe;
}

/** Échéance d'un délai exprimé en jours calendaires ou ouvrés. */
export function echeance(j: string, delai: { jours: number; unite: "ouvres" | "calendaires" }, feries: Feries): string {
  return delai.unite === "calendaires" ? ajouterJours(j, delai.jours) : ajouterJoursOuvres(j, delai.jours, feries);
}

/** n jours ouvrés AVANT le jour j (pour les relances : « deux jours avant l'échéance »). */
export function retrancherJoursOuvres(j: string, n: number, feries: Feries): string {
  let courant = j;
  let restants = n;
  while (restants > 0) {
    courant = ajouterJours(courant, -1);
    if (estOuvre(courant, feries)) restants--;
  }
  return courant;
}
