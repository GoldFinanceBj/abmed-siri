import "server-only";
import type { Sql } from "@/lib/base";
import { etatAutorisation, motif, type Etat, type StatutAutorisation } from "@/modules/referentiels/referentiels";

// Répertoire public des médicaments autorisés (lot 3, #53e ; HOM-12, ERG-04,
// ACC-15) : consultation sans compte. Tout se lit dans la vue
// repertoire_public (migration 0028) — les AMM notifiées au titulaire, sans
// dossier, sans personne, sans prix — et rien d'autre : ce qu'une page
// publique montre ne peut pas déborder de ce que la vue publie.

export type MedicamentPublic = {
  id: string;
  numero: string;
  sigle: string;
  libelle: string;
  produit: string;
  forme: string | null;
  voie: string | null;
  substances: string | null;
  code_atc: string | null;
  titulaire: string | null;
  titulaire_pays: string | null;
  statut: StatutAutorisation;
  delivree_le: string | null;
  expire_le: string | null;
  suspension_fin: string | null;
  publiee_le: string;
  /** État au jour de la consultation : une AMM échue se lit expirée. */
  etat: Etat;
};

/** Filtres de la liste : par défaut, ce qui peut être dispensé ou l'a été récemment (en vigueur et suspendus). */
export const FILTRES_REPERTOIRE = { courants: "En vigueur ou suspendus", valide: "En vigueur", suspendue: "Suspendus", retires: "Retirés ou expirés" } as const;
export type FiltreRepertoire = keyof typeof FILTRES_REPERTOIRE;

const COLONNES = (sql: Sql) => sql`
  id, numero, sigle, libelle, produit, forme, voie, substances, code_atc, titulaire, titulaire_pays, statut,
  delivree_le::text as delivree_le, expire_le::text as expire_le, suspension_fin::text as suspension_fin, publiee_le::text as publiee_le`;

type Ligne = Omit<MedicamentPublic, "etat">;
const avecEtat = (x: Ligne, jour: string): MedicamentPublic => ({ ...x, etat: etatAutorisation(x, jour) });

export function filtreRepertoire(x: string | undefined): FiltreRepertoire {
  return x && x in FILTRES_REPERTOIRE ? (x as FiltreRepertoire) : "courants";
}

/** Recherche par nom, substance, titulaire ou numéro d'AMM, sans accents ni casse. */
export async function chercherMedicaments(sql: Sql, q: string | undefined, filtre: FiltreRepertoire, jour: string, limite = 200): Promise<MedicamentPublic[]> {
  const m = motif(q);
  const enVigueur = sql`(statut = 'valide' and (expire_le is null or expire_le >= ${jour}))`;
  const etat = {
    courants: sql`(${enVigueur} or statut = 'suspendue')`,
    valide: enVigueur,
    suspendue: sql`statut = 'suspendue'`,
    retires: sql`(statut in ('retiree', 'expiree') or (statut = 'valide' and expire_le < ${jour}))`,
  }[filtre];
  const l = await sql<Ligne[]>`
    select ${COLONNES(sql)} from repertoire_public
    where ${etat}
      and ${m ? sql`(contient(produit, ${m}) or contient(substances, ${m}) or contient(titulaire, ${m}) or contient(numero, ${m}) or contient(code_atc, ${m}))` : sql`true`}
    order by lower(produit), numero
    limit ${limite}`;
  return l.map((x) => avecEtat(x, jour));
}

/** Un médicament du répertoire, par le numéro de son AMM (forme citable : « AMM-BJ-2023-0412 »). */
export async function medicamentPublic(sql: Sql, numero: string, jour: string): Promise<MedicamentPublic | null> {
  if (!/^[A-Z0-9][A-Z0-9-]{3,40}$/.test(numero)) return null;
  const [x] = await sql<Ligne[]>`select ${COLONNES(sql)} from repertoire_public where numero = ${numero}`;
  return x ? avecEtat(x, jour) : null;
}

/**
 * L'autorisation qu'un acte publié a fondée ou modifiée, telle que le
 * répertoire la montre aujourd'hui : la vérification d'une décision dit
 * aussi si l'AMM est encore en vigueur.
 */
export async function medicamentDuCode(sql: Sql, code: string, jour: string): Promise<MedicamentPublic | null> {
  const [x] = await sql<Ligne[]>`
    select ${COLONNES(sql)} from repertoire_public
    where id = (select a.autorisation_id from acte_homologation a join document d on d.id = a.document_id
                where d.code_verification = ${code} and a.statut = 'publie')`;
  return x ? avecEtat(x, jour) : null;
}
