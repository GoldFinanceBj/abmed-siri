import "server-only";
import { createHash } from "node:crypto";
import type postgres from "postgres";
import {
  peutDesignerSignalement,
  peutEnregistrerSignalement,
  peutInstruireSignalement,
  peutLireSignalement,
  peutVoirInspection,
  peutVoirSignalant,
  type Compte,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser, type Evenement } from "@/lib/journal";
import { codeVerification, normaliserCode } from "@/modules/documents/gabarit";
import { comptesAyantDroit } from "@/modules/inspection/mesures";
import { parametreEnVigueur } from "@/modules/inspection/parametrage";
import { slugMission } from "@/modules/inspection/programmation";
import {
  controlerFaits,
  etatSignalement,
  numeroDeSaisie,
  schemaCotation,
  schemaRecevabilite,
  schemaSignalementInterne,
  schemaSignalementPublic,
  schemaTransmission,
  SIGNALEMENT_DEFAUT,
  slugSignalement,
  type CanalSignalement,
  type EtatSignalement,
  type Origine,
  type Risque,
} from "@/modules/inspection/signalements-regles";

// Signalements (migration 0021, IP-POS-0001, flux C1.4 à C1.8) : un guichet
// unique — formulaire public sans compte, ou saisie par un agent d'un
// signalement reçu par un autre canal —, puis l'instruction : désignation
// de l'inspecteur, recevabilité sous 24 h, cotation du risque (qui ouvre
// l'investigation), mission rattachée, transmission des résultats à une
// direction sous 72 h. L'échéancier prévient la direction de l'inspection
// d'un délai dépassé. Ni le journal ni les notifications ne reprennent les
// coordonnées du signalant ni le texte du signalement.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export type ContexteSignalements = { sql: Sql; compte: Compte; jour: string; fuseau: string; adresseIp?: string | null };

/** Au-delà, une même adresse attend une heure avant d'envoyer un autre signalement (formulaire public). */
export const SIGNALEMENTS_PAR_HEURE = 5;

const nomDe = (c: Compte) => [c.prenom, c.nom].filter(Boolean).join(" ");
const empreinte = (code: string) => createHash("sha256").update(code).digest();
const lienDe = (numero: string) => `/inspection/signalements/${slugSignalement(numero)}`;

function lire<T>(r: { success: true; data: T } | { success: false; error: { issues: { message: string }[] } }): T {
  if (!r.success) throw new ErreurMetier(r.error.issues[0]?.message ?? "Saisie incomplète.");
  return r.data;
}

async function prevenir(tx: Executeur, comptes: string[], numero: string, type: string, titre: string) {
  for (const c of new Set(comptes)) {
    await tx`insert into notification (compte_id, type, titre, lien) values (${c}, ${type}, ${titre.slice(0, 300)}, ${lienDe(numero)})`;
  }
}

async function reglage(sql: Executeur): Promise<typeof SIGNALEMENT_DEFAUT> {
  return (await parametreEnVigueur(sql))?.parametre.signalement ?? SIGNALEMENT_DEFAUT;
}

const trace = (numero: string, compteId: string | null, adresseIp: string | null | undefined, details: Record<string, unknown>): Evenement => ({
  action: "signalement",
  compteId,
  adresseIp: adresseIp ?? null,
  entite: "signalement",
  entiteId: numero,
  details,
});

type Reception = {
  canal: CanalSignalement;
  origine: Origine;
  objet: string;
  description: string;
  lieu: string;
  commune: string | null;
  produit: string | null;
  faits_le: string | null;
  signalant_nom: string | null;
  signalant_contact: string | null;
  etablissement: string | null;
};

