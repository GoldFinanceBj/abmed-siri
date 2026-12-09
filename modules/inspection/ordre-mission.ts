import "server-only";
import type postgres from "postgres";
import { z } from "zod";
import { peutPreparerMission, peutSignerOrdreMission, peutVoirInspection, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate } from "@/lib/format";
import { journaliser, type Evenement } from "@/lib/journal";
import { demanderDocument } from "@/modules/documents/documents";
import type { Champ } from "@/modules/documents/gabarit";
import { comptesAyantDroit } from "@/modules/inspection/mesures";
import { ficheMission, type FicheMission } from "@/modules/inspection/missions";
import { LIBELLES_FORMAT } from "@/modules/inspection/programmation";
import { dossierDeMission, exigerModeles, type ContexteSuites, type Produits } from "@/modules/inspection/suites";

// Ordre de mission d'une inspection validée (migration 0019, IP-PC-0001,
// préparation) : l'équipe qui prépare la mission le génère (modèle
// « inspection_ordre_mission »), le directeur général le signe à la main et
// inscrit sa signature au parapheur ; le point « ordre de mission » de la
// préparation est alors fait et chaque inspecteur de l'équipe est avisé.
// Retiré avant signature (motif), il se génère de nouveau ; signé, il ne
// change plus. Les droits sont relus ici, à chaque geste.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export const MODELE_ORDRE = "inspection_ordre_mission";
/** Code du point de préparation que la signature de l'ordre rend fait (réglages de l'exemple). */
export const POINT_ORDRE = "ordre_mission";

export type ContexteOrdre = ContexteSuites;

export type OrdreLu = {
  id: string;
  statut: "prepare" | "signe" | "retire";
  document: { id: string; numero: string; etat: string; annule: boolean; code: string };
  creeLe: Date;
  creePar: string;
  signe: { le: string; par: string } | null;
  retrait: { le: Date; par: string; motif: string } | null;
};

/** Ordres de mission d'une mission, le plus récent d'abord (les retirés restent visibles). */
export async function ordresDeMission(sql: Executeur, missionId: string): Promise<OrdreLu[]> {
  const l = await sql<{
    id: string; statut: OrdreLu["statut"]; document_id: string; numero: string; etat: string; annule_le: Date | null; code: string;
    cree_le: Date; cree_nom: string; signe_le: string | null; signe_nom: string | null; retire_le: Date | null; retire_nom: string | null; motif_retrait: string | null;
  }[]>`
    select o.id, o.statut, d.id as document_id, d.numero, d.etat, d.annule_le, d.code_verification as code,
           o.cree_le, concat_ws(' ', c.prenom, c.nom) as cree_nom,
           o.signe_le, nullif(concat_ws(' ', s.prenom, s.nom), '') as signe_nom,
           o.retire_le, nullif(concat_ws(' ', r.prenom, r.nom), '') as retire_nom, o.motif_retrait
    from ordre_mission o
    join document d on d.id = o.document_id
    join compte c on c.id = o.cree_par
    left join compte s on s.id = o.signe_par
    left join compte r on r.id = o.retire_par
    where o.mission_id = ${missionId}
    order by o.cree_le desc`;
  return l.map((x) => ({
    id: x.id,
    statut: x.statut,
    document: { id: x.document_id, numero: x.numero, etat: x.etat, annule: x.annule_le !== null, code: x.code },
    creeLe: x.cree_le,
    creePar: x.cree_nom,
    signe: x.signe_le ? { le: x.signe_le, par: x.signe_nom ?? "—" } : null,
    retrait: x.retire_le ? { le: x.retire_le, par: x.retire_nom ?? "—", motif: x.motif_retrait ?? "" } : null,
  }));
}

/** L'ordre en cours (préparé ou signé), s'il y en a un. */
export const ordreCourant = (l: OrdreLu[]): OrdreLu | null => l.find((x) => x.statut !== "retire") ?? null;

