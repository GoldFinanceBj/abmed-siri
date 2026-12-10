import "server-only";
import type postgres from "postgres";
import { peutTenirRegistreEssais, peutVoirFonction, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser, type Evenement } from "@/lib/journal";
import type { Contexte, EtatDemarche } from "@/modules/demarches/demarches";
import {
  controlerGesteEssai,
  GESTES_ESSAI,
  gestesPossibles,
  LIBELLES_STATUT_ESSAI,
  numeroCas,
  numeroEssai,
  type GesteEssai,
  type NatureEvenementEssai,
  type StatutEssai,
} from "@/modules/demarches/essais-regles";

// Registre des essais cliniques (lot 6, #6d ; CT). L'essai s'inscrit par la
// décision d'autorisation (decisions.ts) ; ici : la lecture du registre et
// de la fiche d'un essai (depuis le dossier de l'autorisation, d'une
// modification ou du rapport final), les gestes du registre (suspendre,
// lever la suspension, retirer l'autorisation : motivés, datés, le
// promoteur prévenu) et le rattachement des événements indésirables graves
// (cas de vigilance) à l'essai. Chaque geste écrit le journal en dernier,
// sur le dossier de l'autorisation.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export type EssaiRegistre = {
  id: string;
  numero: string;
  titre: string;
  promoteur: string;
  phase: string;
  statut: StatutEssai;
  urgence: boolean;
  autoriseLe: string;
  finPrevue: string | null;
  eig: number;
  /** Dossier de l'autorisation. */
  dossier: string;
};

/** Le registre, pour qui voit la fonction CT ; null sinon. */
export async function registreEssais(sql: Sql, c: Compte): Promise<EssaiRegistre[] | null> {
  if (!peutVoirFonction(c, "ct")) return null;
  const l = await sql<{
    id: string; numero: string; titre: string; promoteur: string; phase: string; statut: StatutEssai; urgence: boolean;
    autorise_le: string; fin_prevue: string | null; eig: number; dossier: string;
  }[]>`
    select e.id, e.numero, coalesce(e.titre_public, e.titre) as titre, coalesce(o.sigle, o.raison_sociale) as promoteur, e.phase,
           e.statut, e.urgence, e.autorise_le, e.fin_prevue, d.numero as dossier,
           (select count(*)::int from eig_essai g where g.essai_id = e.id and g.detache_le is null) as eig
    from essai_clinique e
    join organisation o on o.id = e.promoteur_id
    join dossier d on d.id = e.dossier_id
    order by e.autorise_le desc, e.numero desc
    limit 500`;
  return l.map((x) => ({
    id: x.id, numero: x.numero, titre: x.titre, promoteur: x.promoteur, phase: x.phase, statut: x.statut, urgence: x.urgence,
    autoriseLe: x.autorise_le, finPrevue: x.fin_prevue, eig: x.eig, dossier: x.dossier,
  }));
}

export type FicheEssai = {
  id: string;
  numero: string;
  titre: string;
  titrePublic: string | null;
  phase: string;
  produit: string;
  pathologie: string | null;
  participants: number;
  sites: string;
  investigateur: string | null;
  urgence: boolean;
  autoriseLe: string;
  finPrevue: string | null;
  conditions: string | null;
  statut: StatutEssai;
  termineLe: string | null;
  resultats: string | null;
  archiveLe: string | null;
  promoteurId: string;
  promoteur: string;
  /** Dossier de l'autorisation. */
  dossier: string;
  evenements: { nature: NatureEvenementEssai; le: string; dossier: string | null; motif: string | null; details: Record<string, unknown>; par: string }[];
  /** Événements indésirables graves rattachés (agents seulement). */
  eig: { id: string; cas: string; grave: boolean | null; etat: string; rattacheLe: Date; par: string; detache: { le: Date; par: string; motif: string } | null }[];
};

const nom = (prenom: string | null, n: string | null) => [prenom, n].filter(Boolean).join(" ");