/** Numérote et inscrit un signalement reçu ; prévient le directeur de l'inspection et les instructeurs. */
async function recevoir(tx: Tx, r: Reception, o: { code: string | null; saisiPar: string | null; jour: string; adresseIp?: string | null }): Promise<string> {
  const annee = Number(o.jour.slice(0, 4));
  const [cpt] = await tx<{ dernier: number }[]>`
    insert into compteur_signalement (annee, dernier) values (${annee}, 1)
    on conflict (annee) do update set dernier = compteur_signalement.dernier + 1
    returning dernier`;
  const numero = `SIG ${annee}-${String(cpt!.dernier).padStart(3, "0")}`;
  const delais = await reglage(tx);
  const [s] = await tx<{ recevabilite_avant: Date }[]>`
    insert into signalement (numero, canal, origine, objet, description, lieu, commune, produit, faits_le, signalant_nom, signalant_contact,
                             code_suivi, saisi_par, etablissement_id, recevabilite_avant)
    values (${numero}, ${r.canal}, ${r.origine}, ${r.objet}, ${r.description}, ${r.lieu}, ${r.commune}, ${r.produit}, ${r.faits_le},
            ${r.signalant_nom}, ${r.signalant_contact}, ${o.code ? empreinte(o.code) : null}, ${o.saisiPar}, ${r.etablissement},
            now() + make_interval(hours => ${delais.recevabilite_heures}))
    returning recevabilite_avant`;
  const prevenus = (await comptesAyantDroit(tx, ["inspection.valider", "inspection.signalements"], o.jour)).filter((c) => c !== o.saisiPar);
  await prevenir(tx, prevenus, numero, "signalement", `Nouveau signalement ${numero} : recevabilité à dire sous ${delais.recevabilite_heures} h`);
  await journaliser(
    tx,
    trace(numero, o.saisiPar, o.adresseIp, { operation: "recu", canal: r.canal, origine: r.origine, recevabilite_avant: s!.recevabilite_avant.toISOString() }),
  );
  return numero;
}

// ─── Guichet ───────────────────────────────────────────────────────────────

/**
 * Le formulaire public : sans compte. Rend le numéro et le code de suivi,
 * montrés une fois au signalant (seule l'empreinte du code est gardée).
 */
export async function deposerSignalementPublic(sql: Sql, brut: unknown, o: { jour: string; adresseIp?: string | null }): Promise<{ numero: string; code: string }> {
  const v = lire(schemaSignalementPublic.safeParse(brut));
  const faits = controlerFaits(v.faits_le, o.jour);
  if (faits) throw new ErreurMetier(faits);
  if (o.adresseIp) {
    const [n] = await sql<{ n: number }[]>`
      select count(*)::int as n from evenement
      where action = 'signalement' and adresse_ip = ${o.adresseIp}::inet and compte_id is null
        and survenu_le > now() - interval '1 hour' and details->>'operation' = 'recu'`;
    if ((n?.n ?? 0) >= SIGNALEMENTS_PAR_HEURE) {
      throw new ErreurMetier("Plusieurs signalements viennent d'être envoyés depuis cette connexion : réessayez dans une heure, ou contactez l'agence.");
    }
  }
  const code = codeVerification();
  const numero = await sql.begin((tx) => recevoir(tx, { ...v, canal: "formulaire", etablissement: null }, { code, saisiPar: null, jour: o.jour, adresseIp: o.adresseIp }));
  return { numero, code };
}

/** Un signalement reçu par courrier, téléphone, à l'accueil ou d'une autre direction, saisi par un agent. */
export async function enregistrerSignalement(ctx: ContexteSignalements, brut: unknown): Promise<{ numero: string }> {
  if (!peutEnregistrerSignalement(ctx.compte)) throw new Introuvable();
  const v = lire(schemaSignalementInterne.safeParse(brut));
  const faits = controlerFaits(v.faits_le, ctx.jour);
  if (faits) throw new ErreurMetier(faits);
  if (v.etablissement) {
    const [e] = await ctx.sql`select 1 from etablissement where id = ${v.etablissement}`;
    if (!e) throw new ErreurMetier("Établissement introuvable dans le référentiel : choisissez-le de nouveau.");
  }
  const numero = await ctx.sql.begin((tx) => recevoir(tx, v, { code: null, saisiPar: ctx.compte.id, jour: ctx.jour, adresseIp: ctx.adresseIp }));
  return { numero };
}

