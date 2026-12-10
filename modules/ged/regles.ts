// Règles d'un dépôt de pièce, pures (testées seules) : types acceptés, déduits
// de l'extension ET vérifiés sur les premiers octets — un exécutable renommé
// en .pdf est refusé ; le type annoncé par le navigateur n'est jamais cru.
// Tailles : morceaux de 4 Mio au plus (passent par SIRI, sous la limite d'une
// requête), fichier de 1 Gio au plus.

export const TAILLE_MORCEAU = 4 * 1024 * 1024;
export const TAILLE_MAX = 1024 * 1024 * 1024;
/** Un envoi interrompu se reprend pendant ce délai ; ensuite, ses morceaux sont effacés. */
export const DUREE_ENVOI_HEURES = 48;
/** Parties de l'assemblage dans le stockage (S3 : 5 Mio au moins, sauf la dernière). */
export const TAILLE_PARTIE = 2 * TAILLE_MORCEAU;

type Famille = "pdf" | "ole" | "zip" | "jpeg" | "png" | "tiff" | "xml" | "texte";

export const TYPES: Record<string, { mime: string; famille: Famille }> = {
  pdf: { mime: "application/pdf", famille: "pdf" },
  doc: { mime: "application/msword", famille: "ole" },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", famille: "zip" },
  xls: { mime: "application/vnd.ms-excel", famille: "ole" },
  xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", famille: "zip" },
  ppt: { mime: "application/vnd.ms-powerpoint", famille: "ole" },
  pptx: { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", famille: "zip" },
  odt: { mime: "application/vnd.oasis.opendocument.text", famille: "zip" },
  ods: { mime: "application/vnd.oasis.opendocument.spreadsheet", famille: "zip" },
  zip: { mime: "application/zip", famille: "zip" },
  jpg: { mime: "image/jpeg", famille: "jpeg" },
  jpeg: { mime: "image/jpeg", famille: "jpeg" },
  png: { mime: "image/png", famille: "png" },
  tif: { mime: "image/tiff", famille: "tiff" },
  tiff: { mime: "image/tiff", famille: "tiff" },
  xml: { mime: "application/xml", famille: "xml" },
  csv: { mime: "text/csv", famille: "texte" },
  txt: { mime: "text/plain", famille: "texte" },
};

export const EXTENSIONS_ACCEPTEES = Object.keys(TYPES);

export function extension(nom: string): string {
  const i = nom.lastIndexOf(".");
  return i > 0 ? nom.slice(i + 1).toLowerCase() : "";
}

const commencePar = (o: Uint8Array, sig: number[], decalage = 0) =>
  o.length >= decalage + sig.length && sig.every((b, i) => o[decalage + i] === b);
const ascii = (t: string) => [...t].map((c) => c.charCodeAt(0));

export function signatureConforme(o: Uint8Array, famille: Famille): boolean {
  switch (famille) {
    case "pdf":
      return commencePar(o, ascii("%PDF-"));
    case "ole":
      return commencePar(o, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    case "zip":
      return commencePar(o, [0x50, 0x4b, 0x03, 0x04]) || commencePar(o, [0x50, 0x4b, 0x05, 0x06]);
    case "jpeg":
      return commencePar(o, [0xff, 0xd8, 0xff]);
    case "png":
      return commencePar(o, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "tiff":
      return commencePar(o, [0x49, 0x49, 0x2a, 0x00]) || commencePar(o, [0x4d, 0x4d, 0x00, 0x2a]);
    case "xml": {
      const debut = commencePar(o, [0xef, 0xbb, 0xbf]) ? 3 : 0;
      return commencePar(o, ascii("<?xml"), debut) || commencePar(o, ascii("<"), debut);
    }
    case "texte":
      // Un texte ne contient pas d'octet nul.
      return !o.subarray(0, 8192).includes(0);
  }
}

/** Nom de fichier conservé (affiché, proposé au téléchargement) : sans chemin ni caractère de contrôle. */
export function nettoyerNom(nom: string): string {
  const n = nom
    .split(/[\\/]/)
    .pop()!
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  return n.slice(-255);
}

export type Annonce = { ok: true; mime: string; nom: string; nbMorceaux: number } | { ok: false; message: string };

/** Contrôle de ce que le navigateur annonce avant d'envoyer : nom, taille. */
export function controlerAnnonce(nom: string, taille: number): Annonce {
  const n = nettoyerNom(nom);
  if (!n) return { ok: false, message: "Ce fichier n'a pas de nom : renommez-le puis déposez-le à nouveau." };
  if (!Number.isSafeInteger(taille) || taille <= 0) return { ok: false, message: "Ce fichier est vide. Vérifiez-le puis déposez-le à nouveau." };
  if (taille > TAILLE_MAX) {
    return { ok: false, message: "Ce fichier dépasse 1 Go : découpez-le en plusieurs fichiers (une archive ZIP par module, par exemple)." };
  }
  const type = TYPES[extension(n)];
  if (!type) {
    return {
      ok: false,
      message: "Ce type de fichier n'est pas accepté : déposez un PDF, un document bureautique, une image, un XML, un CSV ou un ZIP.",
    };
  }
  return { ok: true, mime: type.mime, nom: n, nbMorceaux: Math.ceil(taille / TAILLE_MORCEAU) };
}

/** Taille attendue du morceau n (le dernier peut être plus court). */
export function tailleAttendue(taille: number, n: number): number {
  const nb = Math.ceil(taille / TAILLE_MORCEAU);
  if (n < 0 || n >= nb) return 0;
  return n === nb - 1 ? taille - TAILLE_MORCEAU * (nb - 1) : TAILLE_MORCEAU;
}

/** Le premier morceau doit commencer comme son extension l'annonce. */
export function controlerDebut(nom: string, premiers: Uint8Array): boolean {
  const type = TYPES[extension(nom)];
  return !!type && signatureConforme(premiers, type.famille);
}

/**
 * Nom du fichier dans sa clé de stockage (minuscules, sans accents) : le
 * navigateur le reprend quand le stockage ignore le nom demandé à la lecture.
 */
export function nomDeCle(nom: string): string {
  const ext = extension(nom);
  const base = nom
    .slice(0, ext ? -(ext.length + 1) : undefined)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");
  return `${base || "fichier"}${ext && /^[a-z0-9]{1,8}$/.test(ext) ? `.${ext}` : ""}`;
}