async function lireFiche(sql: Executeur, id: string, agent: boolean): Promise<FicheEssai | null> {
  const [e] = await sql<{
    id: string; numero: string; titre: string; titre_public: string | null; phase: string; produit: string; pathologie: string | null;
    participants: number; sites: string; investigateur: string | null; urgence: boolean; autorise_le: string; fin_prevue: string | null;
    conditions: string | null; statut: StatutEssai; termine_le: string | null; resultats: string | null; archive_le: string | null;
    promoteur_id: string; promoteur: string; dossier: string;
  }[]>`
    select e.id, e.numero, e.titre, e.titre_public, e.phase, e.produit, e.pathologie, e.participants, e.sites, e.investigateur, e.urgence,
           e.autorise_le, e.fin_prevue, e.conditions, e.statut, e.termine_le, e.resultats, e.archive_le, e.promoteur_id,
           coalesce(o.sigle, o.raison_sociale) as promoteur, d.numero as dossier
    from essai_clinique e join organisation o on o.id = e.promoteur_id join dossier d on d.id = e.dossier_id
    where e.id = ${id}`;
  if (!e) return null;
  const [evenements, eig] = await Promise.all([
    sql<{ nature: NatureEvenementEssai; le: string; dossier: string | null; motif: string | null; details: Record<string, unknown>; prenom: string | null; nom: string }[]>`
      select v.nature, v.le, d.numero as dossier, v.motif, v.details, c.prenom, c.nom
      from evenement_essai v join compte c on c.id = v.cree_par left join dossier d on d.id = v.dossier_id
      where v.essai_id = ${id}
      order by v.le, v.cree_le`,
    agent
      ? sql<{ id: string; cas: string; grave: boolean | null; etat: string; rattache_le: Date; rp: string | null; rn: string; detache_le: Date | null; dp: string | null; dn: string | null; motif: string | null }[]>`
          select g.id, k.numero as cas, k.grave, k.etat, g.rattache_le, r.prenom as rp, r.nom as rn, g.detache_le, x.prenom as dp, x.nom as dn,
                 g.motif_detachement as motif
          from eig_essai g join cas_vigilance k on k.id = g.cas_id join compte r on r.id = g.rattache_par left join compte x on x.id = g.detache_par
          where g.essai_id = ${id}
          order by g.detache_le nulls first, g.rattache_le`
      : Promise.resolve([]),
  ]);
  return {
    id: e.id,
    numero: e.numero,
    titre: e.titre,
    titrePublic: e.titre_public,
    phase: e.phase,
    produit: e.produit,
    pathologie: e.pathologie,
    participants: e.participants,
    sites: e.sites,
    investigateur: agent ? e.investigateur : null,
    urgence: e.urgence,
    autoriseLe: e.autorise_le,
    finPrevue: e.fin_prevue,
    conditions: e.conditions,
    statut: e.statut,
    termineLe: e.termine_le,
    resultats: e.resultats,
    archiveLe: e.archive_le,
    promoteurId: e.promoteur_id,
    promoteur: e.promoteur,
    dossier: e.dossier,
    evenements: evenements.map((v) => ({ nature: v.nature, le: v.le, dossier: v.dossier, motif: v.motif, details: v.details, par: agent ? nom(v.prenom, v.nom) : "" })),
    eig: eig.map((g) => ({
      id: g.id,
      cas: g.cas,
      grave: g.grave,
      etat: g.etat,
      rattacheLe: g.rattache_le,
      par: nom(g.rp, g.rn),
      detache: g.detache_le ? { le: g.detache_le, par: nom(g.dp, g.dn), motif: g.motif ?? "" } : null,
    })),
  };
}

export type EtatEssaiDossier = {
  fiche: FicheEssai | null;
  /** « inscrit » : l'essai que la démarche a inscrit au registre ; « vise » : l'essai qu'elle modifie ou clôt. */
  relation: "inscrit" | "vise";
  /** Numéro nommé au formulaire quand l'essai n'est pas trouvé chez le promoteur. */
  nomme: string | null;
  /** Gestes du registre ouverts au compte. */
  gestes: GesteEssai[];
  /** Le compte peut rattacher ou détacher les événements indésirables graves. */
  tenir: boolean;
};

const EFFETS_CT = new Set(["autorisation_essai", "essai_urgence", "modification_essai", "rapport_final_essai"]);