/** Page de suivi du signalant : l'état en clair, rien de l'instruction. Null si le numéro et le code ne vont pas ensemble. */
export async function suiviSignalement(sql: Sql, numeroSaisi: string, codeSaisi: string): Promise<{ numero: string; recuLe: Date; etat: EtatSignalement } | null> {
  const numero = numeroDeSaisie(numeroSaisi);
  const code = normaliserCode(codeSaisi);
  if (!numero || !code) return null;
  const [s] = await sql<{ numero: string; recu_le: Date; recevable: boolean | null; cote_le: Date | null; transmis_le: Date | null }[]>`
    select numero, recu_le, recevable, cote_le, transmis_le from signalement where numero = ${numero} and code_suivi = ${empreinte(code)}`;
  return s ? { numero: s.numero, recuLe: s.recu_le, etat: etatSignalement(s) } : null;
}

// ─── Lecture ───────────────────────────────────────────────────────────────

export type LigneSignalement = {
  numero: string;
  slug: string;
  recuLe: Date;
  canal: CanalSignalement;
  origine: Origine;
  objet: string;
  vise: string;
  etablissementId: string | null;
  designe: string | null;
  risque: Risque | null;
  etat: EtatSignalement;
  recevable: boolean | null;
  coteLe: Date | null;
  transmisLe: Date | null;
  recevabiliteAvant: Date;
  transmissionAvant: Date | null;
};

type LigneBrute = {
  numero: string;
  recu_le: Date;
  canal: CanalSignalement;
  origine: Origine;
  objet: string;
  lieu: string;
  commune: string | null;
  etablissement_id: string | null;
  etablissement: string | null;
  designe: string | null;
  risque: Risque | null;
  recevable: boolean | null;
  cote_le: Date | null;
  transmis_le: Date | null;
  recevabilite_avant: Date;
  transmission_avant: Date | null;
};

const ligne = (x: LigneBrute): LigneSignalement => ({
  numero: x.numero,
  slug: slugSignalement(x.numero),
  recuLe: x.recu_le,
  canal: x.canal,
  origine: x.origine,
  objet: x.objet,
  vise: x.etablissement ?? [x.lieu, x.commune].filter(Boolean).join(", "),
  etablissementId: x.etablissement_id,
  designe: x.designe,
  risque: x.risque,
  etat: etatSignalement(x),
  recevable: x.recevable,
  coteLe: x.cote_le,
  transmisLe: x.transmis_le,
  recevabiliteAvant: x.recevabilite_avant,
  transmissionAvant: x.transmission_avant,
});

/** Les signalements, à traiter d'abord (échéance la plus proche en tête). */
export async function listeSignalements(sql: Sql, compte: Compte): Promise<LigneSignalement[]> {
  if (!peutVoirInspection(compte)) throw new Introuvable();
  const l = await sql<LigneBrute[]>`
    select s.numero, s.recu_le, s.canal, s.origine, s.objet, s.lieu, s.commune, s.etablissement_id, e.nom as etablissement,
           nullif(concat_ws(' ', d.prenom, d.nom), '') as designe, s.risque, s.recevable, s.cote_le, s.transmis_le, s.recevabilite_avant, s.transmission_avant
    from signalement s
    left join etablissement e on e.id = s.etablissement_id
    left join compte d on d.id = s.designe_id
    order by (s.recevable is null) desc, (s.cote_le is not null and s.transmis_le is null) desc,
             coalesce(case when s.recevable is null then s.recevabilite_avant end, s.transmission_avant, s.recu_le), s.numero desc`;
  return l.map(ligne);
}

