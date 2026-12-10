import { randomInt } from "node:crypto";
import { encode } from "uqr";

// Modèles de documents : HTML écrit par l'agence (Paramétrage → Modèles), avec
// des champs entre doubles accolades, remplis depuis le dossier. Pur : testé
// seul. Le HTML d'un modèle est contrôlé à l'enregistrement ; les valeurs
// sont toujours échappées.

/** Champs que tout modèle peut employer, avec leur libellé pour l'écran de paramétrage. */
export const CHAMPS = {
  "agence.nom": "Nom de l'agence",
  "agence.sigle": "Sigle de l'agence",
  "agence.pays": "Pays",
  "document.numero": "Numéro du document",
  "document.date": "Date du document (JJ/MM/AAAA)",
  "document.titre": "Titre du document",
  "document.code": "Code de vérification",
  "dossier.numero": "Numéro du dossier",
  "dossier.objet": "Objet du dossier",
  "dossier.fonction": "Fonction réglementaire",
  "dossier.date_depot": "Date de dépôt (JJ/MM/AAAA)",
  "dossier.etape": "Étape atteinte",
  "dossier.decision": "Décision prise (libellé de l'action)",
  "dossier.motif": "Motif de la décision",
  "demandeur.nom": "Nom du demandeur",
  "organisation.raison_sociale": "Raison sociale de l'organisation",
  "organisation.sigle": "Sigle de l'organisation",
  "organisation.adresse": "Adresse de l'organisation",
  "organisation.ville": "Ville de l'organisation",
  "organisation.pays": "Pays de l'organisation",
  "produit.nom": "Nom du produit",
  "produit.forme": "Forme pharmaceutique",
  "produit.voie": "Voie d'administration",
  "produit.code_atc": "Code ATC",
  "produit.substances": "Substances et dosages",
  "produit.fabricant": "Fabricant et site de fabrication",
  "produit.presentations": "Présentations (une par ligne)",
  "etablissement.nom": "Nom de l'établissement",
  "etablissement.categorie": "Catégorie de l'établissement",
  "etablissement.adresse": "Adresse de l'établissement",
  "etablissement.commune": "Commune",
  "etablissement.departement": "Département",
  "etablissement.responsable": "Responsable de l'établissement",
  "inspection.reference": "Référence de la mission d'inspection",
  "inspection.type": "Type d'inspection",
  "inspection.dates": "Dates de l'inspection",
  "inspection.fin": "Fin de l'inspection (JJ/MM/AAAA)",
  "inspection.inspecteurs": "Équipe d'inspection",
  "inspection.inspecteur_principal": "Inspecteur principal",
  "inspection.equipe": "Équipe d'inspection (un inspecteur par ligne)",
  "inspection.format": "Format de l'inspection (sur site, à distance, documentaire)",
  "inspection.etablissements": "Établissements à inspecter (un par ligne)",
  "rapport.conclusion": "Conclusion du rapport",
  "rapport.suite": "Suite prévue pour cette conclusion",
  "rapport.niveau_risque": "Niveau de risque",
  "rapport.observations": "Observations du rapport",
  "rapport.motivation": "Motivation de la conclusion",
  "rapport.ecarts": "Écarts relevés (un par ligne)",
  "rapport.nombre_ecarts": "Nombre d'écarts par gravité",
  "rapport.presents": "Présents aux réunions d'ouverture et de clôture (un par ligne)",
  "rapport.documents": "Documents demandés sur site et leur état (un par ligne)",
  "rapport.approuve_le": "Date d'approbation du rapport (JJ/MM/AAAA)",
  "rapport.approuve_par": "Qui a approuvé le rapport",
  "plan.reponse_jours": "Délai de réponse au rapport (jours)",
  "plan.complement_jours": "Délai pour compléter (jours)",
  "plan.echeance": "Date limite de réponse (JJ/MM/AAAA)",
  "plan.relances": "Nombre de relances",
  "plan.ecarts_a_completer": "Écarts à compléter, avec les observations",
  "plan.actions": "Actions retenues (une par ligne)",
  "plan.suivi": "Inspection de suivi (mention)",
  "decision.motivation": "Fondement et motivation de la décision",
  "decision.suites": "Suites décidées (une par ligne)",
  "decision.reference": "Numéro de la décision",
  "decision.signee_le": "Date de signature de la décision (JJ/MM/AAAA)",
  "certificat.perimetre": "Activités couvertes par le certificat",
  "certificat.validite_mois": "Durée de validité du certificat (mois)",
  "saisine.destinataire": "Destinataire de la transmission",
  "saisine.suite": "Suite transmise",
  "saisine.pieces": "Pièces communiquées (une par ligne)",
  "mesure.numero": "Numéro de la mesure conservatoire",
  "mesure.type": "Mesure prise",
  "mesure.objet": "Produits, lots ou zones visés",
  "mesure.scelles": "Scellés apposés",
  "mesure.prise_le": "Date et heure de la mesure",
  "mesure.inspecteur": "Inspecteur qui a pris la mesure",
  "mesure.opj": "Appui d'un officier de police judiciaire (mention)",
  "mesure.signatures": "Signatures recueillies sur la tablette (une par ligne)",
  "mesure.decision_avant": "Date limite de la décision du directeur général (JJ/MM/AAAA)",
  "acte.autorisation": "Autorisation délivrée (libellé)",
  "acte.sigle": "Sigle de l'autorisation (AMM, EUA…)",
  "acte.numero": "Numéro de l'autorisation",
  "acte.validite": "Durée de validité de l'autorisation (« 5 ans »)",
  "acte.delivree_le": "Date de délivrance de l'autorisation visée (JJ/MM/AAAA)",
  "acte.expire_le": "Fin de validité de l'autorisation visée (JJ/MM/AAAA)",
  "acte.instance": "Instance qui a rendu l'avis",
  "acte.seance": "Date de la séance de l'instance (JJ/MM/AAAA)",
  "acte.avis": "Avis de l'instance",
  "acte.variation": "Nature de la variation retenue",
  "acte.objet": "Objet de la variation ou de la mesure",
  "acte.prix": "Prix grossiste hors taxe retenu",
  "acte.prix_precedent": "Prix grossiste hors taxe en vigueur jusque-là",
  "acte.mesure_duree": "Durée de la suspension (« 6 mois », « jusqu'à levée »)",
  "acte.origine": "Origine de la mesure",
  "acte.observations": "Motivation ou observations de l'acte",
  "agent.nom": "Agent qui a produit le document",
} as const;