/** L'essai d'une démarche CT (inscrit par elle, ou visé par elle) ; null pour une autre démarche. */
export async function essaiDeLaDemarche(sql: Sql, c: Compte, e: EtatDemarche): Promise<EtatEssaiDossier | null> {
  if (!e.type.effet || !EFFETS_CT.has(e.type.effet)) return null;
  const agent = c.espace === "agents";
  const relation = e.type.effet === "autorisation_essai" || e.type.effet === "essai_urgence" ? "inscrit" : "vise";
  let id: string | null = null;
  let nomme: string | null = null;
  if (relation === "inscrit") {
    id = (await sql<{ id: string }[]>`select id from essai_clinique where dossier_id = ${e.dossierId}`)[0]?.id ?? null;
  } else {
    id = (await sql<{ essai_id: string }[]>`select essai_id from evenement_essai where dossier_id = ${e.dossierId}`)[0]?.essai_id ?? null;
    if (!id) {
      const saisi = typeof e.formulaire.essai === "string" ? e.formulaire.essai : "";
      const n = numeroEssai(saisi);
      const [x] = n && e.organisation ? await sql<{ id: string }[]>`select id from essai_clinique where numero = ${n} and promoteur_id = ${e.organisation.id}` : [];
      id = x?.id ?? null;
      nomme = id ? null : saisi.trim() || null;
    }
  }
  const fiche = id ? await lireFiche(sql, id, agent) : null;
  const tenir = agent && peutTenirRegistreEssais(c);
  return { fiche, relation, nomme, gestes: fiche && tenir ? gestesPossibles(fiche.statut) : [], tenir: !!fiche && tenir };
}

// ── Gestes du registre ──────────────────────────────────────────────────

const trace = (ctx: Contexte, dossierId: string, details: Record<string, unknown>): Evenement => ({
  action: "essai",
  compteId: ctx.compte.id,
  entite: "dossier",
  entiteId: dossierId,
  adresseIp: ctx.adresseIp,
  details,
});

async function verrouEssai(tx: Tx, id: string) {
  const [x] = await tx<{ id: string; numero: string; statut: StatutEssai; autorise_le: string; dossier_id: string; promoteur_id: string }[]>`
    select id, numero, statut, autorise_le, dossier_id, promoteur_id from essai_clinique where id = ${id} for update`;
  if (!x) throw new Introuvable();
  return x;
}

/** Les comptes qui représentent aujourd'hui le promoteur : prévenus des gestes du registre. */
async function prevenirPromoteur(tx: Tx, promoteurId: string, dossierId: string, titre: string): Promise<void> {
  const reps = await tx<{ compte_id: string }[]>`
    select distinct compte_id from representation
    where organisation_id = ${promoteurId} and debut <= now() and (fin is null or fin > now())`;
  for (const r of reps) {
    await tx`insert into notification (compte_id, dossier_id, type, titre) values (${r.compte_id}, ${dossierId}, 'essai', ${titre.slice(0, 300)})`;
  }
}

/** Suspend un essai, lève sa suspension ou retire son autorisation : daté, motivé, inscrit dans son histoire, le promoteur prévenu. */
export async function gesteEssai(ctx: Contexte, essaiId: string, geste: GesteEssai, brut: Record<string, unknown>): Promise<void> {
  if (!peutTenirRegistreEssais(ctx.compte)) throw new Introuvable();
  await ctx.sql.begin(async (tx) => {
    const x = await verrouEssai(tx as Tx, essaiId);
    const r = controlerGesteEssai(geste, brut, x, ctx.jour);
    if (!r.ok) throw new ErreurMetier(r.erreur);
    const g = GESTES_ESSAI[geste];
    await tx`update essai_clinique set statut = ${g.vers} where id = ${x.id}`;
    await tx`
      insert into evenement_essai (essai_id, nature, le, motif, cree_par)
      values (${x.id}, ${g.nature}, ${r.le}, ${r.motif}, ${ctx.compte.id})`;
    await prevenirPromoteur(tx as Tx, x.promoteur_id, x.dossier_id, `Essai ${x.numero} : ${LIBELLES_STATUT_ESSAI[g.vers].toLowerCase()} — ${r.motif}`);
    await journaliser(tx, trace(ctx, x.dossier_id, { operation: g.nature, essai: x.numero, le: r.le, motif: r.motif, avant: x.statut, apres: g.vers }));
  });
}