/** Pour le compteur du menu : signalements dont la recevabilité reste à dire. */
export async function signalementsAQualifier(sql: Sql): Promise<number> {
  const [r] = await sql<{ n: number }[]>`select count(*)::int as n from signalement where recevable is null`;
  return r?.n ?? 0;
}

export type FicheSignalement = LigneSignalement & {
  description: string;
  lieu: string;
  commune: string | null;
  produit: string | null;
  faitsLe: string | null;
  /** Coordonnées du signalant : seulement pour qui instruit ou dirige l'inspection. */
  signalant: { nom: string | null; contact: string | null } | null;
  saisiPar: string | null;
  designeId: string | null;
  designation: { le: Date; par: string } | null;
  recevabilite: { le: Date; par: string; motif: string | null } | null;
  cotation: { le: Date; par: string; qualification: string } | null;
  mission: { reference: string; slug: string; statut: string; rattacheeLe: Date; par: string } | null;
  transmission: { le: Date; par: string; direction: string; resultats: string } | null;
  escalades: { recevabilite: Date | null; transmission: Date | null };
  historique: { le: Date; qui: string | null; operation: string; details: Record<string, unknown> }[];
};

export async function ficheSignalement(sql: Sql, compte: Compte, slug: string): Promise<FicheSignalement> {
  const numero = numeroDeSaisie(slug);
  if (!numero || compte.espace !== "agents") throw new Introuvable();
  const [s] = await sql<
    (LigneBrute & {
      description: string;
      produit: string | null;
      faits_le: string | null;
      signalant_nom: string | null;
      signalant_contact: string | null;
      saisi_par: string | null;
      designe_id: string | null;
      designe_le: Date | null;
      designe_par_nom: string | null;
      recevabilite_le: Date | null;
      recevabilite_nom: string | null;
      motif_recevabilite: string | null;
      cote_nom: string | null;
      qualification: string | null;
      reference: string | null;
      mission_statut: string | null;
      mission_rattachee_le: Date | null;
      mission_nom: string | null;
      transmis_nom: string | null;
      direction_id: string | null;
      direction: string | null;
      resultats: string | null;
      escalade_recevabilite_le: Date | null;
      escalade_transmission_le: Date | null;
    })[]
  >`
    select s.numero, s.recu_le, s.canal, s.origine, s.objet, s.lieu, s.commune, s.etablissement_id, e.nom as etablissement,
           nullif(concat_ws(' ', d.prenom, d.nom), '') as designe, s.risque, s.recevable, s.cote_le, s.transmis_le, s.recevabilite_avant, s.transmission_avant,
           s.description, s.produit, s.faits_le, s.signalant_nom, s.signalant_contact,
           nullif(concat_ws(' ', sp.prenom, sp.nom), '') as saisi_par, s.designe_id, s.designe_le, nullif(concat_ws(' ', dp.prenom, dp.nom), '') as designe_par_nom,
           s.recevabilite_le, nullif(concat_ws(' ', rp.prenom, rp.nom), '') as recevabilite_nom, s.motif_recevabilite,
           nullif(concat_ws(' ', cp.prenom, cp.nom), '') as cote_nom, s.qualification,
           m.reference, m.statut as mission_statut, s.mission_rattachee_le, nullif(concat_ws(' ', mp.prenom, mp.nom), '') as mission_nom,
           nullif(concat_ws(' ', tp.prenom, tp.nom), '') as transmis_nom, s.direction_id, di.libelle as direction, s.resultats,
           s.escalade_recevabilite_le, s.escalade_transmission_le
    from signalement s
    left join etablissement e on e.id = s.etablissement_id
    left join compte d on d.id = s.designe_id
    left join compte sp on sp.id = s.saisi_par
    left join compte dp on dp.id = s.designe_par
    left join compte rp on rp.id = s.recevabilite_par
    left join compte cp on cp.id = s.cote_par
    left join mission m on m.id = s.mission_id
    left join compte mp on mp.id = s.mission_rattachee_par
    left join compte tp on tp.id = s.transmis_par
    left join direction di on di.id = s.direction_id
    where s.numero = ${numero}`;
  if (!s) throw new Introuvable();
  // Hors de l'inspection, seule la direction destinataire des résultats lit le signalement.
  const destinataire = s.direction_id
    ? (
        await sql`
          select 1 from affectation where compte_id in ${sql([compte.id, ...compte.supplee])} and direction_id = ${s.direction_id}
            and debut <= current_date and (fin is null or fin >= current_date) limit 1`
      ).length > 0
    : false;
  if (!peutLireSignalement(compte, destinataire)) throw new Introuvable();
  const historique = await sql<{ survenu_le: Date; qui: string | null; details: Record<string, unknown> }[]>`
    select ev.survenu_le, nullif(concat_ws(' ', c.prenom, c.nom), '') as qui, ev.details
    from evenement ev left join compte c on c.id = ev.compte_id
    where ev.entite = 'signalement' and ev.entite_id = ${numero} order by ev.id`;
  return {
    ...ligne(s),
    description: s.description,
    lieu: s.lieu,
    commune: s.commune,
    produit: s.produit,
    faitsLe: s.faits_le,
    signalant: peutVoirSignalant(compte) ? { nom: s.signalant_nom, contact: s.signalant_contact } : null,
    saisiPar: s.saisi_par,
    designeId: s.designe_id,
    designation: s.designe_le ? { le: s.designe_le, par: s.designe_par_nom ?? "" } : null,
    recevabilite: s.recevabilite_le ? { le: s.recevabilite_le, par: s.recevabilite_nom ?? "", motif: s.motif_recevabilite } : null,
    cotation: s.cote_le ? { le: s.cote_le, par: s.cote_nom ?? "", qualification: s.qualification ?? "" } : null,
    mission:
      s.reference && s.mission_rattachee_le
        ? { reference: s.reference, slug: slugMission(s.reference), statut: s.mission_statut ?? "", rattacheeLe: s.mission_rattachee_le, par: s.mission_nom ?? "" }
        : null,
    transmission: s.transmis_le ? { le: s.transmis_le, par: s.transmis_nom ?? "", direction: s.direction ?? "", resultats: s.resultats ?? "" } : null,
    escalades: { recevabilite: s.escalade_recevabilite_le, transmission: s.escalade_transmission_le },
    historique: historique.map((h) => ({ le: h.survenu_le, qui: h.qui, operation: String(h.details.operation ?? ""), details: h.details })),
  };
}

