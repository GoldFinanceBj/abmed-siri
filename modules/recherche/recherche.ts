import "server-only";
import { peut, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { LIBELLES_FONCTIONS, type Fonction } from "@/modules/circuits/definition";
import { listeComptes } from "@/modules/administration/comptes";
import { chercherDossiers } from "@/modules/dossiers/liste";
import { libelle, listeEtablissements, listeOrganisations, listeProduits, motif, nomenclatures } from "@/modules/referentiels/referentiels";

// Recherche globale d'un agent : dossiers qu'il peut ouvrir (règle de
// peutLireDossier), référentiels s'il a referentiels.lire, comptes s'il a
// administration.comptes. Rien d'autre : ce qu'il ne peut pas ouvrir
// n'apparaît pas, même en nombre. Sans accents ni casse (0011).

export type TypeResultat = "dossier" | "produit" | "etablissement" | "organisation" | "compte";

export type Resultat = { titre: string; detail: string | null; href: string };

export type Groupe = {
  type: TypeResultat;
  libelle: string;
  resultats: Resultat[];
  /** D'autres résultats existent au-delà de la limite. */
  plus: boolean;
  /** La liste complète, filtrée par le même texte (absente : la page de recherche). */
  tous: string | null;
};

/** En dessous, on ne cherche pas : trop de résultats pour rien dire. */
export const LONGUEUR_MIN = 2;

const STATUTS = { en_cours: "en cours", clos: "clos", abandonne: "abandonné" } as const;

const avecQ = (chemin: string, q: string, autres: Record<string, string> = {}) =>
  `${chemin}?${new URLSearchParams({ q, ...autres }).toString()}`;

export async function rechercher(sql: Sql, c: Compte, brut: string, jour: string, parGroupe = 5): Promise<Groupe[]> {
  const q = brut.trim().slice(0, 80);
  const m = motif(q);
  if (c.espace !== "agents" || !m || q.length < LONGUEUR_MIN) return [];
  const n = parGroupe + 1;
  const referentiels = peut(c, "referentiels.lire");
  const comptes = peut(c, "administration.comptes");

  const [dossiers, produits, etablissements, organisations, agents, listes] = await Promise.all([
    chercherDossiers(sql, c, m, q, n),
    referentiels ? listeProduits(sql, { q }, jour, n) : [],
    referentiels ? listeEtablissements(sql, { q }, n) : [],
    referentiels ? listeOrganisations(sql, { q }, n) : [],
    comptes ? listeComptes(sql, jour, { q, etat: "tous" }, n) : [],
    referentiels ? nomenclatures(sql, ["forme"]) : {},
  ]);

  const groupe = (type: TypeResultat, libelle: string, l: Resultat[], tous: string | null): Groupe => ({
    type,
    libelle,
    resultats: l.slice(0, parGroupe),
    plus: l.length > parGroupe,
    tous,
  });

  const groupes: Groupe[] = [
    groupe(
      "dossier",
      "Dossiers",
      dossiers.map((d) => ({
        titre: `${d.numero} · ${d.objet}`,
        detail: [LIBELLES_FONCTIONS[d.fonction as Fonction] ?? d.fonction, STATUTS[d.statut]].join(", "),
        href: `/dossiers/${encodeURIComponent(d.numero)}`,
      })),
      null,
    ),
    groupe(
      "produit",
      "Produits et AMM",
      produits.map((p) => ({
        titre: [p.nom, libelle(listes, "forme", p.forme)].filter(Boolean).join(", "),
        detail: p.autorisation ? `AMM ${p.autorisation.numero}` : (p.dci ?? "Sans AMM"),
        href: `/referentiels/produits?id=${p.id}`,
      })),
      avecQ("/referentiels/produits", q),
    ),
    groupe(
      "etablissement",
      "Établissements",
      etablissements.map((e) => ({
        titre: e.nom,
        detail: [e.commune, e.organisation].filter(Boolean).join(" · ") || null,
        href: `/referentiels/etablissements?id=${e.id}`,
      })),
      avecQ("/referentiels/etablissements", q),
    ),
    groupe(
      "organisation",
      "Organisations",
      organisations.map((o) => ({
        titre: o.sigle ? `${o.raison_sociale} (${o.sigle})` : o.raison_sociale,
        detail: [o.ville, o.pays].filter(Boolean).join(", ") || null,
        href: `/referentiels/organisations?id=${o.id}`,
      })),
      avecQ("/referentiels/organisations", q),
    ),
    groupe(
      "compte",
      "Comptes des agents",
      agents.map((a) => ({
        titre: [a.prenom, a.nom].filter(Boolean).join(" "),
        detail: a.actif ? a.courriel : `${a.courriel} · désactivé`,
        href: `/administration/comptes/${a.id}`,
      })),
      avecQ("/administration/comptes", q, { etat: "tous" }),
    ),
  ];
  return groupes.filter((g) => g.resultats.length);
}
