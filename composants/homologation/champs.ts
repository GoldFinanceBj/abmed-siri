import type { Champ } from "@/composants/formulaire";
import type { Nomenclatures } from "@/modules/referentiels/referentiels";
import { choix } from "@/modules/referentiels/referentiels";
import type { TypeDemande } from "@/modules/homologation/regles";
import { PREFIXE_CHAMP } from "@/modules/homologation/saisie";

// Champs du formulaire de dépôt : identification du produit (toujours la même)
// et champs propres au type, tels que l'agence les a réglés. Les noms suivent
// modules/homologation/saisie.ts, qui relit l'envoi.

/** Identification du produit déclaré (première autorisation, autorisation temporaire). */
export function champsProduit(lignes: number): Champ[] {
  const substances: Champ[] = [];
  for (let k = 1; k <= lignes; k++) {
    substances.push(
      { nom: `dci_${k}`, libelle: k === 1 ? "Substance active (DCI)" : `Substance ${k} (DCI)`, requis: k === 1, span: 6, exemple: k === 1 ? "Amoxicilline" : undefined },
      { nom: `dosage_${k}`, libelle: "Dosage", type: "decimal", span: 3, exemple: k === 1 ? "500" : undefined },
      { nom: `unite_${k}`, libelle: "Unité", span: 3, exemple: k === 1 ? "mg" : undefined },
    );
  }
  return [
    { titre: "Le produit", aide: "Tel qu'il figurera sur l'autorisation. SIRI vérifie qu'aucune AMM ni demande n'existe déjà pour ce produit." },
    { nom: "nom", libelle: "Nom du produit", requis: true, exemple: "Amoxal 500 mg" },
    { nom: "forme", libelle: "Forme pharmaceutique", requis: true, exemple: "Gélule" },
    { nom: "voie", libelle: "Voie d'administration", exemple: "Orale" },
    { nom: "code_atc", libelle: "Code ATC", exemple: "J01CA04", aide: "Facultatif ; l'agence le vérifie." },
    { titre: "Composition", aide: "Une ligne par substance active ; les lignes vides sont ignorées." },
    ...substances,
    { nom: "presentations", libelle: "Présentations", type: "zone", aide: "Une par ligne.", exemple: "Boîte de 12 gélules sous plaquettes" },
    { titre: "Le fabricant" },
    { nom: "fab_raison_sociale", libelle: "Raison sociale", requis: true },
    { nom: "fab_pays", libelle: "Pays", requis: true, span: 3, max: 2, exemple: "IN", aide: "Code à deux lettres." },
    { nom: "fab_site", libelle: "Site de fabrication", span: 9, exemple: "Ville, adresse du site" },
  ];
}

/** Champs propres au type de demande (Paramétrage → Homologation → Types). */
export function champsDuType(t: Pick<TypeDemande, "champs" | "libelle">, n: Nomenclatures): Champ[] {
  if (!t.champs.length) return [];
  return [
    { titre: `Formulaire « ${t.libelle} »` },
    ...t.champs.map((c): Champ => {
      // Un champ obligatoire ne l'est qu'au dépôt : le brouillon s'enregistre incomplet.
      const aide = [c.aide, c.obligatoire ? "Obligatoire pour déposer." : ""].filter(Boolean).join(" ");
      const commun = { nom: PREFIXE_CHAMP + c.code, libelle: c.libelle, aide: aide || undefined };
      switch (c.nature) {
        case "texte_long":
          return { ...commun, type: "zone" };
        case "nombre":
          return { ...commun, type: "decimal" };
        case "date":
          return { ...commun, type: "date" };
        case "oui_non":
          return { ...commun, type: "case" };
        case "liste":
          return { ...commun, type: "choix", options: c.liste ? choix(n, c.liste) : [], vide: "Choisir…" };
        default:
          return commun;
      }
    }),
  ];
}

/** Listes de nomenclature citées par les champs du type. */
export function listesDuType(t: Pick<TypeDemande, "champs">): string[] {
  return [...new Set(t.champs.flatMap((c) => (c.liste ? [c.liste] : [])))];
}