/** Les établissements du référentiel qu'un signalement peut viser (les fermés compris : un site fermé peut encore exercer). */
export async function etablissementsAuChoix(sql: Sql): Promise<{ code: string; libelle: string }[]> {
  return sql<{ code: string; libelle: string }[]>`
    select id as code, concat_ws(' · ', nom, commune, case statut when 'actif' then null when 'suspendu' then 'suspendu' else 'fermé' end) as libelle
    from etablissement order by lower(nom), commune`;
}

/** Ce que proposent les gestes : instructeurs à désigner, missions de l'établissement, directions destinataires. */
export async function choixInstruction(
  sql: Sql,
  f: Pick<FicheSignalement, "etablissementId" | "recuLe">,
  jour: string,
): Promise<{ instructeurs: { id: string; nom: string }[]; missions: { reference: string; libelle: string }[]; directions: { id: string; libelle: string }[] }> {
  const ids = await comptesAyantDroit(sql, ["inspection.signalements"], jour);
  const instructeurs = ids.length
    ? await sql<{ id: string; nom: string }[]>`
        select c.id, concat_ws(' ', c.prenom, c.nom) as nom from compte c where c.id in ${sql(ids)} order by c.nom, c.prenom`
    : [];
  const missions = f.etablissementId
    ? await sql<{ reference: string; libelle: string }[]>`
        select m.reference, concat(m.reference, ' · du ', to_char(m.debut, 'DD/MM/YYYY'), ' au ', to_char(m.fin, 'DD/MM/YYYY')) as libelle
        from mission m join mission_etablissement me on me.mission_id = m.id
        where me.etablissement_id = ${f.etablissementId} and m.statut <> 'annulee' and m.fin >= ${f.recuLe}::date
        order by m.debut`
    : [];
  const directions = await sql<{ id: string; libelle: string }[]>`select id, libelle from direction where actif order by libelle`;
  return { instructeurs, missions, directions };
}

