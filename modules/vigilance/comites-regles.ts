import { z } from "zod";
import { date, facultatif, LIBELLES_NATURE_CAS, nombre, texte, type NatureCas } from "@/modules/vigilance/cas-regles";
import type { Parametre } from "@/modules/vigilance/regles";

// Règles pures des MAPI et des comités de vigilance (migration 0031) :
// rapport d'investigation (calqué sur le formulaire d'investigation des MAPI
// de l'OMS, en plus court), saisine d'une instance, avis de l'instance
// (classification réglée), échéances.

// ─── Investigation d'une MAPI ──────────────────────────────────────────────

export const CADRES_VACCINATION = ["routine", "campagne", "autre"] as const;
export type CadreVaccination = (typeof CADRES_VACCINATION)[number];
export const LIBELLES_CADRE_VACCINATION: Record<CadreVaccination, string> = {
  routine: "Vaccination de routine (PEV)",
  campagne: "Campagne de vaccination",
  autre: "Autre (secteur privé, voyage…)",
};

export const CONSTATS = ["conforme", "non_conforme", "non_verifie"] as const;
export type Constat = (typeof CONSTATS)[number];
export const LIBELLES_CONSTAT: Record<Constat, string> = { conforme: "Conforme", non_conforme: "Non conforme", non_verifie: "Non vérifié" };

/** Hypothèse de l'enquêteur ; la classification, elle, revient à l'instance saisie. */
export const HYPOTHESES = ["produit", "qualite", "erreur", "stress", "coincidence", "indeterminee"] as const;
export type Hypothese = (typeof HYPOTHESES)[number];
export const LIBELLES_HYPOTHESE: Record<Hypothese, string> = {
  produit: "Réaction liée au vaccin lui-même",
  qualite: "Défaut de qualité du vaccin",
  erreur: "Erreur de vaccination (conservation, préparation, administration)",
  stress: "Réaction liée au stress de la vaccination",
  coincidence: "Coïncidence",
  indeterminee: "Indéterminée",
};

const jourRequis = (message: string) => z.string({ error: message }).regex(/^\d{4}-\d{2}-\d{2}$/, message);

export const schemaVaccin = z.object({
  nom: texte(2, 200),
  lot: texte(1, 60),
  fabricant: facultatif(2, 200).default(null),
  peremption: date.default(null),
  /** Lot du diluant, pour un vaccin à reconstituer. */
  diluant_lot: facultatif(1, 60).default(null),
});
export type Vaccin = z.infer<typeof schemaVaccin>;

export const schemaRapportInvestigation = z
  .object({
    /** Qui a enquêté sur le terrain (équipe de district, agent de l'agence…). */
    equipe: texte(2, 300),
    debut: jourRequis("Date du début de l'investigation attendue."),
    vaccination: z.object({
      date: jourRequis("Date de la vaccination attendue."),
      lieu: texte(2, 200),
      cadre: z.enum(CADRES_VACCINATION, "Dites dans quel cadre la vaccination a eu lieu."),
    }),
    vaccins: z.array(schemaVaccin).min(1, "Indiquez au moins un vaccin et son lot.").max(10, "Dix vaccins au plus."),
    chaine_froid: z.enum(CONSTATS, "Dites ce que montre la chaîne du froid."),
    chaine_froid_constat: facultatif(3, 2000).default(null),
    pratiques: z.enum(CONSTATS, "Dites ce que montrent les pratiques de vaccination."),
    pratiques_constat: facultatif(3, 2000).default(null),
    /** Personnes vaccinées avec le même lot, au même lieu, le même jour. */
    vaccines_meme_lot: nombre(0, 1_000_000).default(null),
    /** Cas semblables parmi elles (cas groupés). */
    autres_cas: nombre(0, 100_000).default(null),
    prelevements: facultatif(3, 2000).default(null),
    constats: texte(3, 8000),
    hypothese: z.enum(HYPOTHESES, "Donnez l'hypothèse de l'enquêteur."),
    recommandations: facultatif(3, 4000).default(null),
  })
  .superRefine((r, ctx) => {
    if (r.chaine_froid === "non_conforme" && !r.chaine_froid_constat) {
      ctx.addIssue({ code: "custom", path: ["chaine_froid_constat"], message: "Décrivez ce qui n'est pas conforme dans la chaîne du froid." });
    }
    if (r.pratiques === "non_conforme" && !r.pratiques_constat) {
      ctx.addIssue({ code: "custom", path: ["pratiques_constat"], message: "Décrivez ce qui n'est pas conforme dans les pratiques." });
    }
    if (r.autres_cas !== null && r.vaccines_meme_lot !== null && r.autres_cas > r.vaccines_meme_lot) {
      ctx.addIssue({ code: "custom", path: ["autres_cas"], message: "Les cas semblables ne peuvent dépasser les personnes vaccinées avec le même lot." });
    }
  });
