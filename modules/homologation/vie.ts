import "server-only";
import type { Sql } from "@/lib/base";
import { LIBELLES_NATURE_VIE, resumeVie, type NatureVie } from "@/modules/homologation/actes-regles";
import { prixEnVigueur } from "@/modules/homologation/actes";

// Histoire des autorisations (lot 3, #53e) : délivrance, renouvellements,
// variations, prix, suspensions et saisies au référentiel, lus dans
// vie_autorisation (ajout seul), avec l'acte qui fonde chaque ligne, le
// dossier d'où il vient et le prix grossiste en vigueur. La lecture ne
// décide de rien : l'écran qui l'appelle a déjà vérifié que le compte voit
// l'autorisation, et le document comme le dossier gardent leurs propres
// contrôles quand on les ouvre.

export type LigneVie = {
  id: string;
  nature: NatureVie;
  libelle: string;
  resume: string;
  le: string;
  statut: string;
  motif: string | null;
  acte: { numero: string; documentId: string } | null;
  dossier: string | null;
  /** Agent qui a inscrit la ligne : réservé aux écrans de l'agence. */
  par: string | null;
};

export type Histoire = { prix: { montant: number; du: string } | null; lignes: LigneVie[] };

type Brut = {
  id: string;
  autorisation_id: string;
  nature: NatureVie;
  le: string;
  statut: string;
  details: Record<string, unknown>;
  motif: string | null;
  doc_numero: string | null;
  doc_id: string | null;
  dossier: string | null;
  par: string | null;
};

/** Histoire de chaque autorisation demandée, la plus récente d'abord ; `agence` ajoute qui a inscrit chaque ligne. */
export async function histoires(sql: Sql, ids: string[], jour: string, agence: boolean): Promise<Record<string, Histoire>> {
  const sortie: Record<string, Histoire> = {};
  if (!ids.length) return sortie;
  const lignes = await sql<Brut[]>`
    select v.id, v.autorisation_id, v.nature, v.le::text as le, v.statut, v.details, v.motif,
      d.numero as doc_numero, case when d.etat = 'pret' and d.annule_le is null then d.id end as doc_id,
      x.numero as dossier, trim(coalesce(c.prenom, '') || ' ' || coalesce(c.nom, '')) as par
    from vie_autorisation v
    left join acte_homologation a on a.id = v.acte_id
    left join document d on d.id = a.document_id
    left join dossier x on x.id = v.dossier_id
    left join compte c on c.id = v.cree_par
    where v.autorisation_id = any(${ids}::uuid[])
    order by v.le desc, v.cree_le desc`;
  const prix = await Promise.all(ids.map((id) => prixEnVigueur(sql, id, jour)));
  ids.forEach((id, i) => (sortie[id] = { prix: prix[i] ?? null, lignes: [] }));
  for (const l of lignes) {
    sortie[l.autorisation_id]!.lignes.push({
      id: l.id,
      nature: l.nature,
      libelle: LIBELLES_NATURE_VIE[l.nature],
      resume: resumeVie(l.nature, l.details),
      le: l.le,
      statut: l.statut,
      motif: agence ? l.motif : null,
      acte: l.doc_id && l.doc_numero ? { numero: l.doc_numero, documentId: l.doc_id } : null,
      dossier: l.dossier,
      par: agence ? l.par || null : null,
    });
  }
  return sortie;
}