// ─── Instruction ───────────────────────────────────────────────────────────

type Verrouille = {
  id: string;
  numero: string;
  designe_id: string | null;
  recevable: boolean | null;
  cote_le: Date | null;
  mission_id: string | null;
  transmis_le: Date | null;
  etablissement_id: string | null;
};

async function verrouiller(tx: Tx, slug: string): Promise<Verrouille> {
  const numero = numeroDeSaisie(slug);
  if (!numero) throw new Introuvable();
  const [s] = await tx<Verrouille[]>`
    select id, numero, designe_id, recevable, cote_le, mission_id, transmis_le, etablissement_id from signalement where numero = ${numero} for update`;
  if (!s) throw new Introuvable();
  return s;
}

/** Instruire suppose de voir l'inspection et d'être désigné (ou de diriger l'inspection). */
function instruire(ctx: ContexteSignalements, s: Verrouille) {
  if (!peutVoirInspection(ctx.compte)) throw new Introuvable();
  if (!peutInstruireSignalement(ctx.compte, s.designe_id)) {
    throw new ErreurMetier("Ce signalement est instruit par l'inspecteur désigné : demandez au directeur de l'inspection de vous le confier.");
  }
}

/** Le directeur de l'inspection désigne l'inspecteur qui instruit (ou le remplace). */
export async function designerInstructeur(ctx: ContexteSignalements, slug: string, brut: { inspecteur?: unknown }): Promise<void> {
  if (!peutDesignerSignalement(ctx.compte)) throw new Introuvable();
  const inspecteur = String(brut.inspecteur ?? "");
  await ctx.sql.begin(async (tx) => {
    const s = await verrouiller(tx, slug);
    if (s.recevable === false || s.transmis_le) throw new ErreurMetier("Ce signalement est classé ou transmis : il n'y a plus personne à désigner.");
    if (!(await comptesAyantDroit(tx, ["inspection.signalements"], ctx.jour)).includes(inspecteur)) {
      throw new ErreurMetier("Choisissez un agent qui a le droit d'instruire les signalements.");
    }
    if (inspecteur === s.designe_id) throw new ErreurMetier("Cet inspecteur est déjà désigné.");
    await tx`update signalement set designe_id = ${inspecteur}, designe_le = now(), designe_par = ${ctx.compte.id} where id = ${s.id}`;
    const [n] = await tx<{ nom: string }[]>`select concat_ws(' ', prenom, nom) as nom from compte where id = ${inspecteur}`;
    if (inspecteur !== ctx.compte.id) await prevenir(tx, [inspecteur], s.numero, "signalement", `Signalement ${s.numero} confié par ${nomDe(ctx.compte)}`);
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "designation", inspecteur: n?.nom ?? "", remplace: s.designe_id !== null }));
  });
}

