import type { Parametre, TypeDemarche } from "@/modules/demarches/regles";

// Réglages d'EXEMPLE des démarches des six autres fonctions (lot 6), repris
// de la maquette validée et des procédures de référence cartographiées. Ils
// servent aux tests et de point de départ au premier brouillon : rien n'est
// en vigueur tant que l'agence n'a pas relu et publié ses propres valeurs.
// Les circuits nommés sont ceux de modules/demarches/circuit-exemple.ts.

const p = (code: string, libelle: string, obligatoire = true, aide = "") => ({ code, libelle, obligatoire, aide });
const c = (code: string, libelle: string, nature: TypeDemarche["champs"][number]["nature"], obligatoire = true, aide = "", liste: string | null = null) =>
  ({ code, libelle, nature, liste, obligatoire, aide });

type Base = Omit<TypeDemarche, "pieces" | "champs" | "aide" | "etablissement" | "produit" | "organisation" | "acte"> &
  Partial<Pick<TypeDemarche, "pieces" | "champs" | "aide" | "etablissement" | "produit" | "organisation" | "acte">>;
const t = (x: Base): TypeDemarche => ({
  organisation: "requise",
  etablissement: "aucune",
  produit: "aucune",
  pieces: [],
  champs: [],
  aide: "",
  acte: null,
  ...x,
});

