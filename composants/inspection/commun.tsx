import { formatDate } from "@/lib/format";
import type { LigneMission } from "@/modules/inspection/missions";
import { LIBELLES_STATUT_MISSION } from "@/modules/inspection/programmation";

// Petits éléments communs aux écrans de l'inspection.

/** « 11/01/2027 » ou « 11/01 → 12/01/2027 ». */
export function periode(debut: string, fin: string): string {
  if (debut === fin) return formatDate(debut);
  const d = formatDate(debut);
  return `${debut.slice(0, 4) === fin.slice(0, 4) ? d.slice(0, 5) : d} → ${formatDate(fin)}`;
}

/** Où en est la mission : à valider, à revoir, annulée, ou l'étape de son dossier. */
export function AvancementMission({ m }: { m: Pick<LigneMission, "statut" | "dossier"> }) {
  if (m.statut === "validee" && m.dossier) {
    const classe = m.dossier.statut === "en_cours" ? "t-cours" : m.dossier.statut === "clos" ? "t-fait" : "t-neutre";
    return <span className={`v-tag ${classe}`}>{m.dossier.statut === "en_cours" ? m.dossier.etapeLibelle : m.dossier.statut === "clos" ? "Close" : "Abandonnée"}</span>;
  }
  const classe = m.statut === "a_valider" ? "t-warn" : m.statut === "a_revoir" ? "t-alerte" : "t-neutre";
  return <span className={`v-tag ${classe}`}>{LIBELLES_STATUT_MISSION[m.statut]}</span>;
}