export type RapportInvestigation = z.infer<typeof schemaRapportInvestigation>;

/** Contrôles qui dépendent du jour : rien dans le futur, la vaccination précède l'investigation. */
export function controlerRapport(r: RapportInvestigation, jour: string): string | null {
  if (r.vaccination.date > jour) return "La date de la vaccination ne peut pas être dans le futur.";
  if (r.debut > jour) return "Le début de l'investigation ne peut pas être dans le futur.";
  if (r.debut < r.vaccination.date) return "L'investigation commence après la vaccination.";
  for (const v of r.vaccins) {
    if (v.peremption && v.peremption < r.vaccination.date) {
      // Un vaccin périmé au jour de la vaccination est un constat : il se dit dans les pratiques.
      if (r.pratiques !== "non_conforme") return `Le lot ${v.lot} était périmé le jour de la vaccination : dites-le dans les pratiques (non conformes).`;
    }
  }
  return null;
}

export const schemaOuvertureInvestigation = z.object({
  enqueteur: z.uuid("Choisissez l'agent qui conduit l'investigation."),
  consignes: facultatif(3, 2000).default(null),
});
export const schemaMotif = z.object({ motif: texte(3, 500) });

// ─── Saisine et avis d'une instance ────────────────────────────────────────

export const schemaSaisine = z.object({
  instance: z.string().trim().regex(/^[a-z0-9][a-z0-9_]{1,40}$/, "Choisissez l'instance."),
  question: texte(3, 2000),
});

export type Classification = { methode: string; categories: { code: string; libelle: string }[] };

/** Ce qu'une saisine soumet à l'instance : un cas (de sa nature) ou un signal (0032). */
export type NaturePoint = NatureCas | "signal";
export const LIBELLES_NATURE_POINT: Record<NaturePoint, string> = { ...LIBELLES_NATURE_CAS, signal: "Signal" };

/** Les catégories que l'instance emploie : classification des MAPI, imputabilité, ou avis sur un signal. */
export function classificationDuCas(nature: NaturePoint, p: Pick<Parametre, "mapi" | "imputabilite" | "signaux">): Classification {
  if (nature === "signal") return { methode: "Avis sur un signal", categories: p.signaux.avis };
  return nature === "mapi" ? p.mapi : p.imputabilite;
}

export const schemaAvisCas = z.object({
  classification: z.string({ error: "Choisissez la classification." }).trim().min(1, "Choisissez la classification."),
  conclusion: texte(3, 4000),
  recommandation: facultatif(3, 4000).default(null),
});

export function controlerAvisCas(
  brut: unknown,
  c: Classification,
): { ok: true; avis: { code: string; libelle: string; conclusion: string; recommandation: string | null } } | { ok: false; erreur: string } {
  const r = schemaAvisCas.safeParse(brut);
  if (!r.success) return { ok: false, erreur: r.error.issues[0]?.message ?? "Avis incomplet." };
  const k = c.categories.find((x) => x.code === r.data.classification);
  if (!k) return { ok: false, erreur: "Classification inconnue des réglages de la vigilance." };
  return { ok: true, avis: { code: k.code, libelle: k.libelle, conclusion: r.data.conclusion, recommandation: r.data.recommandation } };
}

// ─── Où en est le cas ──────────────────────────────────────────────────────

/** Ce que le cas attend en dehors de son évaluation : une investigation, une instance. */
export type Attente = "investigation" | "saisine" | "inscrit" | null;
export const LIBELLES_ATTENTE: Record<Exclude<Attente, null>, string> = {
  investigation: "Investigation en cours",
  saisine: "Soumis à une instance",
  inscrit: "Inscrit à une séance",
};

/** Le motif du refus de clore un cas qui attend encore quelque chose (nul : rien n'empêche). */
export function empecheClore(a: { investigation: boolean; saisine: boolean }): string | null {
  if (a.investigation) return "Une investigation est en cours : attendez son rapport, ou annulez-la, avant de clore le cas.";
  if (a.saisine) return "Le cas attend l'avis d'une instance : attendez la séance, ou retirez la saisine, avant de le clore.";
  return null;
}
