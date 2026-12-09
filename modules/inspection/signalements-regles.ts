import { z } from "zod";

// Signalements (IP-POS-0001, flux C1.4 à C1.8) : libellés, états, délais et
// contrôles des saisies. Pur : partagé avec les formulaires, testé seul.

export const ORIGINES = ["public", "professionnel", "operateur", "direction", "administration", "autre"] as const;
export type Origine = (typeof ORIGINES)[number];
export const LIBELLES_ORIGINE: Record<Origine, string> = {
  public: "Particulier ou patient",
  professionnel: "Professionnel de santé",
  operateur: "Établissement pharmaceutique ou titulaire d'AMM",
  direction: "Autre direction de l'agence",
  administration: "Autre administration (douane, police, ministère…)",
  autre: "Autre",
};
/** Ce que le formulaire public propose : les saisines d'une direction ou d'une administration passent par l'agence. */
export const ORIGINES_PUBLIQUES = ["public", "professionnel", "operateur", "autre"] as const satisfies readonly Origine[];

export const CANAUX_SIGNALEMENT = ["formulaire", "courrier", "courriel", "telephone", "sur_place", "saisine_interne"] as const;
export type CanalSignalement = (typeof CANAUX_SIGNALEMENT)[number];
export const LIBELLES_CANAL_SIGNALEMENT: Record<CanalSignalement, string> = {
  formulaire: "Formulaire en ligne",
  courrier: "Courrier",
  courriel: "Courriel",
  telephone: "Téléphone",
  sur_place: "À l'accueil de l'agence",
  saisine_interne: "Saisine interne",
};
/** Ce qu'un agent enregistre pour le compte d'un signalant. */
export const CANAUX_INTERNES = ["courrier", "courriel", "telephone", "sur_place", "saisine_interne"] as const satisfies readonly CanalSignalement[];

export const RISQUES = ["faible", "moyen", "eleve"] as const;
export type Risque = (typeof RISQUES)[number];
export const LIBELLES_RISQUE: Record<Risque, string> = { faible: "Faible", moyen: "Moyen", eleve: "Élevé" };
export const NIVEAU_RISQUE: Record<Risque, string> = { faible: "t-neutre", moyen: "t-warn", eleve: "t-alerte" };

export type EtatSignalement = "a_qualifier" | "classe" | "a_coter" | "investigation" | "transmis";
export const LIBELLES_ETAT_SIGNALEMENT: Record<EtatSignalement, string> = {
  a_qualifier: "À qualifier",
  classe: "Non recevable",
  a_coter: "Recevable, à coter",
  investigation: "Investigation",
  transmis: "Résultats transmis",
};
export const NIVEAU_ETAT_SIGNALEMENT: Record<EtatSignalement, string> = {
  a_qualifier: "t-warn",
  classe: "t-neutre",
  a_coter: "t-cours",
  investigation: "t-cours",
  transmis: "t-fait",
};
/** Ce que voit le signalant sur la page de suivi : un état en clair, rien de l'instruction. */
export const ETAT_POUR_LE_SIGNALANT: Record<EtatSignalement, string> = {
  a_qualifier: "Reçu : votre signalement va être examiné.",
  classe: "Examiné : il n'a pas été retenu pour une enquête de l'agence.",
  a_coter: "Retenu : il est pris en charge par l'inspection.",
  investigation: "Retenu : une enquête de l'inspection est en cours.",
  transmis: "Traité : l'enquête est terminée et ses résultats ont été transmis au service compétent.",
};

export const JALONS_SIGNALEMENT = ["Reçu", "Recevable", "Coté, investigation", "Transmis"] as const;

export function etatSignalement(s: { recevable: boolean | null; cote_le: unknown; transmis_le: unknown }): EtatSignalement {
  if (s.recevable === null) return "a_qualifier";
  if (!s.recevable) return "classe";
  if (s.transmis_le) return "transmis";
  return s.cote_le ? "investigation" : "a_coter";
}

/** Rang du jalon atteint (0 : reçu … 4 : transmis). */
export function jalonSignalement(e: EtatSignalement): number {
  return { a_qualifier: 0, classe: 1, a_coter: 1, investigation: 2, transmis: 4 }[e];
}

const HEURE_MS = 3_600_000;
export const SIGNALEMENT_DEFAUT = { recevabilite_heures: 24, transmission_heures: 72 };
export const ajouterHeures = (d: Date, h: number) => new Date(d.getTime() + h * HEURE_MS);

const duree = (ms: number) => {
  const h = Math.floor(Math.abs(ms) / HEURE_MS);
  if (h >= 48) return `${Math.floor(h / 24)} j${h % 24 ? ` ${h % 24} h` : ""}`;
  if (h >= 1) return `${h} h`;
  return `${Math.max(1, Math.round(Math.abs(ms) / 60_000))} min`;
};

