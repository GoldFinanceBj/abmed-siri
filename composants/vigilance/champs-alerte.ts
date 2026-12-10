import type { Champ } from "@/composants/formulaire";
import { LIBELLES_NATURE_ALERTE, LIBELLES_ORIGINE_ALERTE, NATURES_ALERTE, ORIGINES_ALERTE } from "@/modules/vigilance/alertes-regles";

// Champs de la rédaction d'une alerte qualité (nouvelle alerte, reprise du
// brouillon) : ce que verra le public d'abord, puis la mesure, l'origine et
// la note interne.

export function champsAlerte(mesures: { code: string; libelle: string }[], produits: { id: string; libelle: string }[]): Champ[] {
  return [
    { titre: "Ce que verra le public", aide: "Titre, produit, lots, constat et conduite à tenir paraissent sur la page publique « Alertes » si l'alerte y est publiée." },
    {
      nom: "nature",
      libelle: "Nature",
      type: "choix",
      requis: true,
      vide: "Choisir…",
      options: NATURES_ALERTE.map((n) => ({ code: n, libelle: LIBELLES_NATURE_ALERTE[n] })),
      span: 4,
    },
    { nom: "titre", libelle: "Titre", requis: true, max: 200, exemple: "Artésunate 60 mg falsifié, lots AR2405 et AR2406", span: 8 },
    {
      nom: "designation",
      libelle: "Produit tel qu'il circule",
      requis: true,
      max: 300,
      exemple: "Artésunate 60 mg, poudre pour solution injectable, boîte d'un flacon",
      large: true,
      aide: "Nom, dosage, forme et conditionnement tels qu'ils figurent sur l'emballage saisi.",
    },
    {
      nom: "produit",
      libelle: "Produit du référentiel (facultatif)",
      type: "choix",
      vide: "Aucun : produit absent du référentiel",
      options: produits.map((p) => ({ code: p.id, libelle: p.libelle })),
      large: true,
      aide: "Le produit autorisé que le produit falsifié imite, ou celui dont des lots sont non conformes.",
    },
    { nom: "lots", libelle: "Numéros de lot", type: "zone", max: 4000, exemple: "AR2405, AR2406", span: 6, aide: "Séparés par des virgules ; laissez vide si les lots ne sont pas connus." },
    { nom: "fabricant", libelle: "Fabricant déclaré (facultatif)", max: 300, exemple: "Tel qu'il figure sur l'emballage", span: 6 },
    { nom: "description", libelle: "Ce qui est constaté", type: "zone", requis: true, max: 4000, large: true, exemple: "Analyse du laboratoire : aucune trace de principe actif ; emballage imitant celui du titulaire." },
    { nom: "conseil", libelle: "Conduite à tenir", type: "zone", requis: true, max: 2000, large: true, exemple: "Ne pas utiliser. Rapportez le produit à votre pharmacie. Professionnels : retirez les lots et mettez-les en quarantaine." },
    { titre: "Mesure et origine" },
    { nom: "mesure", libelle: "Mesure demandée", type: "choix", requis: true, vide: "Choisir…", options: mesures, span: 6 },
    {
      nom: "origine",
      libelle: "D'où vient l'alerte",
      type: "choix",
      requis: true,
      vide: "Choisir…",
      options: ORIGINES_ALERTE.map((o) => ({ code: o, libelle: LIBELLES_ORIGINE_ALERTE[o] })),
      span: 6,
    },
    { nom: "signal", libelle: "Numéro du signal (si un signal)", max: 40, exemple: "SIG 2026-03", span: 4 },
    { nom: "cas", libelle: "Numéro du cas (si un cas)", max: 40, exemple: "VIG 2026-0012", span: 4 },
    { nom: "precision", libelle: "Précision (facultatif)", max: 300, exemple: "Rapport d'analyse, alerte de l'OMS…", span: 4 },
    { titre: "Pour l'agence seulement" },
    { nom: "note_interne", libelle: "Note interne (jamais publiée)", type: "zone", max: 4000, large: true },
  ];
}