export type Champ = keyof typeof CHAMPS;

/** Familles de champs, dans l'ordre de l'écran de paramétrage. */
export const FAMILLES_CHAMPS: [prefixe: string, libelle: string][] = [
  ["document", "Document"],
  ["dossier", "Dossier"],
  ["demandeur", "Demandeur"],
  ["organisation", "Organisation (titulaire, demandeur)"],
  ["produit", "Produit"],
  ["etablissement", "Établissement"],
  ["inspection", "Inspection"],
  ["rapport", "Rapport d'inspection"],
  ["plan", "Plan d'actions"],
  ["decision", "Décision de l'inspection"],
  ["certificat", "Certificat de conformité"],
  ["saisine", "Transmission (procureur, ordre)"],
  ["mesure", "Mesure conservatoire et procès-verbal"],
  ["acte", "Acte d'homologation (AMM, renouvellement, variation, prix, suspension)"],
  ["agence", "Agence"],
  ["agent", "Agent"],
];

/**
 * Valeurs d'un dossier fictif : aperçu et PDF d'essai d'un modèle. Elles ne
 * servent jamais à un document réel ; un champ libre du formulaire
 * (dossier.donnees.x) s'affiche entre crochets.
 */
export function valeursSpecimen(
  agence: { nom: string; sigle: string; pays: string },
  titre: string,
  date: string,
  champs: string[] = [],
): Record<string, string> {
  const v: Record<string, string> = {
    "agence.nom": agence.nom,
    "agence.sigle": agence.sigle,
    "agence.pays": agence.pays,
    "document.numero": "SPÉCIMEN",
    "document.date": date,
    "document.titre": titre,
    "document.code": "XXXX-XXXX-XXXX",
    "dossier.numero": "XX-0000-00000",
    "dossier.objet": "Dossier fictif, pour l'essai du modèle",
    "dossier.fonction": "Homologation",
    "dossier.date_depot": date,
    "dossier.etape": "Décision",
    "dossier.decision": "Accorder",
    "dossier.motif": "Dossier complet ; avis favorable.",
    "demandeur.nom": "Awa Exemple",
    "organisation.raison_sociale": "Laboratoire Fictif SA",
    "organisation.sigle": "LFSA",
    "organisation.adresse": "12, rue de l'Exemple",
    "organisation.ville": "Ville fictive",
    "organisation.pays": agence.pays,
    "produit.nom": "PRODUIT D'ESSAI 500 mg",
    "produit.forme": "Comprimé",
    "produit.voie": "Orale",
    "produit.code_atc": "N02BE01",
    "produit.substances": "Paracétamol 500 mg",
    "produit.fabricant": "Fabricant Fictif SA (IN), site d'essai",
    "produit.presentations": "Boîte de 10 comprimés\nBoîte de 100 comprimés",
    "etablissement.nom": "Pharmacie de l'Exemple",
    "etablissement.categorie": "Officine",
    "etablissement.adresse": "Lot 00, quartier fictif",
    "etablissement.commune": "Commune fictive",
    "etablissement.departement": "Département fictif",
    "etablissement.responsable": "A. Exemple (pharmacien titulaire)",
    "inspection.reference": "MIS 0000-T0-00",
    "inspection.type": "Routine",
    "inspection.dates": `le ${date}`,
    "inspection.fin": date,
    "inspection.inspecteurs": "A. Exemple (inspecteur principal), B. Exemple",
    "inspection.inspecteur_principal": "A. Exemple",
    "inspection.equipe": "A. Exemple — inspecteur principal\nB. Exemple",
    "inspection.format": "Sur site",
    "inspection.etablissements": "Pharmacie de l'Exemple — Officine, Lot 00, quartier fictif, Commune fictive\nDépôt de l'Exemple — Dépôt pharmaceutique, Commune fictive",
    "rapport.conclusion": "Conforme avec suivi",
    "rapport.suite": "Inspection de suivi",
    "rapport.niveau_risque": "Moyen",
    "rapport.observations": "Observations fictives, pour l'essai du modèle.",
    "rapport.motivation": "Un écart majeur relevé ; aucun écart critique.",
    "rapport.ecarts": "M1 — Majeur — Constat fictif (TEXTE, art. 1)\nm1 — Mineur — Autre constat fictif (TEXTE, art. 2)",
    "rapport.nombre_ecarts": "0 critique, 1 majeur, 1 mineur",
    "rapport.presents": "Ouverture : A. Exemple, inspecteur principal (équipe d'inspection) ; D. Exemple, pharmacien responsable (établissement)\nClôture : A. Exemple, inspecteur principal (équipe d'inspection) ; D. Exemple, pharmacien responsable (établissement)",
    "rapport.documents": "Relevés de température — fourni\nProcédure de rappel de lots — accès refusé : document fictif retenu",
    "rapport.approuve_le": date,
    "rapport.approuve_par": "C. Exemple",
    "plan.reponse_jours": "15",
    "plan.complement_jours": "10",
    "plan.echeance": date,
    "plan.relances": "0",
    "plan.ecarts_a_completer": "M1 — Information complémentaire requise : préciser l'échéance.",
    "plan.actions": "M1 — Action fictive (responsable : qualité ; échéance : " + date + ")",
    "plan.suivi": "Une inspection de suivi est prévue.",
    "decision.motivation": "Fondement et motivation fictifs, pour l'essai du modèle.",
    "decision.suites": "Avertissement (contrôle sous 30 jours après notification)",
    "decision.reference": "DOC-0000-00000",
    "decision.signee_le": date,
    "certificat.perimetre": "Distribution en gros (exemple)",
    "certificat.validite_mois": "36",
    "saisine.destinataire": "Destinataire fictif",
    "saisine.suite": "Transmission fictive",
    "saisine.pieces": "DOC-0000-00001 — Rapport d'inspection\nDOC-0000-00002 — Décision",
    "mesure.numero": "MC 0000-001",
    "mesure.type": "Mise en quarantaine",
    "mesure.objet": "Lots fictifs, pour l'essai du modèle",
    "mesure.scelles": "S-0001 à S-0004",
    "mesure.prise_le": `${date} à 10:30`,
    "mesure.inspecteur": "A. Exemple",
    "mesure.opj": "Sans appui d'un officier de police judiciaire.",
    "mesure.signatures": "Inspecteur : A. Exemple, signé à 10:42\nReprésentant de l'établissement : D. Exemple (pharmacien responsable), signé à 10:44",
    "mesure.decision_avant": date,
    "acte.autorisation": "Autorisation de mise sur le marché",
    "acte.sigle": "AMM",
    "acte.numero": "XX-AMM-0000-0000",
    "acte.validite": "5 ans",
    "acte.delivree_le": date,
    "acte.expire_le": date,
    "acte.instance": "Commission fictive",
    "acte.seance": date,
    "acte.avis": "Accepté",
    "acte.variation": "Mineure de type IB",
    "acte.objet": "Modification fictive, pour l'essai du modèle.",
    "acte.prix": "1 000 FCFA",
    "acte.prix_precedent": "950 FCFA",
    "acte.mesure_duree": "6 mois",
    "acte.origine": "Commission fictive",
    "acte.observations": "Observations fictives, pour l'essai du modèle.",
    "agent.nom": "Agent d'essai",
  };
  for (const c of champs) if (CHAMP_LIBRE.test(c)) v[c] = `[${c.slice("dossier.donnees.".length)}]`;
  return v;
}
/** Champs libres d'un type de dossier (formulaire paramétré) : dossier.donnees.<code>. */
const CHAMP_LIBRE = /^dossier\.donnees\.[a-z0-9_]{1,40}$/;
const MOTIF_CHAMP = /\{\{\s*([a-z_]+(?:\.[a-z0-9_]+){1,3})\s*\}\}/g;