/** L'échéance qui court, dite en clair, avec sa teinte. */
export function echeanceSignalement(
  s: { recevable: boolean | null; cote_le: unknown; transmis_le: unknown; recevabilite_avant: Date; transmission_avant: Date | null },
  maintenant: Date,
): { texte: string; niveau: string } | null {
  const e = etatSignalement(s);
  if (e === "a_qualifier") {
    const reste = s.recevabilite_avant.getTime() - maintenant.getTime();
    return reste < 0
      ? { texte: `recevabilité en retard de ${duree(reste)}`, niveau: "t-alerte" }
      : { texte: `recevabilité : reste ${duree(reste)}`, niveau: reste < 4 * HEURE_MS ? "t-alerte" : "t-warn" };
  }
  if (e === "investigation" && s.transmission_avant) {
    const reste = s.transmission_avant.getTime() - maintenant.getTime();
    return reste < 0
      ? { texte: `transmission en retard de ${duree(reste)}`, niveau: "t-alerte" }
      : { texte: `résultats à transmettre : reste ${duree(reste)}`, niveau: reste < 12 * HEURE_MS ? "t-warn" : "t-cours" };
  }
  if (e === "a_coter") return { texte: "à coter pour ouvrir l'investigation", niveau: "t-cours" };
  return null;
}

/** La même échéance, sur une ligne lue par le module (champs nommés à la manière de l'application). */
export const echeanceDeLigne = (
  x: { recevable: boolean | null; coteLe: Date | null; transmisLe: Date | null; recevabiliteAvant: Date; transmissionAvant: Date | null },
  maintenant: Date,
) =>
  echeanceSignalement(
    { recevable: x.recevable, cote_le: x.coteLe, transmis_le: x.transmisLe, recevabilite_avant: x.recevabiliteAvant, transmission_avant: x.transmissionAvant },
    maintenant,
  );

// ─── Saisies ───────────────────────────────────────────────────────────────

const texte = (min: number, max: number) => z.string().trim().min(min, `${min} caractères au moins.`).max(max, `${max} caractères au plus.`);
const facultatif = (min: number, max: number) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), texte(min, max).nullable().default(null));
const date = z.preprocess(
  (v) => (v === "" || v === undefined ? null : v),
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date attendue au format JJ/MM/AAAA.").nullable().default(null),
);

const commun = {
  objet: texte(3, 200),
  lieu: texte(2, 300),
  commune: facultatif(2, 100),
  produit: facultatif(2, 300),
  faits_le: date,
  description: texte(10, 4000),
  signalant_nom: facultatif(2, 200),
  signalant_contact: facultatif(3, 200),
};

/** Le formulaire public. Le champ `site_web`, caché, n'est rempli que par un robot. */
export const schemaSignalementPublic = z.object({
  origine: z.enum(ORIGINES_PUBLIQUES, "Dites qui vous êtes."),
  ...commun,
  site_web: z.string().max(0, "Envoi refusé.").default(""),
});
export type SignalementPublic = z.infer<typeof schemaSignalementPublic>;

/** Un signalement reçu par un autre canal, saisi par un agent. */
export const schemaSignalementInterne = z.object({
  origine: z.enum(ORIGINES, "Choisissez l'origine du signalement."),
  canal: z.enum(CANAUX_INTERNES, "Choisissez le canal de réception."),
  ...commun,
  etablissement: z.preprocess((v) => (v === "" ? null : v), z.uuid().nullable().default(null)),
});
export type SignalementInterne = z.infer<typeof schemaSignalementInterne>;

export const schemaRecevabilite = z
  .object({
    decision: z.enum(["recevable", "non_recevable"], "Dites si le signalement est recevable."),
    motif: facultatif(3, 2000),
  })
  .superRefine((x, ctx) => {
    if (x.decision === "non_recevable" && !x.motif) {
      ctx.addIssue({ code: "custom", path: ["motif"], message: "Un signalement non recevable se motive : dites pourquoi (3 caractères au moins)." });
    }
  });

export const schemaCotation = z.object({
  risque: z.enum(RISQUES, "Cotez le risque : faible, moyen ou élevé."),
  qualification: texte(3, 4000),
});

export const schemaTransmission = z.object({
  direction: z.uuid("Choisissez la direction destinataire."),
  resultats: texte(3, 4000),
});

/** Une date des faits dans le futur est une erreur de saisie. */
export function controlerFaits(faits: string | null, jour: string): string | null {
  return faits && faits > jour ? "La date des faits ne peut pas être dans le futur." : null;
}

/** Numéro de suivi lu dans une adresse (« 2026-031 ») ou saisi (« SIG 2026-031 »). */
export function numeroDeSaisie(s: string): string | null {
  const m = /^(?:SIG[\s-]*)?(\d{4})-(\d{3,})$/i.exec(s.trim());
  return m ? `SIG ${m[1]}-${m[2]}` : null;
}
export const slugSignalement = (numero: string) => numero.replace(/^SIG /, "");
