import "server-only";
import type postgres from "postgres";
import { z } from "zod";
import { peutApprouverRapport, peutRedigerRapport, peutRelireRapport, peutSoumettreRapport, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { aujourdhui } from "@/lib/format";
import { journaliser, type Evenement } from "@/lib/journal";
import { avancerMission } from "@/modules/inspection/avancement";
import { ficheMission, type EtablissementMission, type FicheMission } from "@/modules/inspection/missions";
import {
  bilan,
  blocagesSoumission,
  codesEcarts,
  conclusionRetenue,
  controlerEcart,
  referenceDePoint,
  trierEcarts,
  type StatutRapport,
} from "@/modules/inspection/rapport-regles";
import { DIFFUSIONS, NIVEAUX_RISQUE, type Diffusion, type Gravite, type NiveauRisque } from "@/modules/inspection/regles";

// Rapport d'inspection (migration 0015) : un par établissement d'une mission
// validée. Ouvert par un inspecteur de l'équipe, il reprend les écarts du
// relevé de terrain dont la référence est connue (les autres attendent d'être
// versés, référence choisie) ; la discussion avec l'établissement est reprise
// de la signature de clôture. L'inspecteur principal remet le préliminaire,
// puis soumet ; relecture (si les réglages la demandent) et approbation du
// directeur ; un renvoi le remet en rédaction. Approuvé, il fixe le niveau de
// risque de l'établissement (programmation des années suivantes).
//
// Les droits sont relus ici, à chaque geste (lib/autorisation.ts) : hors de
// ses droits, l'objet n'existe pas (Introuvable → 404).

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export type ContexteRapport = { sql: Sql; compte: Compte; jour: string; fuseau: string; adresseIp?: string | null };

/** Qui agit, pour les étapes que le geste fait franchir au dossier de la mission. */
export const auteur = (ctx: Pick<ContexteRapport, "compte" | "jour" | "adresseIp">) => ({ compteId: ctx.compte.id, jour: ctx.jour, adresseIp: ctx.adresseIp ?? null });

// ─── Lecture ───────────────────────────────────────────────────────────────

export type EcartRapport = {
  id: string;
  numero: number;
  code: string;
  point: string | null;
  constatId: string | null;
  texte: string;
  texteLibelle: string;
  article: string;
  constat: string;
  reponses: string[];
  proposeePar: "arbre" | "releve";
  graviteProposee: Gravite;
  gravite: Gravite;
  motifGravite: string | null;
  discuteLe: string | null;
  discuteAvec: string | null;
  creeLe: Date;
  creePar: string;
  modifieLe: Date | null;
  modifiePar: string | null;
  photos: { id: string; prisLe: Date }[];
};

export type Geste = { le: Date; par: string };

export type FicheRapport = {
  id: string;
  statut: StatutRapport;
  observations: string;
  niveauRisque: NiveauRisque | null;
  diffusion: Diffusion;
  conclusionCalculee: string | null;
  conclusion: string | null;
  motivation: string;
  motifRenvoi: string | null;
  cree: Geste;
  preliminaire: Geste | null;
  soumis: Geste | null;
  relu: Geste | null;
  approuve: Geste | null;
  ecarts: EcartRapport[];
  historique: { geste: string; le: Date; par: string; motif: string | null }[];
};

const NOM = (alias: string) => `nullif(concat_ws(' ', ${alias}.prenom, ${alias}.nom), '')`;

type LigneRapport = {
  id: string;
  statut: StatutRapport;
  observations: string;
  niveau_risque: NiveauRisque | null;
  diffusion: Diffusion;
  conclusion_calculee: string | null;
  conclusion: string | null;
  motivation: string;
  motif_renvoi: string | null;
  cree_le: Date;
  cree_nom: string | null;
  preliminaire_le: Date | null;
  preliminaire_nom: string | null;
  soumis_le: Date | null;
  soumis_nom: string | null;
  relu_le: Date | null;
  relu_nom: string | null;
  approuve_le: Date | null;
  approuve_nom: string | null;
};

const geste = (le: Date | null, par: string | null): Geste | null => (le ? { le, par: par ?? "—" } : null);

/** Le rapport d'un établissement d'une mission, avec ses écarts et son historique (droits vérifiés par l'appelant). */
export async function ficheRapport(sql: Executeur, missionId: string, etablissementId: string): Promise<FicheRapport | null> {
  const [r] = await sql.unsafe<LigneRapport[]>(
    `select r.id, r.statut, r.observations, r.niveau_risque, r.diffusion, r.conclusion_calculee, r.conclusion, r.motivation, r.motif_renvoi,
            r.cree_le, ${NOM("a")} as cree_nom, r.preliminaire_le, ${NOM("b")} as preliminaire_nom, r.soumis_le, ${NOM("s")} as soumis_nom,
            r.relu_le, ${NOM("l")} as relu_nom, r.approuve_le, ${NOM("v")} as approuve_nom
     from rapport_inspection r
     left join compte a on a.id = r.cree_par left join compte b on b.id = r.preliminaire_par left join compte s on s.id = r.soumis_par
     left join compte l on l.id = r.relu_par left join compte v on v.id = r.approuve_par
     where r.mission_id = $1 and r.etablissement_id = $2`,
    [missionId, etablissementId],
  );
  if (!r) return null;
  const ecarts = await sql<
    {
      id: string;
      numero: number;
      point: string | null;
      constat_id: string | null;
      texte: string;
      texte_libelle: string | null;
      article: string;
      constat: string;
      reponses: string[];
      proposee_par: "arbre" | "releve";
      gravite_proposee: Gravite;
      gravite: Gravite;
      motif_gravite: string | null;
      discute_le: string | null;
      discute_avec: string | null;
      cree_le: Date;
      cree_par: string;
      modifie_le: Date | null;
      modifie_par: string | null;
    }[]
  >`
    select e.id, e.numero, e.point, e.constat_id, e.texte, t.libelle as texte_libelle, e.article, e.constat, e.reponses, e.proposee_par,
           e.gravite_proposee, e.gravite, e.motif_gravite, e.discute_le::text as discute_le, e.discute_avec,
           e.cree_le, concat_ws(' ', c.prenom, c.nom) as cree_par, e.modifie_le, nullif(concat_ws(' ', m.prenom, m.nom), '') as modifie_par
    from ecart_inspection e
    join compte c on c.id = e.cree_par left join compte m on m.id = e.modifie_par
    left join nomenclature t on t.liste = 'texte_reference' and t.code = e.texte
    where e.rapport_id = ${r.id}`;
  const photos = await sql<{ id: string; point: string; pris_le: Date }[]>`
    select id, point, pris_le from releve_fichier
    where mission_id = ${missionId} and etablissement_id = ${etablissementId} and nature = 'photo' and etat_analyse in ('saine', 'non_analysee')
    order by pris_le`;
  const historique = await sql<{ geste: string; le: Date; par: string; motif: string | null }[]>`
    select g.geste, g.fait_le as le, concat_ws(' ', c.prenom, c.nom) as par, g.motif
    from rapport_inspection_etape g join compte c on c.id = g.fait_par where g.rapport_id = ${r.id} order by g.fait_le`;
  const codes = codesEcarts(ecarts);
  return {
    id: r.id,
    statut: r.statut,
    observations: r.observations,
    niveauRisque: r.niveau_risque,
    diffusion: r.diffusion,
    conclusionCalculee: r.conclusion_calculee,
    conclusion: r.conclusion,
    motivation: r.motivation,
    motifRenvoi: r.motif_renvoi,
    cree: geste(r.cree_le, r.cree_nom)!,
    preliminaire: geste(r.preliminaire_le, r.preliminaire_nom),
    soumis: geste(r.soumis_le, r.soumis_nom),
    relu: geste(r.relu_le, r.relu_nom),
    approuve: geste(r.approuve_le, r.approuve_nom),
    ecarts: trierEcarts(ecarts).map((e) => ({
      id: e.id,
      numero: e.numero,
      code: codes.get(e.id)!,
      point: e.point,
      constatId: e.constat_id,
      texte: e.texte,
      texteLibelle: e.texte_libelle ?? e.texte,
      article: e.article,
      constat: e.constat,
      reponses: e.reponses,
      proposeePar: e.proposee_par,
      graviteProposee: e.gravite_proposee,
      gravite: e.gravite,
      motifGravite: e.motif_gravite,
      discuteLe: e.discute_le,
      discuteAvec: e.discute_avec,
      creeLe: e.cree_le,
      creePar: e.cree_par,
      modifieLe: e.modifie_le,
      modifiePar: e.modifie_par,
      photos: e.point ? photos.filter((x) => x.point === e.point).map((x) => ({ id: x.id, prisLe: x.pris_le })) : [],
    })),
    historique,
  };
}

export type ResumeRapport = { statut: StatutRapport; conclusion: string | null; ecarts: number; critiques: number };

/** État des rapports d'une mission, par établissement (fiche de la mission). */
export async function resumeRapports(sql: Executeur, missionId: string): Promise<Map<string, ResumeRapport>> {
  const l = await sql<(ResumeRapport & { etablissement_id: string })[]>`
    select r.etablissement_id, r.statut, r.conclusion,
           (select count(*)::int from ecart_inspection e where e.rapport_id = r.id) as ecarts,
           (select count(*)::int from ecart_inspection e where e.rapport_id = r.id and e.gravite = 'critique') as critiques
    from rapport_inspection r where r.mission_id = ${missionId}`;
  return new Map(l.map(({ etablissement_id, ...x }) => [etablissement_id, x]));
}

export type AVerser = {
  constatId: string;
  point: string;
  libelle: string;
  reference: string;
  suggestion: { texte: string; article: string } | null;
  constat: string;
  gravite: Gravite;
  saisiLe: Date;
  discussion: { le: string; avec: string } | null;
};

/**
 * Écarts du relevé pas encore au rapport (dernière révision de chaque point
 * relevé en écart). La référence est proposée d'après la grille, la
 * discussion d'après la signature de clôture recueillie après le constat.
 */
export async function constatsAVerser(sql: Executeur, f: FicheMission, etablissementId: string, fuseau: string): Promise<AVerser[]> {
  const e = f.etablissements.find((x) => x.id === etablissementId);
  if (!e) return [];
  const grille = f.parametre.parametre.grilles[e.categorie]?.points ?? [];
  const l = await sql<{ id: string; point: string; statut: string; gravite: Gravite | null; commentaire: string | null; saisi_le: Date }[]>`
    select distinct on (k.point) k.id, k.point, k.statut, k.gravite, k.commentaire, k.saisi_le
    from constat k
    where k.mission_id = ${f.id} and k.etablissement_id = ${etablissementId} and k.revision is not null
      and not exists (select 1 from ecart_inspection x join rapport_inspection r on r.id = x.rapport_id
                      where r.mission_id = k.mission_id and r.etablissement_id = k.etablissement_id and x.point = k.point)
    order by k.point, k.revision desc`;
  const signatures = await sql<{ nom: string; qualite: string; refus: boolean; signee_le: Date }[]>`
    select nom, qualite, refus, signee_le from visite_signature
    where mission_id = ${f.id} and etablissement_id = ${etablissementId} and objet = 'cloture' order by signee_le desc`;
  const textes = await textesActifs(sql);
  return l
    .filter((k) => k.statut === "ecart" && k.gravite)
    .map((k) => {
      const p = grille.find((x) => x.code === k.point);
      const s = signatures.find((x) => x.signee_le >= k.saisi_le);
      const libelle = p?.libelle ?? k.point;
      return {
        constatId: k.id,
        point: k.point,
        libelle,
        reference: p?.reference ?? "",
        suggestion: p ? referenceDePoint(p.reference, textes) : null,
        constat: k.commentaire?.trim() ? `${libelle} : ${k.commentaire.trim()}` : libelle,
        gravite: k.gravite!,
        saisiLe: k.saisi_le,
        discussion: s
          ? { le: aujourdhui(s.signee_le, fuseau), avec: `${s.nom}, ${s.qualite}${s.refus ? " (a refusé de signer la clôture)" : ""}`.slice(0, 200) }
          : null,
      };
    })
    .sort((a, b) => a.saisiLe.getTime() - b.saisiLe.getTime());
}

/** Textes de référence actifs (nomenclature texte_reference). */
export async function textesActifs(sql: Executeur): Promise<Set<string>> {
  return new Set((await sql<{ code: string }[]>`select code from nomenclature where liste = 'texte_reference' and actif`).map((x) => x.code));
}

// ─── Gestes ────────────────────────────────────────────────────────────────

const ids = (f: FicheMission) => f.equipe.map((x) => x.id);

async function charger(ctx: ContexteRapport, reference: string, etablissementId: string, permis: (f: FicheMission) => boolean) {
  const f = await ficheMission(ctx.sql, reference);
  if (!f || !permis(f)) throw new Introuvable();
  const e = f.etablissements.find((x) => x.id === etablissementId);
  if (!e) throw new Introuvable();
  if (f.statut !== "validee") throw new ErreurMetier("Cette mission n'est pas validée : elle n'a pas de rapport.");
  return { f, p: f.parametre.parametre, e };
}

async function verrouiller(tx: Tx, f: FicheMission, e: EtablissementMission, attendus: readonly StatutRapport[]): Promise<{ id: string; statut: StatutRapport; preliminaire_le: Date | null; niveau_risque: NiveauRisque | null; conclusion: string | null; motivation: string }> {
  const [r] = await tx<{ id: string; statut: StatutRapport; preliminaire_le: Date | null; niveau_risque: NiveauRisque | null; conclusion: string | null; motivation: string }[]>`
    select id, statut, preliminaire_le, niveau_risque, conclusion, motivation from rapport_inspection
    where mission_id = ${f.id} and etablissement_id = ${e.id} for update`;
  if (!r) throw new ErreurMetier("Le rapport n'est pas encore ouvert : rechargez la page.");
  if (!attendus.includes(r.statut)) throw new ErreurMetier("Le rapport a changé entre-temps : rechargez la page avant d'agir.");
  return r;
}

const trace = (ctx: ContexteRapport, rapportId: string, f: FicheMission, e: EtablissementMission, details: Record<string, unknown>): Evenement => ({
  action: "inspection",
  compteId: ctx.compte.id,
  adresseIp: ctx.adresseIp ?? null,
  entite: "rapport_inspection",
  entiteId: rapportId,
  details: { reference: f.reference, etablissement: e.nom, ...details },
});

/** Une étape de l'historique, avec la copie du rapport et de ses écarts à cet instant. */
export async function inscrireEtapeRapport(tx: Tx, rapportId: string, g: string, compteId: string, motif: string | null = null) {
  await tx`
    insert into rapport_inspection_etape (rapport_id, geste, fait_par, motif, copie)
    select ${rapportId}, ${g}, ${compteId}, ${motif},
           jsonb_build_object('rapport', to_jsonb(r) - 'id',
                              'ecarts', coalesce((select jsonb_agg(to_jsonb(e) - 'rapport_id' order by e.numero) from ecart_inspection e where e.rapport_id = r.id), '[]'::jsonb))
    from rapport_inspection r where r.id = ${rapportId}`;
}

async function prochainNumero(tx: Tx, rapportId: string): Promise<number> {
  const [x] = await tx<{ n: number }[]>`select coalesce(max(numero), 0)::int + 1 as n from ecart_inspection where rapport_id = ${rapportId}`;
  return x!.n;
}

/** Ouvre le rapport, prérempli des écarts du relevé dont la référence est connue. */
export async function ouvrirRapport(ctx: ContexteRapport, reference: string, etablissementId: string): Promise<{ verses: number; restants: number }> {
  const { f, p, e } = await charger(ctx, reference, etablissementId, (x) => peutRedigerRapport(ctx.compte, ids(x)));
  return ctx.sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`rapport:${f.id}:${e.id}`}))`;
    const [deja] = await tx`select 1 from rapport_inspection where mission_id = ${f.id} and etablissement_id = ${e.id}`;
    if (deja) throw new ErreurMetier("Le rapport est déjà ouvert : rechargez la page.");
    const [r] = await tx<{ id: string }[]>`
      insert into rapport_inspection (mission_id, etablissement_id, diffusion, cree_par)
      values (${f.id}, ${e.id}, ${p.rapport.diffusion}, ${ctx.compte.id}) returning id`;
    const l = await constatsAVerser(tx, f, e.id, ctx.fuseau);
    let n = 0;
    for (const x of l) {
      if (!x.suggestion || (!x.discussion && p.non_discute === "inscription")) continue;
      n++;
      await tx`
        insert into ecart_inspection (rapport_id, numero, point, constat_id, texte, article, constat, proposee_par, gravite_proposee, gravite, discute_le, discute_avec, cree_par)
        values (${r!.id}, ${n}, ${x.point}, ${x.constatId}, ${x.suggestion.texte}, ${x.suggestion.article}, ${x.constat.slice(0, 4000)}, 'releve',
                ${x.gravite}, ${x.gravite}, ${x.discussion?.le ?? null}, ${x.discussion?.avec ?? null}, ${ctx.compte.id})`;
    }
    await inscrireEtapeRapport(tx, r!.id, "ouverture", ctx.compte.id);
    await journaliser(tx, [trace(ctx, r!.id, f, e, { operation: "rapport_ouvert", ecarts_verses: n, ecarts_a_verser: l.length - n }), ...(await avancerMission(tx, f.id, auteur(ctx)))]);
    return { verses: n, restants: l.length - n };
  });
}

/** Un écart du relevé versé au rapport, avec sa référence (et le reste de la saisie). */
export async function verserConstat(ctx: ContexteRapport, reference: string, etablissementId: string, constatId: string, saisie: unknown): Promise<string> {
  const { f, p, e } = await charger(ctx, reference, etablissementId, (x) => peutRedigerRapport(ctx.compte, ids(x)));
  return ctx.sql.begin(async (tx) => {
    const r = await verrouiller(tx, f, e, ["redaction"]);
    const x = (await constatsAVerser(tx, f, e.id, ctx.fuseau)).find((k) => k.constatId === constatId);
    if (!x) throw new ErreurMetier("Ce constat est déjà au rapport, ou le relevé a changé : rechargez la page.");
    const c = controlerEcart(p, saisie, { textes: await textesActifs(tx), jour: ctx.jour, graviteTerrain: x.gravite });
    if (!c.ok) throw new ErreurMetier(c.erreur);
    const numero = await prochainNumero(tx, r.id);
    const [k] = await tx<{ id: string }[]>`
      insert into ecart_inspection (rapport_id, numero, point, constat_id, texte, article, constat, reponses, proposee_par, gravite_proposee, gravite, motif_gravite, discute_le, discute_avec, cree_par)
      values (${r.id}, ${numero}, ${x.point}, ${x.constatId}, ${valeurs(tx, c.ecart)}, ${ctx.compte.id}) returning id`;
    await journaliser(tx, trace(ctx, r.id, f, e, { operation: "ecart_verse", ecart: k!.id, point: x.point, gravite: c.ecart.gravite, texte: c.ecart.texte }));
    return k!.id;
  });
}

// Valeurs dans l'ordre des colonnes texte … discute_avec des insertions ci-dessus
// (une liste de colonnes passée au pilote après « insert into » serait prise pour un insert complet).
const valeurs = (tx: Tx, c: NonNullable<Extract<ReturnType<typeof controlerEcart>, { ok: true }>["ecart"]>) =>
  tx`${c.texte}, ${c.article}, ${c.constat}, ${tx.array(c.reponses)}::text[], ${c.proposee_par}, ${c.gravite_proposee}, ${c.gravite}, ${c.motif_gravite}, ${c.discute_le}, ${c.discute_avec}`;

/** Un écart relevé hors de la grille (ou après coup) : gravité proposée par l'arbre. */
export async function ajouterEcart(ctx: ContexteRapport, reference: string, etablissementId: string, saisie: unknown): Promise<string> {
  const { f, p, e } = await charger(ctx, reference, etablissementId, (x) => peutRedigerRapport(ctx.compte, ids(x)));
  const c = controlerEcart(p, saisie, { textes: await textesActifs(ctx.sql), jour: ctx.jour, graviteTerrain: null });
  if (!c.ok) throw new ErreurMetier(c.erreur);
  return ctx.sql.begin(async (tx) => {
    const r = await verrouiller(tx, f, e, ["redaction"]);
    const numero = await prochainNumero(tx, r.id);
    const [k] = await tx<{ id: string }[]>`
      insert into ecart_inspection (rapport_id, numero, texte, article, constat, reponses, proposee_par, gravite_proposee, gravite, motif_gravite, discute_le, discute_avec, cree_par)
      values (${r.id}, ${numero}, ${valeurs(tx, c.ecart)}, ${ctx.compte.id}) returning id`;
    await journaliser(tx, trace(ctx, r.id, f, e, { operation: "ecart_ajoute", ecart: k!.id, gravite: c.ecart.gravite, texte: c.ecart.texte }));
    return k!.id;
  });
}

type LigneEcart = { id: string; numero: number; gravite: Gravite; constat: string; constat_id: string | null; texte: string };

async function ecartDuRapport(tx: Tx, rapportId: string, ecartId: string): Promise<LigneEcart & { terrain: Gravite | null }> {
  if (!z.uuid().safeParse(ecartId).success) throw new Introuvable();
  const [x] = await tx<(LigneEcart & { terrain: Gravite | null })[]>`
    select e.id, e.numero, e.gravite, e.constat, e.constat_id, e.texte, k.gravite as terrain
    from ecart_inspection e left join constat k on k.id = e.constat_id
    where e.id = ${ecartId} and e.rapport_id = ${rapportId} for update of e`;
  if (!x) throw new ErreurMetier("Cet écart n'est plus au rapport : rechargez la page.");
  return x;
}

export async function modifierEcart(ctx: ContexteRapport, reference: string, etablissementId: string, ecartId: string, saisie: unknown): Promise<void> {
  const { f, p, e } = await charger(ctx, reference, etablissementId, (x) => peutRedigerRapport(ctx.compte, ids(x)));
  const textes = await textesActifs(ctx.sql);
  await ctx.sql.begin(async (tx) => {
    const r = await verrouiller(tx, f, e, ["redaction"]);
    const avant = await ecartDuRapport(tx, r.id, ecartId);
    const c = controlerEcart(p, saisie, { textes, jour: ctx.jour, graviteTerrain: avant.terrain });
    if (!c.ok) throw new ErreurMetier(c.erreur);
    const x = c.ecart;
    await tx`
      update ecart_inspection set texte = ${x.texte}, article = ${x.article}, constat = ${x.constat}, reponses = ${tx.array(x.reponses)}::text[],
        proposee_par = ${x.proposee_par}, gravite_proposee = ${x.gravite_proposee}, gravite = ${x.gravite}, motif_gravite = ${x.motif_gravite},
        discute_le = ${x.discute_le}, discute_avec = ${x.discute_avec}, modifie_le = now(), modifie_par = ${ctx.compte.id}
      where id = ${avant.id}`;
    await journaliser(tx, trace(ctx, r.id, f, e, { operation: "ecart_modifie", ecart: avant.id, gravite: { avant: avant.gravite, apres: x.gravite }, texte: { avant: avant.texte, apres: x.texte } }));
  });
}

/** Retirer un écart du brouillon (son contenu reste au journal). */
export async function retirerEcart(ctx: ContexteRapport, reference: string, etablissementId: string, ecartId: string): Promise<void> {
  const { f, e } = await charger(ctx, reference, etablissementId, (x) => peutRedigerRapport(ctx.compte, ids(x)));
  await ctx.sql.begin(async (tx) => {
    const r = await verrouiller(tx, f, e, ["redaction"]);
    const x = await ecartDuRapport(tx, r.id, ecartId);
    await tx`delete from ecart_inspection where id = ${x.id}`;
    await journaliser(tx, trace(ctx, r.id, f, e, { operation: "ecart_retire", ecart: x.id, gravite: x.gravite, texte: x.texte, constat: x.constat }));
  });
}

const schemaDiscussion = z.object({
  le: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Indiquez la date de la discussion."),
  avec: z.string().trim().min(2, "Indiquez avec qui (nom et qualité).").max(200, "Interlocuteur : 200 caractères au plus."),
});

/** « Discuté au retour du jour » : les écarts pas encore discutés le sont, avec qui et quand. */
export async function marquerDiscutes(ctx: ContexteRapport, reference: string, etablissementId: string, brut: unknown): Promise<number> {
  const { f, e } = await charger(ctx, reference, etablissementId, (x) => peutRedigerRapport(ctx.compte, ids(x)));
  const s = schemaDiscussion.safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]?.message ?? "Saisie incomplète.");
  if (s.data.le > ctx.jour) throw new ErreurMetier("La date de la discussion ne peut pas être dans le futur.");
  return ctx.sql.begin(async (tx) => {
    const r = await verrouiller(tx, f, e, ["redaction"]);
    const l = await tx<{ id: string }[]>`
      update ecart_inspection set discute_le = ${s.data.le}, discute_avec = ${s.data.avec}, modifie_le = now(), modifie_par = ${ctx.compte.id}
      where rapport_id = ${r.id} and discute_le is null returning id`;
    if (!l.length) throw new ErreurMetier("Tous les écarts sont déjà discutés.");
    await journaliser(tx, trace(ctx, r.id, f, e, { operation: "ecarts_discutes", ecarts: l.map((x) => x.id), le: s.data.le, avec: s.data.avec }));
    return l.length;
  });
}

const schemaRapport = z.object({
  observations: z.string().trim().max(8000, "Observations : 8 000 caractères au plus.").default(""),
  niveau_risque: z.enum(NIVEAUX_RISQUE).nullable().default(null),
  diffusion: z.enum(DIFFUSIONS, { error: "Choisissez la diffusion du rapport." }),
  conclusion: z.string().regex(/^[a-z0-9][a-z0-9_]{0,40}$/).nullable().default(null),
  motivation: z.string().trim().max(4000, "Motivation : 4 000 caractères au plus.").default(""),
});
export type SaisieRapport = z.input<typeof schemaRapport>;

/** Observations, risque, diffusion, conclusion choisie (mode « motivée ») et motivation, enregistrés tant que le rapport est en rédaction. */
export async function enregistrerRapport(ctx: ContexteRapport, reference: string, etablissementId: string, brut: unknown): Promise<void> {
  const { f, p, e } = await charger(ctx, reference, etablissementId, (x) => peutRedigerRapport(ctx.compte, ids(x)));
  const s = schemaRapport.safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]?.message ?? "Saisie incomplète.");
  const x = s.data;
  const conclusion = p.mode === "motivee" && x.conclusion && p.conclusions.some((c) => c.code === x.conclusion) ? x.conclusion : null;
  if (p.mode === "motivee" && x.conclusion && !conclusion) throw new ErreurMetier("Cette conclusion n'est pas dans les réglages de la mission.");
  await ctx.sql.begin(async (tx) => {
    const r = await verrouiller(tx, f, e, ["redaction"]);
    await tx`
      update rapport_inspection set observations = ${x.observations}, niveau_risque = ${x.niveau_risque}, diffusion = ${x.diffusion},
        conclusion = ${conclusion}, motivation = ${x.motivation}
      where id = ${r.id}`;
    await journaliser(tx, trace(ctx, r.id, f, e, { operation: "rapport_enregistre", niveau_risque: x.niveau_risque, diffusion: x.diffusion, conclusion }));
  });
}

/** Le rapport préliminaire remis à l'établissement (une fois), par l'inspecteur principal. */
export async function remettrePreliminaire(ctx: ContexteRapport, reference: string, etablissementId: string): Promise<void> {
  const { f, e } = await charger(ctx, reference, etablissementId, (x) => peutSoumettreRapport(ctx.compte, ids(x)));
  await ctx.sql.begin(async (tx) => {
    const r = await verrouiller(tx, f, e, ["redaction", "soumis", "relu"]);
    if (r.preliminaire_le) throw new ErreurMetier("Le rapport préliminaire est déjà remis.");
    await tx`update rapport_inspection set preliminaire_le = now(), preliminaire_par = ${ctx.compte.id} where id = ${r.id}`;
    await inscrireEtapeRapport(tx, r.id, "preliminaire", ctx.compte.id);
    await journaliser(tx, [trace(ctx, r.id, f, e, { operation: "preliminaire_remis" }), ...(await avancerMission(tx, f.id, auteur(ctx)))]);
  });
}

/** Soumission par l'inspecteur principal : la conclusion est figée, le circuit commence. */
export async function soumettreRapport(ctx: ContexteRapport, reference: string, etablissementId: string): Promise<{ conclusion: string }> {
  const { f, p, e } = await charger(ctx, reference, etablissementId, (x) => peutSoumettreRapport(ctx.compte, ids(x)));
  return ctx.sql.begin(async (tx) => {
    const r = await verrouiller(tx, f, e, ["redaction"]);
    const ecarts = await tx<{ id: string; numero: number; gravite: Gravite; discute_le: string | null }[]>`
      select id, numero, gravite, discute_le::text as discute_le from ecart_inspection where rapport_id = ${r.id}`;
    const blocages = blocagesSoumission(p, r, ecarts);
    if (blocages.length) throw new ErreurMetier(blocages.join(" "));
    const { comptes, calculee } = bilan(p, ecarts.map((x) => x.gravite));
    const retenue = conclusionRetenue(p, r.conclusion, calculee);
    await tx`
      update rapport_inspection set statut = 'soumis', conclusion_calculee = ${calculee}, conclusion = ${retenue},
        soumis_le = now(), soumis_par = ${ctx.compte.id}, relu_le = null, relu_par = null, motif_renvoi = null
      where id = ${r.id}`;
    await inscrireEtapeRapport(tx, r.id, "soumission", ctx.compte.id);
    await journaliser(tx, [trace(ctx, r.id, f, e, { operation: "rapport_soumis", conclusion: retenue, conclusion_calculee: calculee, ...comptes }), ...(await avancerMission(tx, f.id, auteur(ctx)))]);
    return { conclusion: retenue };
  });
}

export async function relireRapport(ctx: ContexteRapport, reference: string, etablissementId: string): Promise<void> {
  const { f, p, e } = await charger(ctx, reference, etablissementId, () => peutRelireRapport(ctx.compte));
  if (!p.rapport.relecture) throw new ErreurMetier("Les réglages de cette mission ne prévoient pas de relecture : le directeur de l'inspection approuve directement.");
  await ctx.sql.begin(async (tx) => {
    const r = await verrouiller(tx, f, e, ["soumis"]);
    await tx`update rapport_inspection set statut = 'relu', relu_le = now(), relu_par = ${ctx.compte.id} where id = ${r.id}`;
    await inscrireEtapeRapport(tx, r.id, "relecture", ctx.compte.id);
    await journaliser(tx, trace(ctx, r.id, f, e, { operation: "rapport_relu" }));
  });
}

/** Approbation du directeur de l'inspection : le rapport ne change plus ; son niveau de risque devient celui de l'établissement. */
export async function approuverRapport(ctx: ContexteRapport, reference: string, etablissementId: string): Promise<void> {
  const { f, p, e } = await charger(ctx, reference, etablissementId, () => peutApprouverRapport(ctx.compte));
  await ctx.sql.begin(async (tx) => {
    const [x] = await tx<{ statut: StatutRapport }[]>`select statut from rapport_inspection where mission_id = ${f.id} and etablissement_id = ${e.id}`;
    if (x?.statut === "soumis" && p.rapport.relecture) throw new ErreurMetier("Le rapport attend la relecture du chef de service.");
    const r = await verrouiller(tx, f, e, p.rapport.relecture ? ["relu"] : ["soumis", "relu"]);
    const [avant] = await tx<{ niveau_risque: NiveauRisque | null }[]>`select niveau_risque from etablissement where id = ${e.id} for update`;
    await tx`update rapport_inspection set statut = 'approuve', approuve_le = now(), approuve_par = ${ctx.compte.id} where id = ${r.id}`;
    await tx`update etablissement set niveau_risque = ${r.niveau_risque} where id = ${e.id}`;
    await inscrireEtapeRapport(tx, r.id, "approbation", ctx.compte.id);
    await journaliser(tx, [
      trace(ctx, r.id, f, e, { operation: "rapport_approuve", conclusion: r.conclusion, niveau_risque: r.niveau_risque }),
      {
        action: "maj",
        compteId: ctx.compte.id,
        adresseIp: ctx.adresseIp ?? null,
        entite: "etablissement",
        entiteId: e.id,
        details: { origine: "rapport d'inspection", reference: f.reference, changements: { niveau_risque: { avant: avant?.niveau_risque ?? null, apres: r.niveau_risque } } },
      },
    ]);
  });
}

/**
 * Renvoi en rédaction, motif obligatoire : par le chef de service à la
 * relecture, ou par le directeur. La conclusion se recalcule à la prochaine
 * soumission (seul un choix motivé qui s'en écartait est gardé).
 */
export async function renvoyerRapport(ctx: ContexteRapport, reference: string, etablissementId: string, motif: string): Promise<void> {
  const { f, e } = await charger(ctx, reference, etablissementId, () => peutRelireRapport(ctx.compte) || peutApprouverRapport(ctx.compte));
  const m = motif.trim();
  if (m.length < 3) throw new ErreurMetier("Indiquez ce qui est à reprendre.");
  if (m.length > 2000) throw new ErreurMetier("Motif : 2 000 caractères au plus.");
  await ctx.sql.begin(async (tx) => {
    const r = await verrouiller(tx, f, e, peutApprouverRapport(ctx.compte) ? ["soumis", "relu"] : ["soumis"]);
    await tx`
      update rapport_inspection set statut = 'redaction', motif_renvoi = ${m}, soumis_le = null, soumis_par = null, relu_le = null, relu_par = null,
        conclusion = nullif(conclusion, conclusion_calculee), conclusion_calculee = null
      where id = ${r.id}`;
    await inscrireEtapeRapport(tx, r.id, "renvoi", ctx.compte.id, m);
    await journaliser(tx, trace(ctx, r.id, f, e, { operation: "rapport_renvoye", motif: m }));
  });
}

/** Fin de l'inspection d'un établissement (AAAA-MM-JJ) : la clôture relevée sur la tablette, sinon le dernier jour de la mission. */
export async function finInspection(sql: Executeur, f: Pick<FicheMission, "id" | "fin">, etablissementId: string, fuseau: string): Promise<string> {
  const [j] = await sql<{ fait_le: Date }[]>`
    select fait_le from visite_jalon where mission_id = ${f.id} and etablissement_id = ${etablissementId} and jalon = 'cloture'`;
  return j ? aujourdhui(j.fait_le, fuseau) : f.fin;
}
