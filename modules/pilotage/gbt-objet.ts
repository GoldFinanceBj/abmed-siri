import "server-only";
import { peutPiloter, peutVerserPreuveGbt, type Compte } from "@/lib/autorisation";
import type { ObjetPieces } from "@/modules/ged/objets";

// Un indicateur GBT comme objet de pièces (0037) : les preuves que l'agence
// verse elle-même (une procédure écrite et signée, par exemple). Qui pilote
// les voit et les télécharge ; verser demande le droit des preuves. Pièces
// internes à l'agence, sans autre partie à prévenir.

export type LigneIndicateur = { id: string; code: string };

export const numeroIndicateur = (code: string) => `GBT ${code}`;
export const lienIndicateur = (code: string) => `/pilotage/gbt?i=${encodeURIComponent(code)}`;
/** Le code d'un numéro « GBT SR03.04 » ; null s'il n'en a pas la forme. */
export function codeDuNumero(numero: string): string | null {
  const m = /^GBT ([A-Z]{2}\d{2}\.\d{2}|PERF)$/.exec(numero);
  return m ? m[1]! : null;
}

export function objetIndicateur(x: LigneIndicateur): ObjetPieces {
  const connu = (c: Compte) => peutPiloter(c);
  const voit: ObjetPieces["voit"] = (c, p) => connu(c) && p.visibilite === "interne";
  return {
    type: "indicateur_gbt",
    id: x.id,
    numero: numeroIndicateur(x.code),
    ouvert: true,
    clos: "",
    interne: true,
    connu,
    depose: (c) => peutVerserPreuveGbt(c),
    voit,
    versionne: (c, p) => !p.retiree && p.origine === "agents" && peutVerserPreuveGbt(c) && voit(c, p),
    telecharge: (c, p, a) => voit(c, p) && (a === "saine" || a === "non_analysee"),
    aPrevenir: async () => [],
    notification: { dossierId: null, lien: () => lienIndicateur(x.code), titre: `Nouvelle preuve · ${numeroIndicateur(x.code)}` },
    partie: "l'agence",
  };
}
