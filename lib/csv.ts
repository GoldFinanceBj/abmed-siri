// CSV lisible par Excel en français : séparateur « ; », BOM UTF-8, fins de
// ligne CRLF, et formules neutralisées (=, +, -, @) à l'ouverture.

export function cellule(valeur: string | number | boolean | null | undefined): string {
  let v = valeur === null || valeur === undefined ? "" : String(valeur);
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return /[";\n\r]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
}

export function csv(entete: string[], lignes: (string | number | boolean | null | undefined)[][]): string {
  return "﻿" + [entete, ...lignes].map((l) => l.map(cellule).join(";")).join("\r\n") + "\r\n";
}
