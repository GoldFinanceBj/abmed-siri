// Reprise des données (lot 5, #5c ; REF-08, TEC-12) : règles pures, sans base.
//
// Le stock d'AMM et d'établissements tenu hors de SIRI (tableur, ancienne
// base) entre par un fichier CSV. Chaque ligne est lue, contrôlée, puis
// rangée : reprise, déjà dans SIRI (mêmes valeurs) ou écartée (anomalie
// bloquante). Un avertissement n'empêche pas la reprise mais figure au
// rapport. Rien n'est tranché en silence : une ligne qui contredit SIRI est
// écartée, jamais écrite par-dessus.
//
// Ce module n'importe rien du serveur : l'écran peut s'en servir.

import type { CategorieProduit, StatutAutorisation, StatutEtablissement } from "@/modules/referentiels/referentiels";

export type Nature = "amm" | "etablissements";
export const NATURES: Record<Nature, string> = { amm: "AMM et produits", etablissements: "Établissements et licences" };

export type Gravite = "bloquante" | "avertissement";
export type Anomalie = { gravite: Gravite; message: string };
export type Sort = "reprise" | "deja" | "ecartee";
export const SORTS: Record<Sort, string> = { reprise: "Reprise", deja: "Déjà dans SIRI", ecartee: "Écartée" };

/** Plus de lignes : un fichier par tranche. */
export const LIGNES_MAX = 20_000;
/** Taux de réconciliation attendu (critère de sortie du lot 5). */
export const CIBLE_RECONCILIATION = 0.98;

// ── Lecture du fichier ─────────────────────────────────────────────────

export type Encodage = "utf-8" | "windows-1252";

/** Le texte d'un fichier : UTF-8, sinon Windows-1252 (Excel en français) ; null s'il n'est pas du texte. */
export function decoder(octets: Uint8Array): { texte: string; encodage: Encodage } | null {
  let texte: string;
  let encodage: Encodage = "utf-8";
  try {
    texte = new TextDecoder("utf-8", { fatal: true }).decode(octets);
  } catch {
    texte = new TextDecoder("windows-1252").decode(octets);
    encodage = "windows-1252";
  }
  texte = texte.replace(/^﻿/, "");
  if (texte.includes("\u0000")) return null;
  return { texte, encodage };
}

export type Separateur = ";" | "," | "\t";

/** Le séparateur de la ligne d'en-tête : celui qui y revient le plus, hors guillemets. */
export function separateurDe(texte: string): Separateur {
  const premiere = texte.split(/\r?\n/, 1)[0]!.replace(/"[^"]*"/g, "");
  const n = (s: string) => premiere.split(s).length - 1;
  const l: Separateur[] = [";", ",", "\t"];
  return l.reduce((a, b) => (n(b) > n(a) ? b : a));
}

/** Les lignes d'un CSV (guillemets, guillemets doublés, retours à la ligne dans un champ). */
export function lireCsv(texte: string, sep: Separateur): string[][] {
  const lignes: string[][] = [];
  let ligne: string[] = [];
  let champ = "";
  let entre = false;
  let dansChamp = false;
  for (let i = 0; i < texte.length; i++) {
    const c = texte[i]!;
    if (entre) {
      if (c === '"') {
        if (texte[i + 1] === '"') {
          champ += '"';
          i++;
        } else entre = false;
      } else champ += c;
    } else if (c === '"' && !dansChamp) {
      entre = true;
      dansChamp = true;
    } else if (c === sep) {
      ligne.push(champ);
      champ = "";
      dansChamp = false;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && texte[i + 1] === "\n") i++;
      ligne.push(champ);
      lignes.push(ligne);
      ligne = [];
      champ = "";
      dansChamp = false;
    } else {
      champ += c;
      dansChamp = true;
    }
  }
  if (champ !== "" || ligne.length) {
    ligne.push(champ);
    lignes.push(ligne);
  }
  return lignes;
}