/** Valeurs de l'ordre de mission : la mission entière (équipe, établissements), figées à la génération. */
async function valeursOrdre(tx: Tx, f: FicheMission): Promise<Partial<Record<Champ, string>>> {
  const etabs = await tx<{ id: string; nom: string; categorie: string; adresse: string | null; commune: string | null }[]>`
    select e.id, e.nom, coalesce(n.libelle, e.categorie) as categorie, e.adresse, e.commune
    from etablissement e left join nomenclature n on n.liste = 'categorie_etablissement' and n.code = e.categorie
    where e.id = any(${f.etablissements.map((e) => e.id)}::uuid[])`;
  const parId = new Map(etabs.map((e) => [e.id, e]));
  return {
    "inspection.reference": f.reference,
    "inspection.type": f.type_libelle,
    "inspection.dates": f.debut === f.fin ? `le ${formatDate(f.debut)}` : `du ${formatDate(f.debut)} au ${formatDate(f.fin)}`,
    "inspection.fin": formatDate(f.fin),
    "inspection.inspecteurs": f.equipe.map((x, i) => (i === 0 ? `${x.nom} (inspecteur principal)` : x.nom)).join(", "),
    "inspection.inspecteur_principal": f.equipe[0]?.nom ?? "",
    "inspection.equipe": f.equipe.map((x, i) => `${x.nom}${i === 0 ? " — inspecteur principal" : ""}`).join("\n"),
    "inspection.format": f.format ? LIBELLES_FORMAT[f.format] : "Sur site",
    "inspection.etablissements": f.etablissements
      .map((e) => {
        const x = parId.get(e.id);
        const lieu = [x?.adresse, x?.commune ?? e.commune].filter(Boolean).join(", ");
        return `${e.nom} — ${x?.categorie ?? e.categorie}${lieu ? `, ${lieu}` : ""}`;
      })
      .join("\n"),
  };
}

const trace = (ctx: ContexteOrdre, f: FicheMission, details: Record<string, unknown>): Evenement => ({
  action: "inspection",
  compteId: ctx.compte.id,
  adresseIp: ctx.adresseIp ?? null,
  entite: "mission",
  entiteId: f.id,
  details: { reference: f.reference, ...details },
});

async function charger(ctx: ContexteOrdre, reference: string): Promise<FicheMission> {
  if (!peutVoirInspection(ctx.compte)) throw new Introuvable();
  const f = await ficheMission(ctx.sql, reference);
  if (!f) throw new Introuvable();
  return f;
}

async function chargerOrdre(ctx: ContexteOrdre, ordreId: string): Promise<FicheMission> {
  if (!peutVoirInspection(ctx.compte) || !z.uuid().safeParse(ordreId).success) throw new Introuvable();
  const [o] = await ctx.sql<{ reference: string }[]>`
    select m.reference from ordre_mission o join mission m on m.id = o.mission_id where o.id = ${ordreId}`;
  if (!o) throw new Introuvable();
  return charger(ctx, o.reference);
}

type OrdreVerrouille = { id: string; statut: OrdreLu["statut"]; prepare_le: string; document_id: string };

async function verrouiller(tx: Tx, ordreId: string): Promise<OrdreVerrouille> {
  const [o] = await tx<OrdreVerrouille[]>`select id, statut, prepare_le, document_id from ordre_mission where id = ${ordreId} for update`;
  if (!o || o.statut !== "prepare") throw new ErreurMetier("L'ordre de mission a changé entre-temps : rechargez la page avant d'agir.");
  return o;
}