export function estChamp(x: string): boolean {
  return Object.hasOwn(CHAMPS, x) || CHAMP_LIBRE.test(x);
}

/** Champs employés par un modèle, dans l'ordre, sans doublon. */
export function champsDuGabarit(gabarit: string): string[] {
  return [...new Set([...gabarit.matchAll(MOTIF_CHAMP)].map((m) => m[1]!))];
}

// Le modèle est rendu par un navigateur sans réseau (Gotenberg, liste de refus) ;
// on refuse en plus, dès l'enregistrement, tout ce qui exécuterait ou chargerait
// quelque chose.
const INTERDITS: [RegExp, string][] = [
  [/<\s*(script|iframe|frame|object|embed|link|base|meta|form|input|button|svg|math|template)\b/i, "balise non autorisée"],
  // « <img/onerror=…> » : l'attribut peut suivre une barre oblique ou un guillemet, pas seulement une espace.
  [/(^|[\s/"'])on[a-z]+\s*=/i, "attribut d'évènement (on…)"],
  [/javascript\s*:/i, "lien javascript:"],
  [/\b(src|href|srcset|action|xlink:href)\s*=\s*["']?\s*(https?:|\/\/|file:|data:)/i, "ressource externe"],
  [/url\s*\(/i, "url() dans un style"],
  [/@import/i, "@import dans un style"],
];

/** Contrôle d'un modèle avant enregistrement. Rend la liste des erreurs (vide : valide). */
export function controlerGabarit(gabarit: string): string[] {
  const erreurs: string[] = [];
  if (!gabarit.trim()) erreurs.push("Le modèle est vide.");
  if (gabarit.length > 200_000) erreurs.push("Le modèle dépasse 200 000 caractères.");
  for (const [motif, quoi] of INTERDITS) if (motif.test(gabarit)) erreurs.push(`Le modèle contient un élément interdit : ${quoi}.`);
  for (const c of champsDuGabarit(gabarit)) if (!estChamp(c)) erreurs.push(`Champ inconnu : {{${c}}}.`);
  const resteAccolades = gabarit.replace(MOTIF_CHAMP, "").match(/\{\{[^}]*\}\}/);
  if (resteAccolades) erreurs.push(`Champ mal écrit : ${resteAccolades[0]} (minuscules, points : {{dossier.numero}}).`);
  return erreurs;
}

export function echapper(t: string): string {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Remplit le modèle ; un champ sans valeur reste vide et est signalé. */
export function remplir(gabarit: string, valeurs: Record<string, string>): { html: string; manquants: string[] } {
  const manquants = new Set<string>();
  const html = gabarit.replace(MOTIF_CHAMP, (_, champ: string) => {
    const v = valeurs[champ];
    if (v === undefined || v === "") {
      manquants.add(champ);
      return "";
    }
    // Retours à la ligne d'une saisie (motif, adresse) gardés à l'impression.
    return echapper(v).replace(/\r?\n/g, "<br>");
  });
  return { html, manquants: [...manquants] };
}

// ── Code de vérification ────────────────────────────────────────────────
// 12 caractères sans 0 O 1 I L (ambigus à la lecture), soit environ 59 bits :
// impossible à deviner, facile à recopier depuis le papier.

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function codeVerification(): string {
  const c = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
}

/** Forme canonique d'un code saisi (espaces, tirets, minuscules tolérés), ou null. */
export function normaliserCode(saisie: string): string | null {
  const c = saisie.toUpperCase().replace(/[\s-]/g, "");
  if (c.length !== 12 || [...c].some((x) => !ALPHABET.includes(x))) return null;
  return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
}

// ── Mise en page ────────────────────────────────────────────────────────

/** QR code en SVG (un seul tracé), sans marge : la page la donne. */
export function qrSvg(texte: string, tailleMm = 26): string {
  const { data, size } = encode(texte, { ecc: "M", border: 0 });
  let d = "";
  data.forEach((ligne, y) => ligne.forEach((noir, x) => {
    if (noir) d += `M${x} ${y}h1v1h-1z`;
  }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${tailleMm}mm" height="${tailleMm}mm" shape-rendering="crispEdges" role="img" aria-label="QR code de vérification"><path fill="#000" d="${d}"/></svg>`;
}

export type MiseEnPage = {
  agence: { nom: string; sigle: string; pays: string };
  titre: string;
  numero: string;
  date: string;
  code: string;
  urlVerification: string;
  /** Corps du modèle, rempli. */
  corps: string;
  /** Mention en travers de chaque page (« SPÉCIMEN » pour un essai) ; absente d'un vrai document. */
  filigrane?: string;
};

/** Page A4 complète : en-tête de l'agence, corps du modèle, cartouche de vérification. */
export function pageDocument(m: MiseEnPage): string {
  const e = echapper;
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>${e(m.titre)} — ${e(m.numero)}</title>
<style>
@page { size: A4; margin: 18mm 18mm 22mm; }
* { box-sizing: border-box; }
html { font: 11pt/1.45 "Liberation Serif", "Noto Serif", "DejaVu Serif", serif; color: #111; }
body { margin: 0; }
.entete { display: flex; justify-content: space-between; align-items: flex-start; gap: 12mm; border-bottom: .6pt solid #111; padding-bottom: 4mm; margin-bottom: 8mm; }
.entete .pays { font: 600 8.5pt/1.3 "Liberation Sans", "DejaVu Sans", sans-serif; letter-spacing: .08em; text-transform: uppercase; }
.entete .agence { font: 600 11pt/1.3 "Liberation Sans", "DejaVu Sans", sans-serif; margin-top: 1.5mm; max-width: 110mm; }
.entete .ref { font: 9pt/1.5 "Liberation Sans", "DejaVu Sans", sans-serif; text-align: right; white-space: nowrap; }
h1 { font-size: 16pt; line-height: 1.2; margin: 0 0 6mm; }
h2 { font-size: 12.5pt; margin: 6mm 0 2mm; }
table { border-collapse: collapse; width: 100%; margin: 3mm 0; }
td, th { border: .5pt solid #666; padding: 1.5mm 2mm; text-align: left; vertical-align: top; }
.verification { display: flex; gap: 5mm; align-items: center; margin-top: 12mm; padding: 3.5mm; border: .6pt solid #111; break-inside: avoid;
  font: 8.5pt/1.45 "Liberation Sans", "DejaVu Sans", sans-serif; }
.verification b { font-size: 10pt; letter-spacing: .06em; }
/* Couleur pleine et derrière le texte : PDF/A aplatit la transparence. */
.filigrane { position: fixed; top: 42%; left: 0; right: 0; text-align: center; transform: rotate(-28deg);
  font: 700 58pt/1 "Liberation Sans", "DejaVu Sans", sans-serif; letter-spacing: .12em; color: #f3dcdc; z-index: -1; pointer-events: none; }
@media screen { html { background: #fff; } body { padding: 16mm 18mm 20mm; } }
</style></head>
<body>
${m.filigrane ? `<div class="filigrane">${e(m.filigrane)}</div>` : ""}
<header class="entete">
  <div><div class="pays">République du ${e(m.agence.pays)}</div><div class="agence">${e(m.agence.nom)} (${e(m.agence.sigle)})</div></div>
  <div class="ref">N° ${e(m.numero)}<br>Le ${e(m.date)}</div>
</header>
<main>${m.corps}</main>
<aside class="verification">
  ${qrSvg(m.urlVerification)}
  <div>Document produit par SIRI, le système d'information de l'${e(m.agence.sigle)}.<br>
  Pour vérifier qu'il est authentique et toujours valable : ${e(m.urlVerification.replace(/\/[^/]*$/, ""))}<br>
  Code de vérification : <b>${e(m.code)}</b></div>
</aside>
</body></html>`;
}

/** Pied de page répété (Gotenberg : classes pageNumber et totalPages). */
export function piedDePage(m: Pick<MiseEnPage, "agence" | "numero" | "code">): string {
  const e = echapper;
  // Un tableau plutôt qu'une boîte flexible : le pied est rendu à part par Chromium, qui y ignore display:flex.
  return `<html><head><style>html,body{margin:0;padding:0}table{width:100%;border-collapse:collapse;padding:0 18mm;font:7.5pt "Liberation Sans","DejaVu Sans",sans-serif;color:#444}td{padding:0 18mm}td+td{text-align:right;white-space:nowrap}</style></head>
<body><table><tr><td>${e(m.agence.sigle)} — Document n° ${e(m.numero)} — code ${e(m.code)}</td><td>Page <span class="pageNumber"></span> / <span class="totalPages"></span></td></tr></table></body></html>`;
}

/** Nom du fichier proposé au téléchargement : « AMM DOC-2027-00012.pdf ». */
export function nomFichierDocument(titre: string, numero: string): string {
  const t = titre.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  return `${t} ${numero}.pdf`;
}