/** Recevable, ou non recevable avec un motif (le signalement est alors classé). */
export async function direRecevabilite(ctx: ContexteSignalements, slug: string, brut: unknown): Promise<void> {
  const v = lire(schemaRecevabilite.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const s = await verrouiller(tx, slug);
    instruire(ctx, s);
    if (s.recevable !== null) throw new ErreurMetier("La recevabilité de ce signalement est déjà dite.");
    const recevable = v.decision === "recevable";
    // Qui dit la recevabilité sans avoir été désigné prend l'instruction (sauf le directeur, qui peut la confier ensuite).
    const prend = !s.designe_id && !peutDesignerSignalement(ctx.compte);
    await tx`
      update signalement set recevable = ${recevable}, recevabilite_le = now(), recevabilite_par = ${ctx.compte.id}, motif_recevabilite = ${v.motif}
        ${prend ? tx`, designe_id = ${ctx.compte.id}, designe_le = now(), designe_par = ${ctx.compte.id}` : tx``}
      where id = ${s.id}`;
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "recevabilite", recevable, ...(prend ? { instruction_prise: true } : {}) }));
  });
}

/** Rattache l'établissement du référentiel que vise le signalement. */
export async function rattacherEtablissement(ctx: ContexteSignalements, slug: string, brut: { etablissement?: unknown }): Promise<void> {
  const etablissement = String(brut.etablissement ?? "");
  if (!/^[0-9a-f-]{36}$/.test(etablissement)) throw new ErreurMetier("Choisissez l'établissement dans le référentiel.");
  await ctx.sql.begin(async (tx) => {
    const s = await verrouiller(tx, slug);
    instruire(ctx, s);
    if (s.recevable === false || s.transmis_le) throw new ErreurMetier("Ce signalement est classé ou transmis.");
    if (s.etablissement_id) throw new ErreurMetier("Un établissement est déjà rattaché à ce signalement.");
    const [e] = await tx<{ nom: string }[]>`select nom from etablissement where id = ${etablissement}`;
    if (!e) throw new ErreurMetier("Établissement introuvable dans le référentiel : choisissez-le de nouveau.");
    await tx`update signalement set etablissement_id = ${etablissement} where id = ${s.id}`;
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "etablissement", etablissement: e.nom }));
  });
}

/** Qualification et cotation du risque : ouvre l'investigation, fait courir le délai de transmission. */
export async function coterSignalement(ctx: ContexteSignalements, slug: string, brut: unknown): Promise<void> {
  const v = lire(schemaCotation.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const s = await verrouiller(tx, slug);
    instruire(ctx, s);
    if (!s.recevable) throw new ErreurMetier(s.recevable === false ? "Ce signalement n'est pas recevable." : "Dites d'abord si le signalement est recevable.");
    if (s.cote_le) throw new ErreurMetier("Ce signalement est déjà coté.");
    const delais = await reglage(tx);
    const [x] = await tx<{ transmission_avant: Date }[]>`
      update signalement set risque = ${v.risque}, qualification = ${v.qualification}, cote_le = now(), cote_par = ${ctx.compte.id},
             transmission_avant = now() + make_interval(hours => ${delais.transmission_heures})
      where id = ${s.id} returning transmission_avant`;
    await journaliser(
      tx,
      trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "cotation", risque: v.risque, transmission_avant: x!.transmission_avant.toISOString() }),
    );
  });
}

/** Rattache la mission d'investigation (inspection ciblée ou inopinée de l'établissement visé). */
export async function rattacherMission(ctx: ContexteSignalements, slug: string, brut: { mission?: unknown }): Promise<void> {
  const reference = String(brut.mission ?? "");
  await ctx.sql.begin(async (tx) => {
    const s = await verrouiller(tx, slug);
    instruire(ctx, s);
    if (!s.cote_le) throw new ErreurMetier("Cotez d'abord le signalement : la cotation ouvre l'investigation.");
    if (s.transmis_le) throw new ErreurMetier("Les résultats de ce signalement sont déjà transmis.");
    if (s.mission_id) throw new ErreurMetier("Une mission est déjà rattachée à ce signalement.");
    if (!s.etablissement_id) throw new ErreurMetier("Rattachez d'abord l'établissement visé, puis la mission qui l'inspecte.");
    const [m] = await tx<{ id: string; statut: string }[]>`
      select m.id, m.statut from mission m join mission_etablissement me on me.mission_id = m.id
      where m.reference = ${reference} and me.etablissement_id = ${s.etablissement_id}`;
    if (!m || m.statut === "annulee") throw new ErreurMetier("Choisissez une mission en cours qui inspecte l'établissement visé.");
    await tx`update signalement set mission_id = ${m.id}, mission_rattachee_le = now(), mission_rattachee_par = ${ctx.compte.id} where id = ${s.id}`;
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "mission", reference }));
  });
}