/** Génère l'ordre de mission d'une mission validée : il part au parapheur du directeur général. */
export async function genererOrdreMission(ctx: ContexteOrdre, reference: string): Promise<Produits> {
  const f = await charger(ctx, reference);
  if (!peutPreparerMission(ctx.compte, f.equipe.map((x) => x.id))) throw new Introuvable();
  if (f.statut !== "validee") throw new ErreurMetier("L'ordre de mission se génère une fois la mission validée : son dossier est alors ouvert.");
  await exigerModeles(ctx.sql, [MODELE_ORDRE]);
  return ctx.sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`ordre:${f.id}`}))`;
    const [deja] = await tx`select 1 from ordre_mission where mission_id = ${f.id} and statut <> 'retire'`;
    if (deja) throw new ErreurMetier("L'ordre de mission est déjà généré : rechargez la page.");
    const dossierId = await dossierDeMission(tx, f.id);
    const doc = await demanderDocument(tx, {
      pays: ctx.pays,
      dossierId,
      modeleCode: MODELE_ORDRE,
      compteId: ctx.compte.id,
      jour: ctx.jour,
      origine: ctx.origine,
      complements: await valeursOrdre(tx, f),
    });
    await tx`insert into ordre_mission (mission_id, document_id, cree_par, prepare_le) values (${f.id}, ${doc.id}, ${ctx.compte.id}, ${ctx.jour})`;
    await journaliser(tx, [doc.evenement, trace(ctx, f, { operation: "ordre_prepare", document: doc.numero })]);
    return { documents: [doc.id] };
  });
}

const schemaJour = (quoi: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `Indiquez ${quoi}.`);

/**
 * Le directeur général atteste avoir signé l'ordre de mission, à sa date :
 * le point de préparation correspondant est fait, chaque inspecteur avisé.
 */
export async function signerOrdreMission(ctx: ContexteOrdre, ordreId: string, brut: unknown): Promise<void> {
  const f = await chargerOrdre(ctx, ordreId);
  if (!peutSignerOrdreMission(ctx.compte)) throw new Introuvable();
  const s = z.object({ le: schemaJour("la date de signature") }).safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  if (s.data.le > ctx.jour) throw new ErreurMetier("La date de signature ne peut pas être dans le futur.");
  await ctx.sql.begin(async (tx) => {
    const o = await verrouiller(tx, ordreId);
    if (s.data.le < o.prepare_le) throw new ErreurMetier("La signature ne peut pas précéder la préparation de l'ordre de mission.");
    await tx`update ordre_mission set statut = 'signe', signe_le = ${s.data.le}, signe_par = ${ctx.compte.id} where id = ${o.id}`;
    // Le point de préparation, s'il est prévu par les réglages de la mission et pas encore fait.
    const point = f.parametre.parametre.preparation.some((x) => x.code === POINT_ORDRE) && !f.faits.has(POINT_ORDRE);
    if (point) await tx`insert into mission_preparation (mission_id, point, fait_par) values (${f.id}, ${POINT_ORDRE}, ${ctx.compte.id}) on conflict do nothing`;
    // Avis à l'équipe : un inspecteur qui n'a plus le droit d'inspecter ce jour n'est pas avisé.
    const actifs = new Set(await comptesAyantDroit(tx, ["inspection.inspecter"], ctx.jour));
    const equipe = f.equipe.map((x) => x.id).filter((id) => actifs.has(id) && id !== ctx.compte.id);
    const [d] = await tx<{ id: string; numero: string }[]>`select d.id, d.numero from mission m join dossier d on d.id = m.dossier_id where m.id = ${f.id}`;
    const dates = f.debut === f.fin ? `le ${formatDate(f.debut)}` : `du ${formatDate(f.debut)} au ${formatDate(f.fin)}`;
    for (const c of equipe) {
      await tx`insert into notification (compte_id, dossier_id, type, titre)
               values (${c}, ${d?.id ?? null}, 'ordre_mission', ${`Ordre de mission signé : ${f.reference}, ${dates}${d ? ` · ${d.numero}` : ""}`.slice(0, 300)})`;
    }
    await journaliser(tx, trace(ctx, f, { operation: "ordre_signe", le: s.data.le, inspecteurs_avises: equipe.length, ...(point ? { point: POINT_ORDRE } : {}) }));
  });
}

/** Retire un ordre de mission pas encore signé (erreur, refus du directeur général) : son document est annulé. */
export async function retirerOrdreMission(ctx: ContexteOrdre, ordreId: string, brut: unknown): Promise<void> {
  const f = await chargerOrdre(ctx, ordreId);
  if (!peutPreparerMission(ctx.compte, f.equipe.map((x) => x.id)) && !peutSignerOrdreMission(ctx.compte)) throw new Introuvable();
  const s = z.object({ motif: z.string().trim().min(3, "Indiquez le motif du retrait.").max(2000) }).safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  await ctx.sql.begin(async (tx) => {
    const o = await verrouiller(tx, ordreId);
    const [doc] = await tx<{ etat: string }[]>`select etat from document where id = ${o.document_id} for update`;
    if (doc?.etat === "en_preparation") throw new ErreurMetier("Le document est encore en préparation : réessayez dans un instant.");
    if (doc?.etat === "pret") {
      await tx`update document set annule_le = now(), annule_par = ${ctx.compte.id}, motif_annulation = ${`Ordre de mission retiré : ${s.data.motif}`}
               where id = ${o.document_id} and annule_le is null`;
    }
    await tx`update ordre_mission set statut = 'retire', retire_le = now(), retire_par = ${ctx.compte.id}, motif_retrait = ${s.data.motif} where id = ${o.id}`;
    await journaliser(tx, trace(ctx, f, { operation: "ordre_retire", motif: s.data.motif }));
  });
}
