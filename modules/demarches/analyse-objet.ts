import "server-only";
import type postgres from "postgres";
import { peut, peutRepondrePourLaboratoire, peutVoirFonction, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import type { ObjetPieces } from "@/modules/ged/objets";
import { lienAnalysePortail, type Resultat } from "@/modules/demarches/laboratoire-regles";

// Une demande d'analyse comme objet de pièces (0042 ; lot 6, #6c). Léger :
// la GED le charge sans le module des démarches.

type Executeur = Sql | postgres.TransactionSql<{ dateSeule: string }>;

export type LigneAnalysePieces = { id: string; dossier_id: string; numero: string; laboratoire_id: string | null; resultat: Resultat | null; rendu_le: Date | null; confiee_par: string | null };
export const SELECT_ANALYSE_PIECES = "a.id, a.dossier_id, d.numero, a.laboratoire_id, a.resultat, a.rendu_le, a.confiee_par";
export const FROM_ANALYSE_PIECES = "analyse_laboratoire a join dossier d on d.id = a.dossier_id";

/**
 * Une analyse comme objet de pièces (0042) : le laboratoire de l'agence voit
 * tout et dépose jusqu'au résultat rendu ; le laboratoire partenaire (un compte
 * du portail qui le représente) voit les pièces partagées et dépose les
 * siennes (le certificat) tant qu'il n'a pas répondu.
 */
export async function objetAnalyse(sql: Executeur, c: Compte, a: LigneAnalysePieces): Promise<ObjetPieces> {
  let partenaire = false;
  if (c.espace === "usagers" && a.laboratoire_id) {
    const [r] = await sql<{ compte_id: string; debut: Date; fin: Date | null }[]>`
      select compte_id, debut, fin from representation
      where organisation_id = ${a.laboratoire_id} and compte_id = ${c.id} and debut <= now() and (fin is null or fin > now()) limit 1`;
    partenaire = !!r && peutRepondrePourLaboratoire(c, r, new Date());
  }
  const ouvert = a.rendu_le === null;
  const connu = (x: Compte) => (x.espace === "agents" ? peutVoirFonction(x, "lt") : x.id === c.id && partenaire);
  const depose = (x: Compte) =>
    ouvert && connu(x) && (x.espace === "usagers" ? a.resultat === null : peut(x, "laboratoire.ouvrir") || peut(x, "laboratoire.lire"));
  const voit: ObjetPieces["voit"] = (x, p) => connu(x) && (x.espace === "agents" || p.visibilite === "dossier");
  return {
    type: "analyse_laboratoire",
    id: a.id,
    numero: a.numero,
    ouvert,
    clos: "Le résultat de cette analyse est rendu : on n'y dépose plus de pièce.",
    connu,
    depose,
    voit,
    versionne: (x, p) => !p.retiree && p.origine === x.espace && depose(x) && voit(x, p),
    telecharge: (x, p, an) => voit(x, p) && (an === "saine" || an === "non_analysee"),
    aPrevenir: async (s, auteur) => {
      if (auteur.espace === "agents") {
        if (!a.laboratoire_id) return [];
        const l = await s<{ compte_id: string }[]>`
          select distinct compte_id from representation where organisation_id = ${a.laboratoire_id} and debut <= now() and (fin is null or fin > now())`;
        return l.map((x) => x.compte_id);
      }
      return a.confiee_par ? [a.confiee_par] : [];
    },
    notification: {
      dossierId: null,
      // Le lien mène l'autre côté : le portail du laboratoire si l'auteur est un agent, le dossier sinon.
      lien: (auteur) => (auteur.espace === "agents" ? lienAnalysePortail(a.numero) : `/dossiers/${a.numero}`),
      titre: `Nouvelle pièce · ${a.numero}`,
    },
    partie: "le laboratoire partenaire",
  };
}
