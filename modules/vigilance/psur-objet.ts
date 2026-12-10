import "server-only";
import type postgres from "postgres";
import { peutEnregistrerPsur, peutEvaluerPsur, peutVoirVigilance, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import type { ObjetPieces } from "@/modules/ged/objets";
import { comptesAyantDroit } from "@/modules/inspection/mesures";
import { lienPsur, lienPsurPortail, type EtatPsur } from "@/modules/vigilance/psur-regles";

// Un rapport périodique comme objet de pièces (0033) : la vigilance voit
// tout et dépose tant qu'il n'est pas évalué ; le titulaire (un compte du
// portail qui le représente, périmètre compris) voit les pièces partagées et
// dépose les siennes tant qu'il n'est pas évalué.

export type LigneRapport = { id: string; numero: string; etat: EtatPsur; organisation_id: string; produit_id: string; evaluateur_id: string | null };

type Executeur = Sql | postgres.TransactionSql<{ dateSeule: string }>;

/** Le compte du portail agit-il, à cet instant, pour le titulaire de ce produit ? */
export async function representeTitulaire(sql: Executeur, c: Compte, organisationId: string, produitId: string): Promise<boolean> {
  if (c.espace !== "usagers") return false;
  const [r] = await sql<{ n: number }[]>`
    select 1 as n from representation
    where compte_id = ${c.id} and organisation_id = ${organisationId} and debut <= now() and (fin is null or fin > now())
      and (produits is null or ${produitId}::uuid = any (produits))
    limit 1`;
  return Boolean(r);
}

/** Les comptes du portail qui représentent le titulaire de ce produit, à cet instant. */
export async function representantsDuProduit(sql: Executeur, organisationId: string, produitId: string): Promise<string[]> {
  const l = await sql<{ compte_id: string }[]>`
    select distinct compte_id from representation
    where organisation_id = ${organisationId} and debut <= now() and (fin is null or fin > now())
      and (produits is null or ${produitId}::uuid = any (produits))`;
  return l.map((x) => x.compte_id);
}

export async function objetRapport(sql: Executeur, c: Compte, r: LigneRapport): Promise<ObjetPieces> {
  const titulaire = await representeTitulaire(sql, c, r.organisation_id, r.produit_id);
  const ouvert = r.etat !== "evalue";
  const connu = (x: Compte) => (x.espace === "agents" ? peutVoirVigilance(x) : x.id === c.id && titulaire);
  const depose = (x: Compte) => ouvert && connu(x) && (x.espace === "usagers" || peutEnregistrerPsur(x) || peutEvaluerPsur(x, r.evaluateur_id));
  const voit: ObjetPieces["voit"] = (x, p) => connu(x) && (x.espace === "agents" || p.visibilite === "dossier");
  return {
    type: "rapport_periodique",
    id: r.id,
    numero: r.numero,
    ouvert,
    clos: "Ce rapport est évalué : on n'y dépose plus de pièce.",
    connu,
    depose,
    voit,
    versionne: (x, p) => !p.retiree && p.origine === x.espace && depose(x) && voit(x, p),
    telecharge: (x, p, a) => voit(x, p) && (a === "saine" || a === "non_analysee"),
    aPrevenir: async (s, auteur, jour) => {
      if (auteur.espace === "agents") return representantsDuProduit(s, r.organisation_id, r.produit_id);
      return r.evaluateur_id ? [r.evaluateur_id] : comptesAyantDroit(s, ["vigilance.psur"], jour);
    },
    notification: {
      dossierId: null,
      // Le lien mène l'autre côté : le portail si l'auteur est un agent, la vigilance sinon.
      lien: (auteur) => (auteur.espace === "agents" ? lienPsurPortail(r.numero) : lienPsur(r.numero)),
      titre: `Nouvelle pièce · ${r.numero}`,
    },
    partie: "le titulaire",
  };
}
