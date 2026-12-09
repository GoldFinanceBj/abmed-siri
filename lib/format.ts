// Formats d'affichage : dates JJ/MM/AAAA, heures dans le fuseau du pays
// (Porto-Novo par défaut). Sans dépendance serveur : utilisable partout.

const FUSEAU_DEFAUT = "Africa/Porto-Novo";

/** Date du jour dans le fuseau, au format AAAA-MM-JJ (comparable aux colonnes date). */
export function aujourdhui(maintenant: Date = new Date(), fuseau = FUSEAU_DEFAUT): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: fuseau }).format(maintenant);
}

/** « 2026-10-31 » → « 31/10/2026 » */
export function formatDate(date: string | null | undefined): string {
  if (!date) return "—";
  const [a, m, j] = date.slice(0, 10).split("-");
  return `${j}/${m}/${a}`;
}

/** Horodatage → « 30/09/2026 à 16:05 », heure du pays. */
export function formatHorodatage(horodatage: string | Date, fuseau = FUSEAU_DEFAUT): string {
  const d = new Date(horodatage);
  const date = new Intl.DateTimeFormat("fr-FR", { timeZone: fuseau, day: "2-digit", month: "2-digit", year: "numeric" }).format(d);
  const heure = new Intl.DateTimeFormat("fr-FR", { timeZone: fuseau, hour: "2-digit", minute: "2-digit" }).format(d);
  return `${date} à ${heure}`;
}

/** 350 Ko, 1,2 Mo */
export function formatTaille(octets: number): string {
  if (octets < 1024 * 1024) return `${Math.max(1, Math.round(octets / 1024))} Ko`;
  if (octets < 1024 ** 3) return `${(octets / (1024 * 1024)).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Mo`;
  return `${(octets / 1024 ** 3).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} Go`;
}

/** « jeudi 1 octobre » (en-tête de la page Aujourd'hui). */
export function jourLong(maintenant: Date = new Date(), fuseau = FUSEAU_DEFAUT): string {
  return new Intl.DateTimeFormat("fr-FR", { timeZone: fuseau, weekday: "long", day: "numeric", month: "long" }).format(maintenant);
}

/** Heure (0–23) dans le fuseau. */
export function heureLocale(maintenant: Date = new Date(), fuseau = FUSEAU_DEFAUT): number {
  return Number(new Intl.DateTimeFormat("fr-FR", { timeZone: fuseau, hour: "2-digit", hourCycle: "h23" }).format(maintenant));
}

/** « 3 jours », « 1 jour » */
export function pluriel(n: number, singulier: string, plurielForme = `${singulier}s`): string {
  return `${n} ${Math.abs(n) > 1 ? plurielForme : singulier}`;
}

/** Une date AAAA-MM-JJ qui existe au calendrier (le 30/02 n'existe pas). */
export function estDateIso(x: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(x)) return false;
  const d = new Date(`${x}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === x;
}

/** « jeudi 18 février 2027 », pour une date du calendrier (AAAA-MM-JJ, sans heure). */
export function dateLongue(iso: string): string {
  return new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(`${iso}T00:00:00Z`));
}
