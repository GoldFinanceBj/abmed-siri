import { z } from "zod";

// Registre des essais cliniques (lot 6, #6d ; CT) : états d'un essai, gestes
// du registre (suspendre, reprendre, retirer), rattachement des événements
// indésirables graves (cas de vigilance). Pur : testé seul. Les gestes sont
// dans essais.ts ; l'inscription au registre suit la décision (decisions.ts).

export const STATUTS_ESSAI = ["en_cours", "suspendu", "retire", "termine"] as const;
export type StatutEssai = (typeof STATUTS_ESSAI)[number];

export const LIBELLES_STATUT_ESSAI: Record<StatutEssai, string> = {
  en_cours: "En cours",
  suspendu: "Suspendu",
  retire: "Autorisation retirée",
  termine: "Terminé et archivé",
};

/** Classes des étiquettes (charte v2). */
export const TONS_STATUT_ESSAI: Record<StatutEssai, string> = {
  en_cours: "t-cours",
  suspendu: "t-warn",
  retire: "t-alerte",
  termine: "t-fait",
};

export const NATURES_EVENEMENT_ESSAI = ["autorisation", "modification", "suspension", "reprise", "retrait", "rapport_final"] as const;
export type NatureEvenementEssai = (typeof NATURES_EVENEMENT_ESSAI)[number];

export const LIBELLES_EVENEMENT_ESSAI: Record<NatureEvenementEssai, string> = {
  autorisation: "Autorisation",
  modification: "Modification substantielle",
  suspension: "Suspension",
  reprise: "Reprise",
  retrait: "Retrait de l'autorisation",
  rapport_final: "Rapport final accepté, essai archivé",
};

/** Gestes du registre : d'où à où, et ce qui s'inscrit dans l'histoire de l'essai. */
export const GESTES_ESSAI = {
  suspendre: { libelle: "Suspendre l'essai", de: ["en_cours"], vers: "suspendu", nature: "suspension" },
  reprendre: { libelle: "Lever la suspension", de: ["suspendu"], vers: "en_cours", nature: "reprise" },
  retirer: { libelle: "Retirer l'autorisation", de: ["en_cours", "suspendu"], vers: "retire", nature: "retrait" },
} as const satisfies Record<string, { libelle: string; de: readonly StatutEssai[]; vers: StatutEssai; nature: NatureEvenementEssai }>;
export type GesteEssai = keyof typeof GESTES_ESSAI;
export const CODES_GESTES_ESSAI = Object.keys(GESTES_ESSAI) as [GesteEssai, ...GesteEssai[]];

export function gestesPossibles(statut: StatutEssai): GesteEssai[] {
  return CODES_GESTES_ESSAI.filter((g) => (GESTES_ESSAI[g].de as readonly StatutEssai[]).includes(statut));
}

const date = (quoi: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `${quoi} : date attendue (JJ/MM/AAAA).`);
const schemaGeste = z.object({
  le: date("Date d'effet"),
  motif: z.string().trim().min(3, "Motif : 3 caractères au moins.").max(2000, "Motif : 2 000 caractères au plus."),
});

/** Un geste du registre : possible depuis l'état de l'essai, daté entre l'autorisation et aujourd'hui, motivé. */
export function controlerGesteEssai(
  geste: GesteEssai,
  brut: Record<string, unknown>,
  essai: { statut: StatutEssai; autorise_le: string },
  jour: string,
): { ok: true; le: string; motif: string } | { ok: false; erreur: string } {
  if (!gestesPossibles(essai.statut).includes(geste)) {
    return { ok: false, erreur: `L'essai est « ${LIBELLES_STATUT_ESSAI[essai.statut].toLowerCase()} » : ce geste ne s'y applique pas. Rechargez la page.` };
  }
  const r = schemaGeste.safeParse(brut);
  if (!r.success) return { ok: false, erreur: r.error.issues[0]?.message ?? "Geste incomplet." };
  if (r.data.le > jour) return { ok: false, erreur: "La date d'effet ne peut pas être postérieure à aujourd'hui." };
  if (r.data.le < essai.autorise_le) return { ok: false, erreur: "La date d'effet ne peut pas précéder l'autorisation de l'essai." };
  return { ok: true, le: r.data.le, motif: r.data.motif };
}

/** « vig 2026-12 », « VIG2026-0012 » → « VIG 2026-0012 » ; null si ce n'est pas un numéro de cas. */
export function numeroCas(saisie: string): string | null {
  const m = /^\s*VIG\s*(\d{4})\s*-\s*(\d{1,9})\s*$/i.exec(saisie);
  return m ? `VIG ${m[1]}-${m[2]!.padStart(4, "0")}` : null;
}

/** Numéro d'un essai du registre, tel que saisi : « bj-ec-2026-1 » → « BJ-EC-2026-0001 » ; null sinon. */
export function numeroEssai(saisie: string): string | null {
  const m = /^\s*([A-Z]{2})\s*-\s*EC\s*-\s*(\d{4})\s*-\s*(\d{1,9})\s*$/i.exec(saisie);
  return m ? `${m[1]!.toUpperCase()}-EC-${m[2]}-${m[3]!.padStart(4, "0")}` : null;
}
