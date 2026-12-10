import "server-only";
import { peutVoirFonction, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import type { NatureTexte } from "@/modules/demarches/decision-regles";
import type { NatureEvenementEssai, StatutEssai } from "@/modules/demarches/essais-regles";

// Ce que les décisions des démarches ont inscrit (lot 6, #6e LR, #6f NRS) :
// les lots libérés et le répertoire des textes, lus par les agents de la
// fonction ; et, pour le public, le registre des essais et les textes à
// diffusion publique, lus dans les seules vues publiées (essais_publics,
// evenements_essais_publics, textes_publics : migration 0043).

export type LotLibere = {
  certificat: string;
  produit: string;
  demandeur: string | null;
  lot: string;
  doses: number | null;
  perimeLe: string;
  libereLe: string;
  apresAnalyse: boolean;
  dossier: string;
};

/** Les lots libérés, pour qui voit la fonction LR ; null sinon. */
export async function lotsLiberes(sql: Sql, c: Compte): Promise<LotLibere[] | null> {
  if (!peutVoirFonction(c, "lr")) return null;
  const l = await sql<{
    certificat: string; produit: string; demandeur: string | null; lot: string; doses: number | null; perime_le: string;
    libere_le: string; apres_analyse: boolean; dossier: string;
  }[]>`
    select l.certificat, p.nom as produit, coalesce(o.sigle, o.raison_sociale) as demandeur, l.lot, l.doses, l.perime_le, l.libere_le,
           l.apres_analyse, d.numero as dossier
    from lot_libere l
    join produit p on p.id = l.produit_id
    join dossier d on d.id = l.dossier_id
    left join organisation o on o.id = l.organisation_id
    order by l.libere_le desc, l.certificat desc
    limit 500`;
  return l.map((x) => ({
    certificat: x.certificat, produit: x.produit, demandeur: x.demandeur, lot: x.lot, doses: x.doses, perimeLe: x.perime_le,
    libereLe: x.libere_le, apresAnalyse: x.apres_analyse, dossier: x.dossier,
  }));
}

export type TexteRepertoire = {
  nature: NatureTexte;
  reference: string;
  titre: string;
  resume: string | null;
  domaine: string | null;
  signeLe: string;
  publieLe: string;
  diffusion: "publique" | "interne";
  abroge: string | null;
  abrogePar: string | null;
  abrogeLe: string | null;
  dossier: string;
};

/** Le répertoire des textes (diffusion publique et interne), pour qui voit la fonction NRS ; null sinon. */
export async function repertoireTextes(sql: Sql, c: Compte): Promise<TexteRepertoire[] | null> {
  if (!peutVoirFonction(c, "nrs")) return null;
  const l = await sql<{
    nature: NatureTexte; reference: string; titre: string; resume: string | null; domaine: string | null; signe_le: string; publie_le: string;
    diffusion: "publique" | "interne"; abroge: string | null; abroge_par: string | null; abroge_le: string | null; dossier: string;
  }[]>`
    select t.nature, t.reference, t.titre, t.resume, t.domaine, t.signe_le, t.publie_le, t.diffusion, a.reference as abroge,
           p.reference as abroge_par, t.abroge_le, d.numero as dossier
    from texte_reglementaire t
    join dossier d on d.id = t.dossier_id
    left join texte_reglementaire a on a.id = t.abroge_id
    left join texte_reglementaire p on p.id = t.abroge_par_id
    order by t.publie_le desc, t.signe_le desc, t.reference
    limit 500`;
  return l.map((x) => ({
    nature: x.nature, reference: x.reference, titre: x.titre, resume: x.resume, domaine: x.domaine, signeLe: x.signe_le,
    publieLe: x.publie_le, diffusion: x.diffusion, abroge: x.abroge, abrogePar: x.abroge_par, abrogeLe: x.abroge_le, dossier: x.dossier,
  }));
}

// ── Public : vues publiées seulement ────────────────────────────────────

export type EssaiPublic = {
  numero: string;
  titre: string;
  titreScientifique: string;
  phase: string;
  produit: string;
  pathologie: string | null;
  participants: number;
  sites: string;
  promoteur: string;
  urgence: boolean;
  autoriseLe: string;
  finPrevue: string | null;
  statut: StatutEssai;
  termineLe: string | null;
  resultats: string | null;
  modifications: number;
};

type LigneEssaiPublic = {
  numero: string; titre: string; titre_scientifique: string; phase: string; produit: string; pathologie: string | null; participants: number;
  sites: string; promoteur: string; urgence: boolean; autorise_le: string; fin_prevue: string | null; statut: StatutEssai;
  termine_le: string | null; resultats: string | null; modifications: number;
};

const versEssaiPublic = (x: LigneEssaiPublic): EssaiPublic => ({
  numero: x.numero, titre: x.titre, titreScientifique: x.titre_scientifique, phase: x.phase, produit: x.produit, pathologie: x.pathologie,
  participants: x.participants, sites: x.sites, promoteur: x.promoteur, urgence: x.urgence, autoriseLe: x.autorise_le, finPrevue: x.fin_prevue,
  statut: x.statut, termineLe: x.termine_le, resultats: x.resultats, modifications: x.modifications,
});

const motif = (q: string) => `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

/** Le registre public des essais, filtré par une recherche (titre, produit, pathologie, promoteur, numéro) et un état. */
export async function essaisPublics(sql: Sql, f: { q?: string; statut?: StatutEssai | null }): Promise<EssaiPublic[]> {
  const q = (f.q ?? "").trim().slice(0, 100);
  const l = await sql<LigneEssaiPublic[]>`
    select * from essais_publics
    where (${q} = '' or titre ilike ${motif(q)} or titre_scientifique ilike ${motif(q)} or produit ilike ${motif(q)}
           or coalesce(pathologie, '') ilike ${motif(q)} or promoteur ilike ${motif(q)} or numero ilike ${motif(q)})
      and (${f.statut ?? null}::text is null or statut = ${f.statut ?? null})
    order by autorise_le desc, numero desc
    limit 200`;
  return l.map(versEssaiPublic);
}

/** Un essai du registre public et son histoire publiée (nature et date) ; null s'il n'existe pas. */
export async function essaiPublic(sql: Sql, numero: string): Promise<(EssaiPublic & { evenements: { nature: NatureEvenementEssai; le: string }[] }) | null> {
  const [x] = await sql<LigneEssaiPublic[]>`select * from essais_publics where numero = ${numero}`;
  if (!x) return null;
  const evenements = await sql<{ nature: NatureEvenementEssai; le: string }[]>`
    select nature, le from evenements_essais_publics where numero = ${numero} order by le`;
  return { ...versEssaiPublic(x), evenements };
}

export type TextePublic = {
  id: string;
  nature: NatureTexte;
  reference: string;
  titre: string;
  resume: string | null;
  domaine: string | null;
  signeLe: string;
  publieLe: string;
  abroge: string | null;
  abrogePar: string | null;
  abrogeLe: string | null;
};

/** Les textes à diffusion publique, filtrés par une recherche (référence, intitulé, résumé) et une nature. */
export async function textesPublics(sql: Sql, f: { q?: string; nature?: NatureTexte | null; enVigueur?: boolean }): Promise<TextePublic[]> {
  const q = (f.q ?? "").trim().slice(0, 100);
  const l = await sql<{
    id: string; nature: NatureTexte; reference: string; titre: string; resume: string | null; domaine: string | null; signe_le: string;
    publie_le: string; abroge_reference: string | null; abroge_par_reference: string | null; abroge_le: string | null;
  }[]>`
    select * from textes_publics
    where (${q} = '' or reference ilike ${motif(q)} or titre ilike ${motif(q)} or coalesce(resume, '') ilike ${motif(q)})
      and (${f.nature ?? null}::text is null or nature = ${f.nature ?? null})
      and (${!!f.enVigueur} = false or abroge_le is null)
    order by publie_le desc, signe_le desc, reference
    limit 300`;
  return l.map((x) => ({
    id: x.id, nature: x.nature, reference: x.reference, titre: x.titre, resume: x.resume, domaine: x.domaine, signeLe: x.signe_le,
    publieLe: x.publie_le, abroge: x.abroge_reference, abrogePar: x.abroge_par_reference, abrogeLe: x.abroge_le,
  }));
}