/** Rattache un cas de vigilance (événement indésirable grave) à un essai. */
export async function rattacherEig(ctx: Contexte, essaiId: string, brut: Record<string, unknown>): Promise<string> {
  if (!peutTenirRegistreEssais(ctx.compte)) throw new Introuvable();
  const n = numeroCas(typeof brut.cas === "string" ? brut.cas : "");
  if (!n) throw new ErreurMetier("Numéro de cas attendu, sous la forme VIG 2026-0012.");
  return ctx.sql.begin(async (tx) => {
    const x = await verrouEssai(tx as Tx, essaiId);
    const [k] = await tx<{ id: string; etat: string; doublon: string | null }[]>`
      select k.id, k.etat, m.numero as doublon from cas_vigilance k left join cas_vigilance m on m.id = k.doublon_de where k.numero = ${n}`;
    if (!k) throw new ErreurMetier(`Aucun cas ${n} : vérifiez le numéro.`);
    if (k.etat === "fusionne") throw new ErreurMetier(`Le cas ${n} est un doublon${k.doublon ? ` de ${k.doublon}` : ""} : rattacher le cas conservé.`);
    const [deja] = await tx<{ numero: string }[]>`
      select e.numero from eig_essai g join essai_clinique e on e.id = g.essai_id where g.cas_id = ${k.id} and g.detache_le is null`;
    if (deja) throw new ErreurMetier(deja.numero === x.numero ? `Le cas ${n} est déjà rattaché à cet essai.` : `Le cas ${n} est déjà rattaché à l'essai ${deja.numero}.`);
    await tx`insert into eig_essai (essai_id, cas_id, rattache_par) values (${x.id}, ${k.id}, ${ctx.compte.id})`;
    await journaliser(tx, trace(ctx, x.dossier_id, { operation: "eig_rattache", essai: x.numero, cas: n }));
    return n;
  });
}

/** Détache un cas rattaché par erreur : le rattachement reste lisible, avec le motif. */
export async function detacherEig(ctx: Contexte, eigId: string, brut: Record<string, unknown>): Promise<void> {
  if (!peutTenirRegistreEssais(ctx.compte)) throw new Introuvable();
  const motif = typeof brut.motif === "string" ? brut.motif.trim() : "";
  if (motif.length < 3 || motif.length > 1000) throw new ErreurMetier("Motif du détachement : de 3 à 1 000 caractères.");
  await ctx.sql.begin(async (tx) => {
    const [g] = await tx<{ id: string; detache_le: Date | null; essai: string; dossier_id: string; cas: string }[]>`
      select g.id, g.detache_le, e.numero as essai, e.dossier_id, k.numero as cas
      from eig_essai g join essai_clinique e on e.id = g.essai_id join cas_vigilance k on k.id = g.cas_id
      where g.id = ${eigId} for update of g`;
    if (!g) throw new Introuvable();
    if (g.detache_le) throw new ErreurMetier("Ce cas est déjà détaché : rechargez la page.");
    await tx`update eig_essai set detache_le = now(), detache_par = ${ctx.compte.id}, motif_detachement = ${motif} where id = ${g.id}`;
    await journaliser(tx, trace(ctx, g.dossier_id, { operation: "eig_detache", essai: g.essai, cas: g.cas, motif }));
  });
}

/** L'essai auquel un cas de vigilance est rattaché (fiche du cas), s'il y en a un. */
export async function essaiDuCas(sql: Sql, casId: string): Promise<{ numero: string; titre: string; dossier: string; statut: StatutEssai } | null> {
  const [x] = await sql<{ numero: string; titre: string; dossier: string; statut: StatutEssai }[]>`
    select e.numero, coalesce(e.titre_public, e.titre) as titre, d.numero as dossier, e.statut
    from eig_essai g join essai_clinique e on e.id = g.essai_id join dossier d on d.id = e.dossier_id
    where g.cas_id = ${casId} and g.detache_le is null`;
  return x ?? null;
}
