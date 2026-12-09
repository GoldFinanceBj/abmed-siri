import type { Fonction } from "@/modules/circuits/definition";

// Déclencheurs : un stade du travail métier qui fait franchir une suite du
// circuit d'elle-même, pour que l'agent n'ait pas à pousser le dossier à côté
// de son travail. Le module de la fonction dit quand chacun est atteint ; le
// paramétrage (Paramétrage → Circuits) choisit la suite qu'il fait franchir.
// Pur : lu par le moteur, l'écran de paramétrage et le module.

export type Declencheur = { code: string; libelle: string };

export const DECLENCHEURS: Partial<Record<Fonction, readonly Declencheur[]>> = {
  // Une mission couvre un ou plusieurs établissements : sauf le premier, un
  // stade n'est atteint que lorsque tous les établissements y sont parvenus.
  ri: [
    { code: "releve_commence", libelle: "Premier relevé reçu du terrain" },
    { code: "visites_closes", libelle: "Visite close dans chaque établissement" },
    { code: "preliminaires_remis", libelle: "Rapport préliminaire remis pour chaque établissement" },
    { code: "rapports_conclus", libelle: "Rapport soumis, conclusion retenue, pour chaque établissement" },
    { code: "rapports_diffuses", libelle: "Rapport diffusé pour chaque établissement" },
    { code: "plans_recus", libelle: "Réponse au plan d'actions reçue pour chaque établissement (ou aucun plan attendu)" },
    { code: "complement_demande", libelle: "Information complémentaire demandée à un établissement" },
    { code: "plans_acceptes", libelle: "Plan d'actions accepté pour chaque établissement (ou aucun plan attendu)" },
    { code: "inspections_closes", libelle: "Inspection close dans chaque établissement" },
  ],
  // Demande d'homologation : le demandeur la dépose quand ses pièces
  // obligatoires sont jointes et la redevance réglée (portail ou quittance).
  rs: [{ code: "demande_deposee", libelle: "Demande déposée : pièces obligatoires jointes, redevance réglée" }],
};

export function declencheursDe(f: Fonction | string): readonly Declencheur[] {
  return DECLENCHEURS[f as Fonction] ?? [];
}

export function libelleDeclencheur(f: Fonction | string, code: string): string {
  return declencheursDe(f).find((x) => x.code === code)?.libelle ?? code;
}