export const PARAMETRE_EXEMPLE: Parametre = {
  types: [
    // ── Licences et autorisations (LI) ──
    t({
      code: "ouverture_etablissement",
      libelle: "Ouverture d'un établissement pharmaceutique",
      fonction: "li",
      circuit: "demarche-licence",
      en_ligne: true,
      effet: "ouverture_etablissement",
      champs: [
        c("nom", "Nom de l'établissement", "texte"),
        c("categorie", "Catégorie", "liste", true, "", "categorie_etablissement"),
        c("adresse", "Adresse", "texte_long"),
        c("commune", "Commune", "texte"),
        c("responsable", "Pharmacien responsable", "texte", true, "Nom et prénom, numéro d'inscription à l'Ordre."),
      ],
      pieces: [
        p("demande", "Demande adressée au ministre"),
        p("diplome", "Diplôme de pharmacien du responsable"),
        p("ordre", "Attestation d'inscription à l'Ordre des pharmaciens"),
        p("plans", "Plan de situation et plan des locaux"),
        p("casier", "Extrait de casier judiciaire du responsable"),
      ],
      aide: "La demande est instruite après l'avis de l'Ordre et une inspection de conformité des locaux.",
    }),
    t({
      code: "transfert_etablissement",
      libelle: "Transfert d'un établissement",
      fonction: "li",
      circuit: "demarche-licence",
      en_ligne: true,
      etablissement: "requise",
      effet: "transfert_etablissement",
      champs: [c("adresse", "Nouvelle adresse", "texte_long"), c("commune", "Commune", "texte"), c("motif", "Motif du transfert", "texte_long", false)],
      pieces: [p("demande", "Demande de transfert"), p("plans", "Plan de situation et plan des nouveaux locaux")],
    }),
    t({
      code: "fermeture_etablissement",
      libelle: "Fermeture d'un établissement",
      fonction: "li",
      circuit: "demarche-licence",
      en_ligne: true,
      etablissement: "requise",
      effet: "fermeture_etablissement",
      champs: [c("date", "Date de fermeture prévue", "date"), c("motif", "Motif", "texte_long")],
      pieces: [p("demande", "Déclaration de fermeture"), p("stock", "Inventaire et devenir du stock", false)],
    }),
    t({
      code: "licence_responsable",
      libelle: "Licence du pharmacien responsable",
      fonction: "li",
      circuit: "demarche-licence",
      en_ligne: true,
      etablissement: "requise",
      effet: "licence_responsable",
      champs: [c("pharmacien", "Pharmacien responsable", "texte"), c("inscription", "Numéro d'inscription à l'Ordre", "texte")],
      pieces: [p("diplome", "Diplôme de pharmacien"), p("ordre", "Attestation d'inscription à l'Ordre"), p("contrat", "Contrat ou acte de nomination")],
    }),
    t({
      code: "autorisation_importation",
      libelle: "Autorisation d'importation",
      fonction: "li",
      circuit: "demarche-importation",
      en_ligne: true,
      effet: "autorisation_importation",
      champs: [
        c("provenance", "Pays de provenance", "texte"),
        c("entree", "Point d'entrée", "texte", true, "Port, aéroport ou poste frontalier."),
        c("arrivee", "Date d'arrivée prévue", "date", false),
      ],
      pieces: [p("proforma", "Facture pro forma"), p("certificats", "Certificats d'analyse des lots", false)],
      aide: "Chaque ligne de produit est contrôlée au regard des AMM en vigueur.",
    }),
    // ── Surveillance du marché (MC) ──
    t({
      code: "campagne_prelevement",
      libelle: "Campagne de prélèvement",
      fonction: "mc",
      circuit: "demarche-prelevement",
      en_ligne: false,
      organisation: "aucune",
      effet: "campagne_prelevement",
      champs: [c("periode", "Période", "texte", true, "Par exemple : mars 2026."), c("zones", "Départements ou zones", "texte_long"), c("cibles", "Produits ciblés", "texte_long")],
    }),
    t({
      code: "plainte_qualite",
      libelle: "Plainte sur la qualité d'un produit",
      fonction: "mc",
      circuit: "demarche-plainte",
      en_ligne: true,
      organisation: "facultative",
      produit: "facultative",
      effet: "plainte_qualite",
      champs: [c("designation", "Produit concerné", "texte", true, "Nom, dosage et forme tels qu'ils figurent sur la boîte."), c("lot", "Numéro de lot", "texte", false), c("constat", "Ce qui a été constaté", "texte_long"), c("lieu", "Lieu d'achat ou de délivrance", "texte", false)],
      pieces: [p("photo", "Photographie du produit", false)],
    }),
    // ── Laboratoire (LT) ──
    t({
      code: "analyse",
      libelle: "Demande d'analyse",
      fonction: "lt",
      circuit: "demarche-analyse",
      en_ligne: false,
      organisation: "aucune",
      produit: "facultative",
      effet: "analyse",
      champs: [
        c("origine", "Dossier d'origine", "texte", false, "Numéro du dossier de la fonction qui demande l'analyse."),
        c("echantillons", "Nombre d'échantillons", "nombre"),
        c("lot", "Numéro de lot", "texte", false),
        c("essais", "Essais demandés", "texte_long"),
      ],
    }),
    // ── Essais cliniques (CT) ──
    t({
      code: "autorisation_essai",
      libelle: "Autorisation d'essai clinique",
      fonction: "ct",
      circuit: "demarche-essai",
      en_ligne: true,
      effet: "autorisation_essai",
      champs: [
        c("titre", "Titre de l'essai", "texte_long"),
        c("titre_public", "Titre en langage courant", "texte", false, "Publié au registre des essais."),
        c("phase", "Phase", "texte", true, "I, II, III ou IV."),
        c("produit", "Produit expérimental", "texte"),
        c("pathologie", "Pathologie ou indication", "texte", false),
        c("participants", "Nombre de participants prévus", "nombre"),
        c("sites", "Sites de l'essai", "texte_long"),
        c("investigateur", "Investigateur principal", "texte"),
        c("fin_prevue", "Fin prévue de l'essai", "date", false),
      ],
      pieces: [
        p("protocole", "Protocole de l'essai"),
        p("brochure", "Brochure de l'investigateur"),
        p("consentement", "Formulaire de consentement"),
        p("assurance", "Attestation d'assurance"),
        p("ethique", "Avis du comité d'éthique", false, "S'il a déjà été rendu."),
      ],
    }),
    t({
      code: "essai_urgence",
      libelle: "Autorisation d'essai en urgence",
      fonction: "ct",
      circuit: "demarche-essai-urgence",
      en_ligne: true,
      effet: "essai_urgence",
      champs: [
        c("titre", "Titre de l'essai", "texte_long"),
        c("phase", "Phase", "texte", true, "I, II, III ou IV."),
        c("produit", "Produit expérimental", "texte"),
        c("pathologie", "Urgence de santé publique visée", "texte"),
        c("participants", "Nombre de participants prévus", "nombre"),
        c("sites", "Sites de l'essai", "texte_long"),
        c("investigateur", "Investigateur principal", "texte"),
        c("fin_prevue", "Terme demandé de l'autorisation", "date"),
      ],
      pieces: [
        p("protocole", "Protocole de l'essai"),
        p("justification", "Justification de l'urgence"),
        p("ethique", "Avis du comité d'éthique, même provisoire"),
      ],
      aide: "Réservée aux urgences de santé publique : l'instruction est resserrée, l'autorisation porte un terme.",
    }),
    t({
      code: "modification_essai",
      libelle: "Modification substantielle d'un essai",
      fonction: "ct",
      circuit: "demarche-essai",
      en_ligne: true,
      effet: "modification_essai",
      champs: [c("essai", "Numéro de l'essai autorisé", "texte"), c("modification", "Modification demandée", "texte_long")],
      pieces: [p("protocole", "Protocole modifié"), p("justification", "Justification de la modification")],
    }),
    t({
      code: "rapport_final_essai",
      libelle: "Rapport final d'un essai",
      fonction: "ct",
      circuit: "demarche-rapport-essai",
      en_ligne: true,
      effet: "rapport_final_essai",
      champs: [
        c("essai", "Numéro de l'essai autorisé", "texte"),
        c("fin", "Date de fin de l'essai", "date"),
        c("resultats", "Résumé des résultats", "texte_long", true, "Publié au registre des essais."),
      ],
      pieces: [p("rapport", "Rapport final")],
    }),
    // ── Libération de lots (LR) ──
    t({
      code: "liberation_lot",
      libelle: "Libération d'un lot de vaccin",
      fonction: "lr",
      circuit: "demarche-lot",
      en_ligne: true,
      produit: "requise",
      effet: "liberation_lot",
      champs: [
        c("lot", "Numéro de lot", "texte"),
        c("fabrication", "Date de fabrication", "date"),
        c("peremption", "Date de péremption", "date"),
        c("doses", "Nombre de doses", "nombre"),
      ],
      pieces: [
        p("protocole", "Protocole résumé de production et de contrôle"),
        p("certificat_origine", "Certificat de libération de l'autorité du pays de fabrication"),
      ],
    }),
    // ── Système réglementaire (NRS) ──
    t({
      code: "texte_reglementaire",
      libelle: "Texte réglementaire ou décision",
      fonction: "nrs",
      circuit: "demarche-texte",
      en_ligne: false,
      organisation: "aucune",
      effet: "texte_reglementaire",
      champs: [
        c("nature", "Nature du texte", "texte", true, "Loi, décret, arrêté, décision, directive, ligne directrice, procédure, manuel qualité, plan stratégique…"),
        c("titre", "Intitulé", "texte_long"),
        c("reference", "Référence", "texte", false),
        c("resume", "Résumé", "texte_long"),
      ],
      pieces: [p("texte", "Texte signé", false, "Joint avant la publication.")],
    }),
    t({
      code: "reclamation",
      libelle: "Réclamation",
      fonction: "nrs",
      circuit: "demarche-reclamation",
      en_ligne: true,
      organisation: "facultative",
      effet: "reclamation",
      champs: [c("objet", "Objet de la réclamation", "texte"), c("expose", "Exposé", "texte_long"), c("dossier", "Dossier concerné", "texte", false)],
    }),
  ],
};
