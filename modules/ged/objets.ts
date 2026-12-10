import "server-only";
import {
  peutDeposerSurDossier,
  peutLireDossier,
  peutTelechargerVersion,
  peutVersionnerPiece,
  peutVoirPiece,
  type Compte,
  type PorteePiece,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { destinataires } from "@/modules/dossiers/echanges";
import type { Fiche } from "@/modules/dossiers/fiche";

// Ce à quoi une pièce se rattache (0006, élargi en 0033, 0037 et 0042) : un dossier,
// un rapport périodique de sécurité, un indicateur GBT (preuves versées) ou une
// analyse confiée au laboratoire (certificat du laboratoire partenaire). Chaque objet dit qui y voit, y dépose et
// complète les pièces ; la GED (pieces.ts) n'applique que ces règles.

export type TypeObjet = "dossier" | "rapport_periodique" | "indicateur_gbt" | "analyse_laboratoire";
export type Analyse = "en_attente" | "saine" | "infectee" | "non_analysee";

export type ObjetPieces = {
  type: TypeObjet;
  id: string;
  numero: string;
  /** L'objet accepte encore des pièces. */
  ouvert: boolean;
  /** Pourquoi il n'en accepte plus. */
  clos: string;
  /** Pièces internes à l'agence seulement : pas de choix de visibilité. */
  interne?: boolean;
  /** L'objet existe pour ce compte (sinon : introuvable, même pour un message). */
  connu(c: Compte): boolean;
  /** Déposer une nouvelle pièce. */
  depose(c: Compte): boolean;
  voit(c: Compte, p: PorteePiece): boolean;
  versionne(c: Compte, p: PorteePiece): boolean;
  telecharge(c: Compte, p: PorteePiece, analyse: Analyse): boolean;
  /** L'autre côté : qui une nouvelle pièce visible du demandeur (ou du titulaire) prévient. */
  aPrevenir(sql: Sql, c: Compte, jour: string): Promise<string[]>;
  /** Notification d'une nouvelle pièce : rattachée au dossier, ou par un lien. */
  notification: { dossierId: string | null; lien: (c: Compte) => string | null; titre: string };
  /** Côté usager : le demandeur d'un dossier, le titulaire d'un rapport. */
  partie: string;
};

/** Un dossier : les règles des pièces de 0006, inchangées. */
export function objetDossier(f: Fiche): ObjetPieces {
  return {
    type: "dossier",
    id: f.id,
    numero: f.numero,
    ouvert: f.statut === "en_cours",
    clos: "Ce dossier est clos : on n'y dépose plus de pièce.",
    connu: (c) => c.espace === "agents" || peutLireDossier(c, f.portee),
    depose: (c) => peutDeposerSurDossier(c, f.portee),
    voit: (c, p) => peutVoirPiece(c, f.portee, p),
    versionne: (c, p) => peutVersionnerPiece(c, f.portee, p),
    telecharge: (c, p, a) => peutTelechargerVersion(c, f.portee, p, a),
    aPrevenir: (sql, c, jour) => destinataires(sql, f, c, jour),
    notification: { dossierId: f.id, lien: () => null, titre: `Nouvelle pièce · ${f.numero}` },
    partie: "le demandeur",
  };
}
