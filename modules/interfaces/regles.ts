import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

// Règles pures de la passerelle d'interfaces (0036) : portées, forme et
// empreinte des jetons, raison d'un refus, réglages d'un connecteur. Sans
// base ni réseau : modules/interfaces/interfaces.ts et passerelle.ts les
// appliquent.

export const PORTEES = {
  "repertoire.lire": "Répertoire des AMM publiées",
  "referentiels.lire": "Produits, présentations, autorisations, organisations, établissements et nomenclatures",
  "alertes.lire": "Alertes qualité diffusées au public",
} as const;
export type Portee = keyof typeof PORTEES;
export const TOUTES_LES_PORTEES = Object.keys(PORTEES) as Portee[];
export const estPortee = (x: string): x is Portee => Object.hasOwn(PORTEES, x);

export type EtatConnecteur = "prevu" | "ouvert" | "coupe";
export type Environnement = "recette" | "production";
export type Mode = "api" | "fichiers" | "service";

export const SENS: Record<string, string> = {
  sortant: "SIRI vers le partenaire",
  entrant: "Partenaire vers SIRI",
  deux_sens: "Dans les deux sens",
};
export const MODES: Record<Mode, string> = {
  api: "Le partenaire interroge l'API de SIRI avec un jeton",
  fichiers: "Fichiers déposés et récupérés par un agent",
  service: "SIRI appelle le service du partenaire",
};
export const AUTHENTIFICATIONS = { jeton: "Jeton", certificat: "Certificat", oauth2: "OAuth2 (client)" } as const;
export const FREQUENCES = { temps_reel: "Temps réel", horaire: "Toutes les heures", nuit: "Chaque nuit" } as const;
export const ENVIRONNEMENTS = { recette: "Recette", production: "Production" } as const;
/** Durées proposées pour un jeton, en jours. */
export const DUREES_JETON = { "90": "3 mois", "180": "6 mois", "365": "1 an" } as const;
/** L'ancien jeton reste valable 24 h après un renouvellement, le temps que le partenaire bascule. */
export const GRACE_RENOUVELLEMENT_MS = 24 * 3600 * 1000;

/** L'étiquette de la console : Prévu, En test (ouvert en recette), Actif (ouvert en production), Coupé. */
export function etiquetteEtat(c: { etat: EtatConnecteur; environnement: Environnement }): { libelle: string; ton: string } {
  if (c.etat === "coupe") return { libelle: "Coupé", ton: "t-alerte" };
  if (c.etat === "prevu") return { libelle: "Prévu", ton: "t-neutre" };
  return c.environnement === "recette" ? { libelle: "En test", ton: "t-cours" } : { libelle: "Actif", ton: "t-fait" };
}

// ── Jetons ────────────────────────────────────────────────────────────────
// siri_<pays>_<préfixe de 8>_<secret de 32>, en base 62 : le préfixe se montre
// pour reconnaître le jeton ; seule l'empreinte SHA-256 du tout est gardée.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const FORME = /^siri_([a-z]{2})_([A-Za-z0-9]{8})_([A-Za-z0-9]{32})$/;

function base62(n: number): string {
  let r = "";
  while (r.length < n) {
    for (const o of randomBytes(n * 2)) {
      // 248 = 4 × 62 : pas de biais.
      if (o < 248 && r.length < n) r += ALPHABET[o % 62];
    }
  }
  return r;
}

export const empreinteJeton = (jeton: string): Buffer => createHash("sha256").update(jeton, "utf8").digest();

export function nouveauJeton(pays: string): { jeton: string; prefixe: string; empreinte: Buffer } {
  const prefixe = `siri_${pays}_${base62(8)}`;
  const jeton = `${prefixe}_${base62(32)}`;
  return { jeton, prefixe, empreinte: empreinteJeton(jeton) };
}

/** Le jeton présenté (« Authorization: Bearer … »), s'il a la forme d'un jeton de ce pays. */
export function jetonPresente(entete: string | null, pays: string): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(entete ?? "");
  const f = m ? FORME.exec(m[1]!) : null;
  return f && f[1] === pays ? m![1]! : null;
}

export type MotifRefus =
  | "jeton_absent"
  | "jeton_inconnu"
  | "jeton_expire"
  | "jeton_revoque"
  | "connecteur_prevu"
  | "connecteur_coupe"
  | "portee"
  | "limite"
  | "requete"
  | "introuvable"
  | "erreur";