/** Une cellule nettoyée : espaces, et l'apostrophe qu'un export SIRI place devant = + - @. */
const cellule = (v: string | undefined) => (v ?? "").replace(/ /g, " ").trim().replace(/^'(?=[=+\-@])/, "");

// ── Colonnes ───────────────────────────────────────────────────────────

const MOTS_VIDES = new Set(["de", "d", "du", "des", "la", "le", "l", "les", "et", "en"]);

/** « N° d'AMM » → « n_amm » ; « Date d'expiration » → « date_expiration ». */
export function normaliserEntete(e: string): string {
  return e
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/n[°º]/g, "n ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((m) => m && !MOTS_VIDES.has(m))
    .join("_");
}

export type Champ = { cle: string; libelle: string; requis?: boolean; synonymes: string[]; exemple: string; aide?: string };

const DATES_DELIVRANCE = ["delivree_le", "date_delivrance", "delivrance", "date_octroi", "octroi", "date_obtention", "date_autorisation"];
const DATES_EXPIRATION = [
  "expire_le", "date_expiration", "expiration", "date_fin", "fin_validite", "date_fin_validite", "validite", "date_validite",
  "date_echeance", "echeance", "valable_jusqu_au",
];
const STATUT = ["statut", "etat", "situation"];

export const CHAMPS: Record<Nature, Champ[]> = {
  amm: [
    { cle: "numero", libelle: "Numéro d'AMM", requis: true, synonymes: ["numero_amm", "n_amm", "no_amm", "num_amm", "amm", "numero", "numero_autorisation", "n_autorisation", "autorisation"], exemple: "BJ-AMM-2019-0042" },
    { cle: "nom", libelle: "Nom du produit", requis: true, synonymes: ["nom_produit", "nom", "nom_commercial", "produit", "denomination", "denomination_commerciale", "specialite", "medicament"], exemple: "Amoxi Fictif 500" },
    { cle: "dci", libelle: "DCI", synonymes: ["dci", "substance", "substances", "principe_actif", "principes_actifs", "molecule", "molecules", "composition"], exemple: "Amoxicilline + Acide clavulanique", aide: "Plusieurs substances séparées par +" },
    { cle: "dosage", libelle: "Dosage", synonymes: ["dosage", "dosages", "concentration"], exemple: "500 mg + 62,5 mg", aide: "Dans l'ordre des DCI" },
    { cle: "forme", libelle: "Forme", synonymes: ["forme", "forme_pharmaceutique", "forme_galenique"], exemple: "Comprimé pelliculé" },
    { cle: "voie", libelle: "Voie", synonymes: ["voie", "voie_administration", "voies"], exemple: "Orale" },
    { cle: "code_atc", libelle: "Code ATC", synonymes: ["code_atc", "atc", "classe_atc"], exemple: "J01CR02" },
    { cle: "presentation", libelle: "Présentation", synonymes: ["presentation", "presentations", "conditionnement"], exemple: "Boîte de 16 comprimés" },
    { cle: "categorie", libelle: "Catégorie", synonymes: ["categorie", "categorie_produit", "type_produit"], exemple: "Médicament", aide: "Médicament par défaut" },
    { cle: "titulaire", libelle: "Titulaire", synonymes: ["titulaire", "titulaire_amm", "laboratoire_titulaire", "laboratoire", "labo", "detenteur"], exemple: "Laboratoires Fictifs SA" },
    { cle: "titulaire_pays", libelle: "Pays du titulaire", synonymes: ["pays_titulaire", "pays", "pays_origine"], exemple: "FR", aide: "Code à deux lettres ou nom du pays" },
    { cle: "fabricant", libelle: "Fabricant", synonymes: ["fabricant", "site_fabrication", "fabricant_site", "lieu_fabrication"], exemple: "Usine Fictive Ltd" },
    { cle: "fabricant_pays", libelle: "Pays du fabricant", synonymes: ["pays_fabricant", "pays_fabrication"], exemple: "IN" },
    { cle: "delivree_le", libelle: "Date de délivrance", synonymes: ["date_amm", ...DATES_DELIVRANCE], exemple: "15/03/2019", aide: "JJ/MM/AAAA" },
    { cle: "expire_le", libelle: "Date d'expiration", synonymes: DATES_EXPIRATION, exemple: "14/03/2029", aide: "JJ/MM/AAAA" },
    { cle: "statut", libelle: "Statut", synonymes: ["statut_amm", ...STATUT], exemple: "En vigueur", aide: "En vigueur par défaut ; suspendue, retirée, expirée" },
  ],
  etablissements: [
    { cle: "numero", libelle: "Numéro de licence ou d'agrément", requis: true, synonymes: ["numero_licence", "n_licence", "no_licence", "licence", "numero_agrement", "n_agrement", "agrement", "numero_autorisation", "n_autorisation", "autorisation", "numero"], exemple: "LIC-OFF-2021-033" },
    { cle: "type", libelle: "Licence ou agrément", synonymes: ["type_autorisation", "nature_autorisation", "type_licence", "licence_ou_agrement", "type_acte"], exemple: "Licence", aide: "Licence par défaut" },
    { cle: "nom", libelle: "Nom de l'établissement", requis: true, synonymes: ["nom_etablissement", "nom", "etablissement", "raison_sociale", "denomination", "enseigne"], exemple: "Pharmacie Fictive de l'Étoile" },
    { cle: "categorie", libelle: "Catégorie", requis: true, synonymes: ["categorie", "categorie_etablissement", "type_etablissement", "type", "activite"], exemple: "Officine", aide: "Une catégorie de la liste du paramétrage" },
    { cle: "adresse", libelle: "Adresse", synonymes: ["adresse", "adresse_complete", "localisation", "quartier"], exemple: "Rue 1234, quartier Fictif" },
    { cle: "commune", libelle: "Commune", synonymes: ["commune", "ville", "localite"], exemple: "Cotonou" },
    { cle: "departement", libelle: "Département", synonymes: ["departement", "region"], exemple: "Littoral" },
    { cle: "responsable_nom", libelle: "Responsable", synonymes: ["responsable", "responsable_nom", "nom_responsable", "pharmacien_responsable", "pharmacien"], exemple: "Dr A. Fictif" },
    { cle: "latitude", libelle: "Latitude", synonymes: ["latitude", "lat"], exemple: "6.3654" },
    { cle: "longitude", libelle: "Longitude", synonymes: ["longitude", "lon", "long", "lng"], exemple: "2.4183" },
    { cle: "delivree_le", libelle: "Date de délivrance", synonymes: ["date_licence", "date_agrement", ...DATES_DELIVRANCE], exemple: "02/06/2021", aide: "JJ/MM/AAAA" },
    { cle: "expire_le", libelle: "Date d'expiration", synonymes: DATES_EXPIRATION, exemple: "", aide: "JJ/MM/AAAA ; vide : sans échéance" },
    { cle: "statut", libelle: "Statut", synonymes: ["statut_etablissement", ...STATUT], exemple: "En activité", aide: "En activité par défaut ; suspendu, fermé" },
  ],
};

export type Colonnes = {
  /** Champ de chaque colonne reconnue, dans l'ordre du fichier. */
  reconnues: { entete: string; champ: string; libelle: string }[];
  ignorees: string[];
  /** Champs requis sans colonne. */
  manquantes: string[];
};

/** Rattache chaque en-tête à un champ ; une colonne en double ou inconnue est ignorée. */
export function colonnes(nature: Nature, entetes: string[]): { colonnes: Colonnes; index: Map<string, number> } {
  const index = new Map<string, number>();
  const reconnues: Colonnes["reconnues"] = [];
  const ignorees: string[] = [];
  entetes.forEach((e, i) => {
    const n = normaliserEntete(e);
    // Un synonyme, ou le libellé du modèle de fichier.
    const c = n ? CHAMPS[nature].find((x) => (x.synonymes.includes(n) || normaliserEntete(x.libelle) === n) && !index.has(x.cle)) : undefined;
    if (c) {
      index.set(c.cle, i);
      reconnues.push({ entete: e.trim(), champ: c.cle, libelle: c.libelle });
    } else if (e.trim()) ignorees.push(e.trim());
  });
  const manquantes = CHAMPS[nature].filter((c) => c.requis && !index.has(c.cle)).map((c) => c.libelle);
  return { colonnes: { reconnues, ignorees, manquantes }, index };
}

// ── Valeurs ────────────────────────────────────────────────────────────

/** Texte comparable : sans accents, sans casse, sans ponctuation. */
export function normaliser(t: string): string {
  return t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[.'’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const FORMES_JURIDIQUES = new Set(["sa", "sarl", "sas", "sasu", "suarl", "ltd", "limited", "pvt", "plc", "gmbh", "ag", "inc", "llc", "spa", "srl", "bv", "nv", "co"]);
/** Clé d'une organisation : « Laboratoires Fictifs S.A. » et « LABORATOIRES FICTIFS SA » sont la même. */
export function cleOrganisation(t: string): string {
  return normaliser(t)
    .split(" ")
    .filter((m) => !FORMES_JURIDIQUES.has(m))
    .join(" ");
}

/** Une date lue : AAAA-MM-JJ, null si vide, undefined si illisible. JJ/MM/AAAA, AAAA-MM-JJ ou numéro de jour d'Excel. */
export function lireDate(v: string): string | null | undefined {
  const s = v.trim();
  if (!s) return null;
  let a: number, m: number, j: number;
  let x: RegExpExecArray | null;
  if ((x = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) [j, m, a] = [Number(x[1]), Number(x[2]), Number(x[3])];
  else if ((x = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/.exec(s))) [a, m, j] = [Number(x[1]), Number(x[2]), Number(x[3])];
  else if (/^\d{5}$/.test(s) && Number(s) >= 20000 && Number(s) <= 80000) {
    return new Date(Date.UTC(1899, 11, 30) + Number(s) * 86_400_000).toISOString().slice(0, 10);
  } else return undefined;
  const d = new Date(Date.UTC(a, m - 1, j));
  if (a < 1900 || a > 2200 || d.getUTCFullYear() !== a || d.getUTCMonth() !== m - 1 || d.getUTCDate() !== j) return undefined;
  return d.toISOString().slice(0, 10);
}

const fr = (iso: string | null) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "vide");

const STATUTS_AMM: Record<StatutAutorisation, string[]> = {
  valide: ["valide", "en vigueur", "vigueur", "active", "actif", "accordee", "accorde", "octroyee", "delivree", "oui"],
  suspendue: ["suspendue", "suspendu", "suspension"],
  retiree: ["retiree", "retire", "retrait", "annulee", "abrogee"],
  expiree: ["expiree", "expire", "echue", "perimee", "caduque"],
  refusee: ["refusee", "refuse", "refus", "rejetee"],
};
const STATUTS_ETAB: Record<string, [StatutEtablissement, StatutAutorisation]> = {
  actif: ["actif", "valide"], active: ["actif", "valide"], "en activite": ["actif", "valide"], ouvert: ["actif", "valide"], ouverte: ["actif", "valide"],
  fonctionnel: ["actif", "valide"], valide: ["actif", "valide"], "en vigueur": ["actif", "valide"],
  suspendu: ["suspendu", "suspendue"], suspendue: ["suspendu", "suspendue"], suspension: ["suspendu", "suspendue"],
  ferme: ["ferme", "retiree"], fermee: ["ferme", "retiree"], fermeture: ["ferme", "retiree"], cessation: ["ferme", "retiree"],
  retire: ["ferme", "retiree"], retiree: ["ferme", "retiree"], retrait: ["ferme", "retiree"],
  expire: ["actif", "expiree"], expiree: ["actif", "expiree"], echue: ["actif", "expiree"],
};
const CATEGORIES: Record<CategorieProduit, string[]> = {
  medicament: ["medicament", "specialite", "specialite pharmaceutique", "generique", "medicament generique"],
  vaccin: ["vaccin"],
  dispositif: ["dispositif", "dispositif medical", "dm"],
  reactif: ["reactif", "reactif laboratoire", "dmdiv"],
  complement: ["complement", "complement alimentaire"],
  cosmetique: ["cosmetique"],
  autre: ["autre"],
};
const PAYS: Record<string, string> = {
  benin: "BJ", france: "FR", inde: "IN", chine: "CN", nigeria: "NG", ghana: "GH", togo: "TG", "cote ivoire": "CI", "cote d ivoire": "CI",
  senegal: "SN", maroc: "MA", egypte: "EG", tunisie: "TN", algerie: "DZ", belgique: "BE", suisse: "CH", allemagne: "DE", "royaume uni": "GB",
  "etats unis": "US", italie: "IT", espagne: "ES", portugal: "PT", "pays bas": "NL", irlande: "IE", autriche: "AT", suede: "SE",
  danemark: "DK", pologne: "PL", hongrie: "HU", slovenie: "SI", grece: "GR", chypre: "CY", turquie: "TR", jordanie: "JO", pakistan: "PK",
  bangladesh: "BD", indonesie: "ID", "viet nam": "VN", vietnam: "VN", coree: "KR", japon: "JP", canada: "CA", bresil: "BR", kenya: "KE",
  "afrique sud": "ZA", gabon: "GA", cameroun: "CM", "burkina faso": "BF", mali: "ML", niger: "NE", guinee: "GN", "malaisie": "MY",
};
/** Un pays : code à deux lettres, ou nom en français. */
export function lirePays(v: string): string | null {
  const s = v.trim();
  if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase();
  const n = normaliser(s.replace(/['’]/g, " "));
  return PAYS[n.replace(/\b(d|l|de|du|des|la|le|les)\b/g, " ").replace(/\s+/g, " ").trim()] ?? PAYS[n] ?? null;
}

export type Element = { code: string; libelle: string; actif: boolean };
export type Listes = Record<"categorie_etablissement" | "forme" | "voie" | "unite", Element[]>;

/** Le code d'une liste : par son code ou son libellé ; à défaut, le seul libellé qui commence ainsi. */
export function coder(l: Element[], v: string): Element | null {
  const n = normaliser(v);
  if (!n) return null;
  const exact = l.find((x) => x.code.toLowerCase() === v.trim().toLowerCase() || normaliser(x.libelle) === n);
  if (exact) return exact;
  const debut = l.filter((x) => normaliser(x.libelle).startsWith(n));
  return debut.length === 1 ? debut[0]! : null;
}

// ── Lignes ─────────────────────────────────────────────────────────────

export type Substance = { dci: string; dosage: string | null; unite: string | null };

export type DonneesAmm = {
  numero: string;
  nom: string;
  categorie: CategorieProduit;
  substances: Substance[];
  forme: string | null;
  voie: string | null;
  code_atc: string | null;
  presentation: string | null;
  titulaire: string | null;
  titulaire_pays: string | null;
  fabricant: string | null;
  fabricant_pays: string | null;
  delivree_le: string | null;
  expire_le: string | null;
  statut: StatutAutorisation;
};

export type DonneesEtablissement = {
  numero: string;
  type: "licence" | "agrement";
  nom: string;
  categorie: string;
  adresse: string | null;
  commune: string | null;
  departement: string | null;
  responsable_nom: string | null;
  latitude: string | null;
  longitude: string | null;
  delivree_le: string | null;
  expire_le: string | null;
  statut_etablissement: StatutEtablissement;
  statut: StatutAutorisation;
};

export type LigneLue = {
  /** Numéro de la ligne dans le tableur (l'en-tête est la ligne 1). */
  ligne: number;
  cle: string | null;
  nom: string | null;
  /** La ligne source, colonne par colonne (en-têtes du fichier). */
  valeurs: Record<string, string>;
  donnees: DonneesAmm | DonneesEtablissement | null;
  anomalies: Anomalie[];
  /** Doublon exact d'une ligne précédente : rien de plus à reprendre. */
  doublonDe?: number;
};

export type Lecture = {
  encodage: Encodage;
  separateur: Separateur;
  colonnes: Colonnes;
  lignes: LigneLue[];
};

const bloque = (message: string): Anomalie => ({ gravite: "bloquante", message });
const avertit = (message: string): Anomalie => ({ gravite: "avertissement", message });

function texteBorne(v: string, max: number, quoi: string, a: Anomalie[], min = 1): string | null {
  if (!v) return null;
  if (v.length > max || v.length < min) {
    a.push(avertit(v.length > max ? `${quoi} de plus de ${max} caractères : non repris.` : `${quoi} « ${v} » trop court : non repris.`));
    return null;
  }
  return v;
}

function lireDates(get: (k: string) => string, a: Anomalie[], jour: string, nature: Nature) {
  const delivree = lireDate(get("delivree_le"));
  const expire = lireDate(get("expire_le"));
  if (delivree === undefined) a.push(bloque(`Date de délivrance illisible (« ${get("delivree_le")} ») : JJ/MM/AAAA attendu.`));
  if (expire === undefined) a.push(bloque(`Date d'expiration illisible (« ${get("expire_le")} ») : JJ/MM/AAAA attendu.`));
  if (delivree && delivree > jour) a.push(bloque(`Date de délivrance dans le futur (${fr(delivree)}).`));
  if (delivree && expire && expire < delivree) a.push(bloque(`La date d'expiration (${fr(expire)}) précède la délivrance (${fr(delivree)}).`));
  if (delivree === null) a.push(avertit("Date de délivrance manquante."));
  if (expire === null && nature === "amm") a.push(avertit("Date d'expiration manquante."));
  return { delivree_le: delivree ?? null, expire_le: expire ?? null };
}

/** Les substances : DCI séparées par +, / ou ; et leurs dosages dans le même ordre. */
function lireSubstances(dci: string, dosage: string, unites: Element[], a: Anomalie[]): Substance[] {
  const noms = dci.split(/\s*[+/;]\s*/).map((x) => x.trim()).filter(Boolean);
  if (!noms.length) {
    if (dosage) a.push(avertit("Dosage sans DCI : non repris."));
    return [];
  }
  if (noms.length > 10) {
    a.push(avertit("Plus de dix substances : seules les dix premières sont reprises."));
    noms.length = 10;
  }
  let doses = dosage ? dosage.split(/\s*[+;]\s*/).filter(Boolean) : [];
  if (doses.length !== noms.length && dosage) {
    const parBarre = dosage.split(/\s*[+;/]\s*/).filter(Boolean);
    if (parBarre.length === noms.length) doses = parBarre;
  }
  if (dosage && doses.length !== noms.length) {
    a.push(avertit(`${noms.length} DCI pour ${doses.length} dosage${doses.length > 1 ? "s" : ""} : dosages à compléter dans la fiche produit.`));
    doses = [];
  }
  return noms.map((n, i) => {
    const d = doses[i];
    const x = d ? /^(\d+(?:[.,]\d+)?)\s*(.*)$/.exec(d.trim()) : null;
    if (d && !x) a.push(avertit(`Dosage « ${d} » illisible : non repris.`));
    const valeur = x ? String(Number(x[1]!.replace(",", "."))) : null;
    const brute = x?.[2]?.trim() || null;
    const unite = brute ? (coder(unites, brute)?.code ?? (brute.length <= 20 ? brute : null)) : null;
    return { dci: n.slice(0, 200), dosage: valeur && Number(valeur) > 0 ? valeur : null, unite };
  });
}

function lireAmm(get: (k: string) => string, listes: Listes, jour: string, a: Anomalie[]): DonneesAmm | null {
  const numero = get("numero").replace(/\s+/g, " ").toUpperCase();
  const nom = get("nom").replace(/\s+/g, " ");
  if (!numero) a.push(bloque("Numéro d'AMM manquant."));
  else if (numero.length > 60) a.push(bloque("Numéro d'AMM de plus de 60 caractères."));
  if (!nom) a.push(bloque("Nom du produit manquant."));
  else if (nom.length > 300) a.push(bloque("Nom du produit de plus de 300 caractères."));
  const s = normaliser(get("statut"));
  const statut = s ? (Object.keys(STATUTS_AMM) as StatutAutorisation[]).find((k) => STATUTS_AMM[k].includes(s)) : "valide";
  if (!statut) a.push(bloque(`Statut « ${get("statut")} » inconnu : en vigueur, suspendue, retirée ou expirée.`));
  const c = normaliser(get("categorie"));
  let categorie = c ? (Object.keys(CATEGORIES) as CategorieProduit[]).find((k) => CATEGORIES[k].includes(c)) : "medicament";
  if (!categorie) {
    a.push(avertit(`Catégorie « ${get("categorie")} » inconnue : médicament retenu.`));
    categorie = "medicament";
  }
  const dates = lireDates(get, a, jour, "amm");
  const nomenclature = (liste: "forme" | "voie", quoi: string) => {
    const v = get(liste);
    if (!v) return null;
    const x = coder(listes[liste], v);
    if (x && x.actif) return x.code;
    a.push(avertit(`${quoi} « ${v} » absente de la liste : gardée telle quelle.`));
    return v.length <= 80 ? v : null;
  };
  const forme = nomenclature("forme", "Forme");
  const voie = nomenclature("voie", "Voie");
  let code_atc: string | null = get("code_atc").replace(/\s+/g, "").toUpperCase() || null;
  if (code_atc && !/^[A-Z]([0-9]{2}([A-Z]([A-Z]([0-9]{2})?)?)?)?$/.test(code_atc)) {
    a.push(avertit(`Code ATC « ${get("code_atc")} » mal écrit : non repris.`));
    code_atc = null;
  }
  const titulaire = texteBorne(get("titulaire"), 300, "Titulaire", a, 2);
  if (!get("titulaire")) a.push(avertit("Titulaire manquant."));
  const pays = (k: string, quoi: string) => {
    const v = get(k);
    if (!v) return null;
    const p = lirePays(v);
    if (!p) a.push(avertit(`Pays ${quoi} « ${v} » non reconnu : à vérifier.`));
    return p;
  };
  const substances = lireSubstances(get("dci"), get("dosage"), listes.unite, a);
  if (!substances.length) a.push(avertit("DCI manquante."));
  if (!numero || !nom || !statut || numero.length > 60 || nom.length > 300) return null;
  return {
    numero,
    nom,
    categorie,
    substances,
    forme,
    voie,
    code_atc,
    presentation: texteBorne(get("presentation"), 300, "Présentation", a),
    titulaire,
    titulaire_pays: pays("titulaire_pays", "du titulaire"),
    fabricant: texteBorne(get("fabricant"), 300, "Fabricant", a, 2),
    fabricant_pays: pays("fabricant_pays", "du fabricant"),
    ...dates,
    statut,
  };
}

function lireEtablissement(get: (k: string) => string, listes: Listes, jour: string, a: Anomalie[]): DonneesEtablissement | null {
  const numero = get("numero").replace(/\s+/g, " ").toUpperCase();
  const nom = get("nom").replace(/\s+/g, " ");
  if (!numero) a.push(bloque("Numéro de licence ou d'agrément manquant."));
  else if (numero.length > 60) a.push(bloque("Numéro de licence de plus de 60 caractères."));
  if (!nom) a.push(bloque("Nom de l'établissement manquant."));
  else if (nom.length < 2) a.push(bloque("Nom de l'établissement trop court (deux caractères au moins)."));
  else if (nom.length > 300) a.push(bloque("Nom de l'établissement de plus de 300 caractères."));
  const t = normaliser(get("type"));
  const type = !t || t.startsWith("licence") ? "licence" : t.startsWith("agrement") ? "agrement" : null;
  if (!type) a.push(bloque(`Type d'autorisation « ${get("type")} » inconnu : licence ou agrément.`));
  const c = get("categorie");
  const categorie = c ? coder(listes.categorie_etablissement, c) : null;
  if (!c) a.push(bloque("Catégorie manquante."));
  else if (!categorie) a.push(bloque(`Catégorie « ${c} » absente de la liste : l'ajouter au paramétrage (catégories d'établissements) ou corriger le fichier.`));
  else if (!categorie.actif) a.push(bloque(`Catégorie « ${c} » retirée de la liste du paramétrage.`));
  const s = normaliser(get("statut"));
  const statuts = s ? STATUTS_ETAB[s] : (["actif", "valide"] as const);
  if (!statuts) a.push(bloque(`Statut « ${get("statut")} » inconnu : en activité, suspendu ou fermé.`));
  const dates = lireDates(get, a, jour, "etablissements");
  const coord = (k: "latitude" | "longitude", max: number) => {
    const v = get(k).replace(",", ".");
    if (!v) return null;
    if (Number.isFinite(Number(v)) && Math.abs(Number(v)) <= max) return v;
    a.push(avertit(`${k === "latitude" ? "Latitude" : "Longitude"} « ${get(k)} » illisible : non reprise.`));
    return null;
  };
  if (!numero || !type || !categorie?.actif || !statuts || numero.length > 60 || nom.length < 2 || nom.length > 300) return null;
  return {
    numero,
    type,
    nom,
    categorie: categorie.code,
    adresse: texteBorne(get("adresse"), 300, "Adresse", a),
    commune: texteBorne(get("commune"), 120, "Commune", a),
    departement: texteBorne(get("departement"), 120, "Département", a),
    responsable_nom: texteBorne(get("responsable_nom"), 200, "Responsable", a),
    latitude: coord("latitude", 90),
    longitude: coord("longitude", 180),
    ...dates,
    statut_etablissement: statuts[0],
    statut: statuts[1],
  };
}

export type ErreurLecture = { erreur: string };

/** Lit un fichier entier : colonnes, puis chaque ligne contrôlée. Les doublons du fichier sont repérés ici. */
export function lire(nature: Nature, octets: Uint8Array, listes: Listes, jour: string): Lecture | ErreurLecture {
  const d = decoder(octets);
  if (!d) return { erreur: "Ce fichier n'est pas un texte : enregistrez le tableur au format CSV, puis réessayez." };
  const separateur = separateurDe(d.texte);
  const brutes = lireCsv(d.texte, separateur);
  const entetes = brutes[0] ?? [];
  const { colonnes: cols, index } = colonnes(nature, entetes);
  if (!cols.reconnues.length) return { erreur: "Aucune colonne reconnue : partez du modèle de fichier, ou renommez les en-têtes." };
  if (cols.manquantes.length) return { erreur: `Colonne manquante : ${cols.manquantes.join(", ")}. Partez du modèle de fichier.` };
  const lignes: LigneLue[] = [];
  for (let n = 1; n < brutes.length; n++) {
    const b = brutes[n]!;
    if (b.every((x) => !cellule(x))) continue;
    if (lignes.length >= LIGNES_MAX) return { erreur: `Plus de ${LIGNES_MAX.toLocaleString("fr-FR")} lignes : découpez le fichier.` };
    const get = (k: string) => {
      const i = index.get(k);
      return i === undefined ? "" : cellule(b[i]);
    };
    const anomalies: Anomalie[] = [];
    const donnees = nature === "amm" ? lireAmm(get, listes, jour, anomalies) : lireEtablissement(get, listes, jour, anomalies);
    const valeurs: Record<string, string> = {};
    entetes.forEach((e, i) => {
      const v = cellule(b[i]);
      if (e.trim() && v) valeurs[e.trim()] = v;
    });
    lignes.push({ ligne: n + 1, cle: get("numero").replace(/\s+/g, " ").toUpperCase() || null, nom: get("nom") || null, valeurs, donnees, anomalies });
  }
  if (!lignes.length) return { erreur: "Le fichier n'a aucune ligne sous l'en-tête." };
  doublons(nature, lignes);
  return { encodage: d.encodage, separateur, colonnes: cols, lignes };
}

/** Un même numéro deux fois : identique, la seconde est un doublon sans suite ; différent, toutes sont écartées. */
function doublons(nature: Nature, lignes: LigneLue[]) {
  const parCle = new Map<string, LigneLue[]>();
  for (const l of lignes) if (l.cle) parCle.set(l.cle, [...(parCle.get(l.cle) ?? []), l]);
  for (const l of parCle.values()) {
    if (l.length < 2) continue;
    const premiere = l[0]!;
    const identiques = l.every((x) => x.donnees && premiere.donnees && !ecarts(nature, valeursComparees(nature, premiere.donnees), valeursComparees(nature, x.donnees)).length);
    if (identiques) {
      for (const x of l.slice(1)) {
        x.doublonDe = premiere.ligne;
        x.anomalies.push(avertit(`Doublon exact de la ligne ${premiere.ligne}.`));
      }
    } else {
      for (const x of l) {
        const autres = l.filter((y) => y !== x).map((y) => y.ligne);
        x.anomalies.push(bloque(`Même numéro que la ligne ${autres.join(", ")}, avec d'autres valeurs.`));
      }
    }
  }
}

// ── Comparaison avec SIRI ──────────────────────────────────────────────

/** Les valeurs comparées entre le fichier et SIRI (textes bruts, dates AAAA-MM-JJ). */
export type Valeurs = Record<string, string | null>;

const COMPARES: Record<Nature, Record<string, { libelle: string; cle: (v: string) => string; date?: boolean }>> = {
  amm: {
    nom: { libelle: "nom", cle: normaliser },
    titulaire: { libelle: "titulaire", cle: cleOrganisation },
    dci: { libelle: "DCI", cle: (v) => v.split("+").map(normaliser).sort().join("+") },
    delivree_le: { libelle: "date de délivrance", cle: (v) => v, date: true },
    expire_le: { libelle: "date d'expiration", cle: (v) => v, date: true },
    statut: { libelle: "statut", cle: (v) => v },
  },
  etablissements: {
    nom: { libelle: "nom", cle: normaliser },
    categorie: { libelle: "catégorie", cle: (v) => v },
    commune: { libelle: "commune", cle: normaliser },
    type: { libelle: "type d'autorisation", cle: (v) => v },
    delivree_le: { libelle: "date de délivrance", cle: (v) => v, date: true },
    expire_le: { libelle: "date d'expiration", cle: (v) => v, date: true },
    statut: { libelle: "statut", cle: (v) => v },
  },
};

export function valeursComparees(nature: Nature, d: DonneesAmm | DonneesEtablissement): Valeurs {
  if (nature === "amm") {
    const x = d as DonneesAmm;
    return {
      nom: x.nom,
      titulaire: x.titulaire,
      dci: x.substances.length ? x.substances.map((s) => s.dci).join(" + ") : null,
      delivree_le: x.delivree_le,
      expire_le: x.expire_le,
      statut: x.statut,
    };
  }
  const x = d as DonneesEtablissement;
  return { nom: x.nom, categorie: x.categorie, commune: x.commune, type: x.type, delivree_le: x.delivree_le, expire_le: x.expire_le, statut: x.statut };
}

export type Ecart = { champ: string; libelle: string; fichier: string; siri: string };

/** Ce qui diffère : seulement ce que le fichier renseigne (SIRI peut en savoir plus). */
export function ecarts(nature: Nature, fichier: Valeurs, siri: Valeurs): Ecart[] {
  const r: Ecart[] = [];
  for (const [k, c] of Object.entries(COMPARES[nature])) {
    const f = fichier[k] ?? null;
    if (f === null) continue;
    const s = siri[k] ?? null;
    if (s !== null && c.cle(f) === c.cle(s)) continue;
    r.push({ champ: k, libelle: c.libelle, fichier: c.date ? fr(f) : f, siri: s === null ? "vide" : c.date ? fr(s) : s });
  }
  return r;
}

export type LigneClassee = LigneLue & { sort: Sort };

/**
 * Le sort de chaque ligne au regard de SIRI : `existants` donne, par numéro,
 * ce que SIRI tient déjà ; `organisations` les clés des organisations connues
 * (cleOrganisation). Les organisations absentes sont annoncées à leur première
 * ligne reprise : la reprise les crée.
 */
export function classer(nature: Nature, lignes: LigneLue[], existants: Map<string, Valeurs>, organisations: Set<string>): LigneClassee[] {
  const nouvelles = new Set<string>();
  const sorts = new Map<number, Sort>();
  return lignes.map((l) => {
    const anomalies = [...l.anomalies];
    const annoncer = (nom: string | null, pays: string | null, quoi: string) => {
      const k = nom ? cleOrganisation(nom) : "";
      if (!k || organisations.has(k) || nouvelles.has(k)) return;
      nouvelles.add(k);
      anomalies.push(avertit(`${quoi} « ${nom} » absent de SIRI : créé à la reprise${pays ? "" : ", pays non renseigné (Bénin retenu, à corriger dans sa fiche)"}.`));
    };
    // Une ligne déjà dans SIRI n'écrit rien : ses avertissements de lecture sont sans objet.
    const sansSuite = (garder: (a: Anomalie) => boolean = () => false): Sort => {
      const gardees = anomalies.filter(garder);
      anomalies.splice(0, anomalies.length, ...gardees);
      return "deja";
    };
    const sortDe = (): Sort => {
      if (!l.donnees || anomalies.some((a) => a.gravite === "bloquante")) return "ecartee";
      if (l.doublonDe) {
        if (sorts.get(l.doublonDe) !== "ecartee") return sansSuite((a) => a.message.startsWith("Doublon exact"));
        anomalies.push(bloque(`Doublon de la ligne ${l.doublonDe}, écartée.`));
        return "ecartee";
      }
      const s = existants.get(l.cle!);
      if (s) {
        const e = ecarts(nature, valeursComparees(nature, l.donnees), s);
        if (!e.length) return sansSuite();
        anomalies.push(bloque(`Déjà dans SIRI avec d'autres valeurs : ${e.map((x) => `${x.libelle} (SIRI : ${x.siri} ; fichier : ${x.fichier})`).join(", ")}. Corriger SIRI ou le fichier.`));
        return "ecartee";
      }
      if (nature === "amm") {
        const d = l.donnees as DonneesAmm;
        annoncer(d.titulaire, d.titulaire_pays, "Titulaire");
        annoncer(d.fabricant, d.fabricant_pays, "Fabricant");
      }
      return "reprise";
    };
    const sort = sortDe();
    sorts.set(l.ligne, sort);
    // Les anomalies bloquantes d'abord : ce qui empêche la reprise se lit en premier.
    anomalies.sort((a, b) => Number(b.gravite === "bloquante") - Number(a.gravite === "bloquante"));
    return { ...l, anomalies, sort };
  });
}

export type Decompte = { lignes: number; reprise: number; deja: number; ecartee: number; avertissements: number };

export function compter(l: readonly LigneClassee[]): Decompte {
  const c: Decompte = { lignes: l.length, reprise: 0, deja: 0, ecartee: 0, avertissements: 0 };
  for (const x of l) {
    c[x.sort]++;
    if (x.sort !== "ecartee" && x.anomalies.some((a) => a.gravite === "avertissement")) c.avertissements++;
  }
  return c;
}

/** Taux de réconciliation : lignes du fichier que SIRI tient avec les mêmes valeurs. */
export const taux = (concordantes: number, lignes: number) => (lignes ? concordantes / lignes : 0);

// ── Fichiers rendus ────────────────────────────────────────────────────

/** Le modèle de fichier : les en-têtes reconnus et une ligne d'exemple fictive. */
export function modele(nature: Nature): { entete: string[]; exemple: string[] } {
  return { entete: CHAMPS[nature].map((c) => c.libelle), exemple: CHAMPS[nature].map((c) => c.exemple) };
}

/** Les lignes du rapport de reprise : une par ligne du fichier, avec son sort et ses anomalies. */
export function lignesRapport(l: readonly { ligne: number; cle: string | null; nom: string | null; sort: Sort; anomalies: Anomalie[] }[]): string[][] {
  return l.map((x) => [
    String(x.ligne),
    x.cle ?? "",
    x.nom ?? "",
    SORTS[x.sort],
    x.anomalies.filter((a) => a.gravite === "bloquante").map((a) => a.message).join(" | "),
    x.anomalies.filter((a) => a.gravite === "avertissement").map((a) => a.message).join(" | "),
  ]);
}
export const ENTETE_RAPPORT = ["Ligne", "Numéro", "Nom", "Sort", "Anomalies bloquantes", "Avertissements"];
