import { LIBELLES_CONCLUSION_EXPERT, type ConclusionExpert } from "@/modules/homologation/instruction-regles";

// Étiquettes partagées des écrans de la commission (serveur et navigateur).

export const TAG_STATUT = { fait: "t-fait", cours: "t-cours", warn: "t-warn", neutre: "t-neutre" } as const;
export const TAG_AVIS = { fait: "t-fait", warn: "t-warn", crit: "t-alerte" } as const;

/** Conclusions des rapports d'expertise, en clair : « favorable · favorable sous réserve ». */
export function conclusionsDesExperts(l: readonly { conclusion: string | null }[]): string {
  return l.map((x) => (x.conclusion ? (LIBELLES_CONCLUSION_EXPERT[x.conclusion as ConclusionExpert] ?? x.conclusion).toLowerCase() : "transmis")).join(" · ");
}