/** Rapport et transmission des résultats à une direction, dont les agents sont prévenus. */
export async function transmettreResultats(ctx: ContexteSignalements, slug: string, brut: unknown): Promise<void> {
  const v = lire(schemaTransmission.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const s = await verrouiller(tx, slug);
    instruire(ctx, s);
    if (!s.cote_le) throw new ErreurMetier("Cotez d'abord le signalement : la transmission clôt l'investigation.");
    if (s.transmis_le) throw new ErreurMetier("Les résultats de ce signalement sont déjà transmis.");
    const [d] = await tx<{ libelle: string }[]>`select libelle from direction where id = ${v.direction} and actif`;
    if (!d) throw new ErreurMetier("Choisissez une direction en activité.");
    await tx`
      update signalement set transmis_le = now(), transmis_par = ${ctx.compte.id}, direction_id = ${v.direction}, resultats = ${v.resultats}
      where id = ${s.id}`;
    const agents = await tx<{ compte_id: string }[]>`
      select distinct a.compte_id from affectation a join compte c on c.id = a.compte_id and c.actif and c.espace = 'agents'
      where a.direction_id = ${v.direction} and a.debut <= ${ctx.jour} and (a.fin is null or a.fin >= ${ctx.jour})`;
    await prevenir(
      tx,
      agents.map((x) => x.compte_id).filter((c) => c !== ctx.compte.id),
      s.numero,
      "signalement",
      `Résultats du signalement ${s.numero} transmis par l'inspection`,
    );
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "transmission", direction: d.libelle, prevenus: agents.length }));
  });
}

// ─── Échéancier ────────────────────────────────────────────────────────────

/**
 * Délais dépassés (recevabilité, transmission) : la direction de
 * l'inspection et l'inspecteur désigné sont prévenus, une fois par délai.
 */
export async function escaladerSignalements(sql: Sql, jour: string): Promise<number> {
  return sql.begin(async (tx) => {
    const echus = await tx<{ id: string; numero: string; designe_id: string | null; a_qualifier: boolean }[]>`
      select id, numero, designe_id, recevable is null as a_qualifier from signalement
      where (recevable is null and recevabilite_avant < now() and escalade_recevabilite_le is null)
         or (cote_le is not null and transmis_le is null and transmission_avant < now() and escalade_transmission_le is null)
      order by numero
      for update`;
    if (!echus.length) return 0;
    const direction = await comptesAyantDroit(tx, ["inspection.valider"], jour);
    const evenements: Evenement[] = [];
    for (const x of echus) {
      const e = { ...x, quoi: x.a_qualifier ? ("recevabilite" as const) : ("transmission" as const) };
      if (e.quoi === "recevabilite") await tx`update signalement set escalade_recevabilite_le = now() where id = ${e.id}`;
      else await tx`update signalement set escalade_transmission_le = now() where id = ${e.id}`;
      const titre =
        e.quoi === "recevabilite" ? `Signalement ${e.numero} : délai de recevabilité dépassé` : `Signalement ${e.numero} : résultats non transmis dans le délai`;
      await prevenir(tx, [...direction, ...(e.designe_id ? [e.designe_id] : [])], e.numero, "signalement_retard", titre);
      evenements.push({ action: "escalade", entite: "signalement", entiteId: e.numero, details: { operation: `escalade_${e.quoi}`, prevenus: direction.length } });
    }
    await journaliser(tx, evenements);
    return echus.length;
  });
}