export const REFUS: Record<MotifRefus, { statut: number; message: string; libelle: string }> = {
  jeton_absent: { statut: 401, message: "Présentez votre jeton dans l'en-tête « Authorization: Bearer … ».", libelle: "Sans jeton" },
  jeton_inconnu: { statut: 401, message: "Ce jeton n'est pas reconnu : vérifiez-le auprès de l'agence.", libelle: "Jeton inconnu" },
  jeton_expire: { statut: 401, message: "Ce jeton a expiré : demandez-en un nouveau à l'agence.", libelle: "Jeton expiré" },
  jeton_revoque: { statut: 401, message: "Ce jeton a été révoqué : demandez-en un nouveau à l'agence.", libelle: "Jeton révoqué" },
  connecteur_prevu: { statut: 403, message: "Votre accès n'est pas encore ouvert : l'agence vous préviendra.", libelle: "Connecteur fermé" },
  connecteur_coupe: { statut: 403, message: "Votre accès est suspendu par l'agence : contactez-la.", libelle: "Connecteur coupé" },
  portee: { statut: 403, message: "Votre jeton ne donne pas accès à ces données : demandez la portée à l'agence.", libelle: "Hors portée" },
  limite: { statut: 429, message: "Trop d'appels en une minute : patientez une minute avant de reprendre.", libelle: "Trop d'appels" },
  requete: { statut: 400, message: "Requête incorrecte.", libelle: "Requête incorrecte" },
  introuvable: { statut: 404, message: "Introuvable.", libelle: "Introuvable" },
  erreur: { statut: 500, message: "Une erreur est survenue : réessayez dans un instant.", libelle: "Erreur" },
};

export type JetonLu = { expire_le: Date; revoque_le: Date | null; portees: string[] };
export type ConnecteurLuPourAppel = { etat: EtatConnecteur; portees: string[] };

/** Pourquoi refuser l'appel (null : il passe). La portée doit figurer au jeton ET au connecteur, à l'heure de l'appel. */
export function refusAppel(c: ConnecteurLuPourAppel, j: JetonLu, portee: Portee, maintenant: Date): MotifRefus | null {
  if (j.revoque_le && j.revoque_le <= maintenant) return "jeton_revoque";
  if (j.expire_le <= maintenant) return "jeton_expire";
  if (c.etat === "prevu") return "connecteur_prevu";
  if (c.etat === "coupe") return "connecteur_coupe";
  if (!j.portees.includes(portee) || !c.portees.includes(portee)) return "portee";
  return null;
}

/** État d'un jeton à l'écran. */
export function etatJeton(j: { expire_le: Date; revoque_le: Date | null }, maintenant: Date): "valable" | "expire" | "revoque" {
  if (j.revoque_le && j.revoque_le <= maintenant) return "revoque";
  return j.expire_le <= maintenant ? "expire" : "valable";
}

// ── Réglages d'un connecteur ──────────────────────────────────────────────

/** Une adresse de service : https, un nom d'hôte (ni adresse IP, ni machine locale). */
export function adresseValable(x: string): boolean {
  let u: URL;
  try {
    u = new URL(x);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || x.length > 500) return false;
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return false;
  if (/^[0-9.]+$/.test(h) || h.includes(":") || h.startsWith("[")) return false;
  return h.includes(".");
}

export const schemaReglage = z.object({
  adresse: z
    .string()
    .trim()
    .transform((x) => x || null)
    .refine((x) => x === null || adresseValable(x), "L'adresse du service doit commencer par https:// et désigner un nom d'hôte (pas d'adresse IP)."),
  authentification: z.enum(["jeton", "certificat", "oauth2"], { message: "Choisissez le mode d'authentification." }),
  frequence: z.enum(["temps_reel", "horaire", "nuit"], { message: "Choisissez la fréquence." }),
  environnement: z.enum(["recette", "production"], { message: "Choisissez l'environnement." }),
  limite_minute: z.coerce
    .number({ message: "La limite d'appels est un nombre." })
    .int("La limite d'appels est un nombre entier.")
    .min(1, "La limite est d'au moins un appel par minute.")
    .max(6000, "La limite est d'au plus 6 000 appels par minute."),
  portees: z.array(z.string()).refine((l) => l.every(estPortee), "Une portée demandée n'existe pas."),
});
export type Reglage = z.infer<typeof schemaReglage>;

export const schemaJeton = z.object({
  libelle: z.string().trim().min(2, "Nommez le jeton (le système ou le serveur qui l'utilisera).").max(160, "Nom trop long : 160 caractères au plus."),
  portees: z
    .array(z.string())
    .min(1, "Cochez au moins une portée.")
    .refine((l) => l.every(estPortee), "Une portée demandée n'existe pas."),
  duree: z.enum(["90", "180", "365"], { message: "Choisissez la durée du jeton." }),
});

// ── Pagination de l'API ───────────────────────────────────────────────────

export const PAR_PAGE_DEFAUT = 50;
export const PAR_PAGE_MAX = 200;

/** Page et taille demandées ; une valeur incorrecte est une erreur de requête (message). */
export function pagination(p: URLSearchParams): { page: number; parPage: number } | string {
  const page = p.get("page") ?? "1";
  const parPage = p.get("par_page") ?? String(PAR_PAGE_DEFAUT);
  if (!/^[1-9][0-9]{0,5}$/.test(page)) return "Le paramètre « page » est un entier à partir de 1.";
  if (!/^[1-9][0-9]{0,3}$/.test(parPage) || Number(parPage) > PAR_PAGE_MAX) {
    return `Le paramètre « par_page » est un entier de 1 à ${PAR_PAGE_MAX}.`;
  }
  return { page: Number(page), parPage: Number(parPage) };
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
