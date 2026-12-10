import "server-only";
import type postgres from "postgres";
import { peutDiffuserAlerte, peutRedigerAlerte, peutVoirAlertes, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { formatDate, pluriel } from "@/lib/format";
import { journaliser, type Evenement } from "@/lib/journal";
import { comptesAyantDroit } from "@/modules/inspection/mesures";
import {
  accusesAvant,
  bilanAccuses,
  gestesDeLAlerte,
  lienAlerte,
  lienAlertePortail,
  numeroAlerte,
  numeroAlerteDeSaisie,
  schemaAbandon,
  schemaAccuseHorsPlateforme,
  schemaAccusePortail,
  schemaComplement,
  schemaDiffusion,
  schemaLevee,
  schemaRedaction,
  schemaRelance,
  schemaTransmission,
  type BilanAccuses,
  type CanalAlerte,
  type Detention,
  type EtatAlerte,
  type GestesAlerte,
  type NatureAlerte,
  type OrigineAlerte,
  type Redaction,
} from "@/modules/vigilance/alertes-regles";
import { numeroDeSaisie } from "@/modules/vigilance/cas-regles";
import type { ContexteVigilance } from "@/modules/vigilance/cas";
import { parametreDuCas } from "@/modules/vigilance/parametrage";
import { numeroSignalDeSaisie } from "@/modules/vigilance/signaux-regles";

// Alertes sur les produits de qualité inférieure ou falsifiés (migration
// 0034, VIG-06, SUR-02). Un agent rédige (brouillon) ; qui tient le droit de
// diffuser publie au répertoire public et/ou prévient les établissements des
// catégories visées : les comptes du portail qui représentent leur
// organisation reçoivent une notification et accusent réception (avec la
// détention des lots) ; pour les autres, l'agence inscrit l'accusé reçu hors
// plateforme. Les partenaires (douanes, OMS…) s'inscrivent avec le canal et
// la date de transmission. Une alerte diffusée ne change plus : elle se
// complète (texte publié) ou se lève (motif publié). Le journal ne reprend
// ni les textes ni les observations, seulement les faits.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

function lire<T>(r: { success: true; data: T } | { success: false; error: { issues: { message: string }[] } }): T {
  if (!r.success) throw new ErreurMetier(r.error.issues[0]?.message ?? "Saisie incomplète.");
  return r.data;
}

const trace = (numero: string, compteId: string | null, adresseIp: string | null | undefined, details: Record<string, unknown>): Evenement => ({
  action: "vigilance",
  compteId,
  adresseIp: adresseIp ?? null,
  entite: "alerte_qualite",
  entiteId: numero,
  details,
});

async function geste(tx: Executeur, alerteId: string, nature: string, par: string | null, motif: string | null, details: Record<string, unknown> = {}) {
  await tx`insert into geste_alerte (alerte_id, nature, par, motif, details) values (${alerteId}, ${nature}, ${par}, ${motif}, ${tx.json(details as postgres.JSONValue)})`;
}

async function prevenir(tx: Executeur, comptes: Iterable<string>, type: string, titre: string, lien: string, sauf?: string) {
  for (const c of new Set(comptes)) {
    if (c === sauf) continue;
    await tx`insert into notification (compte_id, type, titre, lien) values (${c}, ${type}, ${titre.slice(0, 300)}, ${lien})`;
  }
}

const nom = (prenom: string | null, n: string | null) => (n ? [prenom, n].filter(Boolean).join(" ") : null);

/** Comptes du portail qui représentent aujourd'hui l'organisation de l'établissement. */
async function representantsDe(tx: Executeur, etablissementId: string): Promise<string[]> {
  const l = await tx<{ id: string }[]>`
    select distinct r.compte_id as id
    from etablissement e
    join representation r on r.organisation_id = e.organisation_id and r.debut <= now() and (r.fin is null or r.fin > now())
    join compte c on c.id = r.compte_id and c.actif and c.espace = 'usagers'
    where e.id = ${etablissementId}`;
  return l.map((x) => x.id);
}

// ─── Lecture (agents) ──────────────────────────────────────────────────────

export type LigneAlerte = {
  id: string;
  numero: string;
  titre: string;
  nature: NatureAlerte;
  designation: string;
  lots: string[];
  mesure: string;
  etat: EtatAlerte;
  publique: boolean | null;
  redigeeLe: Date;
  diffuseeLe: Date | null;
  leveeLe: Date | null;
  accusesAvant: string | null;
  destinataires: number;
  accuses: number;
};

type LigneBrute = {
  id: string; numero: string; titre: string; nature: NatureAlerte; designation: string; lots: string[]; mesure_libelle: string; etat: EtatAlerte;
  publique: boolean | null; redigee_le: Date; diffusee_le: Date | null; levee_le: Date | null; accuses_avant: string | null; destinataires: number; accuses: number;
};

const ligne = (x: LigneBrute): LigneAlerte => ({
  id: x.id, numero: x.numero, titre: x.titre, nature: x.nature, designation: x.designation, lots: x.lots, mesure: x.mesure_libelle, etat: x.etat,
  publique: x.publique, redigeeLe: x.redigee_le, diffuseeLe: x.diffusee_le, leveeLe: x.levee_le, accusesAvant: x.accuses_avant,
  destinataires: x.destinataires, accuses: x.accuses,
});

export async function listeAlertes(sql: Sql, compte: Compte, limite = 500): Promise<LigneAlerte[]> {
  if (!peutVoirAlertes(compte)) throw new Introuvable();
  const l = await sql<LigneBrute[]>`
    select a.id, a.numero, a.titre, a.nature, a.designation, a.lots, a.mesure_libelle, a.etat, a.publique, a.redigee_le, a.diffusee_le, a.levee_le,
           a.accuses_avant::text as accuses_avant,
           (select count(*)::int from destinataire_alerte d where d.alerte_id = a.id) as destinataires,
           (select count(*)::int from destinataire_alerte d where d.alerte_id = a.id and d.accuse_le is not null) as accuses
    from alerte_qualite a
    order by (a.etat = 'brouillon') desc, coalesce(a.diffusee_le, a.redigee_le) desc
    limit ${limite}`;
  return l.map(ligne);
}

/** Brouillons à diffuser (qui tient le droit de diffuser) : le chiffre du menu. */
export async function alertesAFaire(sql: Sql, compte: Compte): Promise<number> {
  if (!peutDiffuserAlerte(compte)) return 0;
  const [r] = await sql<{ n: number }[]>`select count(*)::int as n from alerte_qualite where etat = 'brouillon'`;
  return r?.n ?? 0;
}

export type DestinataireLu = {
  id: string;
  etablissementId: string | null;
  nom: string;
  categorie: string | null;
  lieu: string | null;
  canal: CanalAlerte;
  transmisLe: Date;
  comptesPrevenus: number;
  relances: number;
  relanceLe: Date | null;
  accuseLe: Date | null;
  accuseRecuLe: string | null;
  accuseCanal: CanalAlerte | null;
  accusePar: string | null;
  detention: Detention | null;
  quantite: number | null;
  observation: string | null;
};

export type GesteAlerteLu = { nature: string; le: Date; par: string | null; motif: string | null; details: Record<string, unknown> };

export type FicheAlerte = LigneAlerte & {
  produitId: string | null;
  produit: string | null;
  fabricant: string | null;
  description: string;
  conseil: string;
  noteInterne: string | null;
  mesureCode: string;
  origine: OrigineAlerte;
  signal: string | null;
  cas: string | null;
  precision: string | null;
  categories: string[] | null;
  departements: string[] | null;
  redigeePar: string;
  diffuseePar: string | null;
  motifLevee: string | null;
  motifAbandon: string | null;
  destinatairesLus: DestinataireLu[];
  bilan: BilanAccuses;
  gestes: GesteAlerteLu[];
  permis: GestesAlerte;
};

type LigneFiche = LigneBrute & {
  produit_id: string | null; produit: string | null; fabricant_declare: string | null; description: string; conseil: string; note_interne: string | null;
  mesure_code: string; origine: OrigineAlerte; signal: string | null; cas: string | null; precision_origine: string | null; categories: string[] | null;
  departements: string[] | null; rp_prenom: string | null; rp_nom: string | null; dp_prenom: string | null; dp_nom: string | null;
  motif_levee: string | null; motif_abandon: string | null; parametre_id: string | null; redigee_par_id: string;
};

async function chargerAlerte(sql: Executeur, numero: string, verrou = false): Promise<LigneFiche | null> {
  const [r] = await sql<LigneFiche[]>`
    select a.id, a.numero, a.titre, a.nature, a.designation, a.lots, a.mesure_libelle, a.etat, a.publique, a.redigee_le, a.diffusee_le, a.levee_le,
           a.accuses_avant::text as accuses_avant,
           (select count(*)::int from destinataire_alerte d where d.alerte_id = a.id) as destinataires,
           (select count(*)::int from destinataire_alerte d where d.alerte_id = a.id and d.accuse_le is not null) as accuses,
           a.produit_id, p.nom as produit, a.fabricant_declare, a.description, a.conseil, a.note_interne, a.mesure_code, a.origine,
           s.numero as signal, cv.numero as cas, a.precision_origine, a.categories, a.departements,
           rp.prenom as rp_prenom, rp.nom as rp_nom, dp.prenom as dp_prenom, dp.nom as dp_nom, a.motif_levee, a.motif_abandon, a.parametre_id,
           a.redigee_par as redigee_par_id
    from alerte_qualite a
    left join produit p on p.id = a.produit_id
    left join signal_vigilance s on s.id = a.signal_id
    left join cas_vigilance cv on cv.id = a.cas_id
    join compte rp on rp.id = a.redigee_par
    left join compte dp on dp.id = a.diffusee_par
    where a.numero = ${numero}
    ${verrou ? sql`for update of a` : sql``}`;
  return r ?? null;
}

async function destinatairesDe(sql: Executeur, alerteId: string): Promise<DestinataireLu[]> {
  const l = await sql<{
    id: string; etablissement_id: string | null; nom: string; categorie: string | null; lieu: string | null; canal: CanalAlerte; transmis_le: Date;
    comptes_prevenus: number; relances: number; relance_le: Date | null; accuse_le: Date | null; accuse_recu_le: string | null; accuse_canal: CanalAlerte | null;
    ap_prenom: string | null; ap_nom: string | null; ap_espace: "agents" | "usagers" | null; detention: Detention | null; quantite: number | null; observation: string | null;
  }[]>`
    select d.id, d.etablissement_id, coalesce(e.nom, d.partenaire) as nom,
           coalesce((select n.libelle from nomenclature n where n.liste = 'categorie_etablissement' and n.code = e.categorie), e.categorie) as categorie,
           nullif(concat_ws(', ', e.commune, e.departement), '') as lieu,
           d.canal, d.transmis_le, d.comptes_prevenus, d.relances, d.relance_le, d.accuse_le, d.accuse_recu_le::text as accuse_recu_le, d.accuse_canal,
           ap.prenom as ap_prenom, ap.nom as ap_nom, ap.espace as ap_espace, d.detention, d.quantite, d.observation
    from destinataire_alerte d
    left join etablissement e on e.id = d.etablissement_id
    left join compte ap on ap.id = d.accuse_par
    where d.alerte_id = ${alerteId}
    order by (d.partenaire is null), (d.accuse_le is not null), lower(coalesce(e.nom, d.partenaire))`;
  return l.map((x) => ({
    id: x.id, etablissementId: x.etablissement_id, nom: x.nom, categorie: x.categorie, lieu: x.lieu, canal: x.canal, transmisLe: x.transmis_le,
    comptesPrevenus: x.comptes_prevenus, relances: x.relances, relanceLe: x.relance_le, accuseLe: x.accuse_le, accuseRecuLe: x.accuse_recu_le,
    accuseCanal: x.accuse_canal, accusePar: x.ap_espace === "agents" ? `${nom(x.ap_prenom, x.ap_nom)} (agence)` : nom(x.ap_prenom, x.ap_nom),
    detention: x.detention, quantite: x.quantite, observation: x.observation,
  }));
}

export async function ficheAlerte(sql: Sql, compte: Compte, slug: string): Promise<FicheAlerte> {
  if (!peutVoirAlertes(compte)) throw new Introuvable();
  const numero = numeroAlerteDeSaisie(slug);
  const r = numero ? await chargerAlerte(sql, numero) : null;
  if (!r) throw new Introuvable();
  const [dest, gestes] = await Promise.all([
    destinatairesDe(sql, r.id),
    sql<{ nature: string; le: Date; motif: string | null; details: Record<string, unknown>; prenom: string | null; nom: string | null }[]>`
      select g.nature, g.le, g.motif, g.details, c.prenom, c.nom from geste_alerte g left join compte c on c.id = g.par
      where g.alerte_id = ${r.id} order by g.ordre`,
  ]);
  const bilan = bilanAccuses(
    dest.map((d) => ({ etablissement: d.etablissementId !== null, comptesPrevenus: d.comptesPrevenus, accuse: d.accuseLe !== null, detention: d.detention, quantite: d.quantite })),
  );
  return {
    ...ligne(r),
    produitId: r.produit_id,
    produit: r.produit,
    fabricant: r.fabricant_declare,
    description: r.description,
    conseil: r.conseil,
    noteInterne: r.note_interne,
    mesureCode: r.mesure_code,
    origine: r.origine,
    signal: r.signal,
    cas: r.cas,
    precision: r.precision_origine,
    categories: r.categories,
    departements: r.departements,
    redigeePar: nom(r.rp_prenom, r.rp_nom)!,
    diffuseePar: nom(r.dp_prenom, r.dp_nom),
    motifLevee: r.motif_levee,
    motifAbandon: r.motif_abandon,
    destinatairesLus: dest,
    bilan,
    gestes: gestes.map((g) => ({ nature: g.nature, le: g.le, par: nom(g.prenom, g.nom), motif: g.motif, details: g.details })),
    permis: gestesDeLAlerte({
      etat: r.etat,
      rediger: peutRedigerAlerte(compte),
      diffuser: peutDiffuserAlerte(compte),
      enAttente: bilan.destinataires - bilan.accuses,
    }),
  };
}

/** Depuis un signal : son numéro et son produit, repris dans la rédaction. */
export async function signalPourAlerte(sql: Executeur, compte: Compte, saisie: string): Promise<{ numero: string; produitId: string } | null> {
  if (!peutRedigerAlerte(compte)) return null;
  const numero = numeroSignalDeSaisie(saisie);
  const [s] = numero ? await sql<{ produit_id: string }[]>`select produit_id from signal_vigilance where numero = ${numero}` : [];
  return s && numero ? { numero, produitId: s.produit_id } : null;
}

/** Ce que la rédaction propose : mesures des réglages en vigueur. */
export async function mesuresAuChoix(sql: Executeur): Promise<{ code: string; libelle: string }[]> {
  return (await parametreDuCas(sql, null)).parametre.alertes.mesures;
}

export type OptionsDiffusion = {
  categories: { code: string; libelle: string; etablissements: number; joignables: number }[];
  /** Catégories cochées d'office (réglages). */
  parDefaut: string[];
  departements: string[];
  partenaires: string[];
};

/** Catégories d'établissements actives (avec le nombre d'établissements et ceux qui ont un compte au portail), départements, partenaires. */
export async function optionsDiffusion(sql: Executeur): Promise<OptionsDiffusion> {
  const [{ parametre }, categories, departements] = await Promise.all([
    parametreDuCas(sql, null),
    sql<{ code: string; libelle: string; etablissements: number; joignables: number }[]>`
      select n.code, n.libelle,
             (select count(*)::int from etablissement e where e.categorie = n.code and e.statut = 'actif') as etablissements,
             (select count(*)::int from etablissement e where e.categorie = n.code and e.statut = 'actif'
                and exists (select 1 from representation r join compte c on c.id = r.compte_id and c.actif
                            where r.organisation_id = e.organisation_id and r.debut <= now() and (r.fin is null or r.fin > now()))) as joignables
      from nomenclature n where n.liste = 'categorie_etablissement' and n.actif order by n.ordre, n.libelle`,
    sql<{ departement: string }[]>`select distinct departement from etablissement where statut = 'actif' and departement is not null order by departement`,
  ]);
  return {
    categories,
    parDefaut: parametre.alertes.categories.filter((c) => categories.some((x) => x.code === c)),
    departements: departements.map((x) => x.departement),
    partenaires: parametre.alertes.partenaires,
  };
}

// ─── Rédaction ─────────────────────────────────────────────────────────────

type Contenu = {
  nature: NatureAlerte; titre: string; designation: string; produitId: string | null; lots: string[]; fabricant: string | null; description: string;
  conseil: string; noteInterne: string | null; mesureCode: string; mesureLibelle: string; origine: OrigineAlerte; signalId: string | null; casId: string | null;
  precision: string | null; parametreId: string | null;
};

async function contenuDe(tx: Executeur, v: Redaction): Promise<Contenu> {
  const { id: parametreId, parametre } = await parametreDuCas(tx, null);
  const mesure = parametre.alertes.mesures.find((m) => m.code === v.mesure);
  if (!mesure) throw new ErreurMetier("Cette mesure n'est plus dans les réglages : choisissez-en une autre.");
  if (v.produit) {
    const [p] = await tx<{ id: string }[]>`select id from produit where id = ${v.produit}`;
    if (!p) throw new ErreurMetier("Ce produit n'est pas au référentiel : choisissez-le dans la liste.");
  }
  let signalId: string | null = null;
  let casId: string | null = null;
  if (v.origine === "signal") {
    const n = numeroSignalDeSaisie(v.signal ?? "");
    const [s] = n ? await tx<{ id: string }[]>`select id from signal_vigilance where numero = ${n}` : [];
    if (!s) throw new ErreurMetier("Ce signal n'existe pas : vérifiez son numéro (SIG AAAA-NN).");
    signalId = s.id;
  }
  if (v.origine === "cas") {
    const n = numeroDeSaisie(v.cas ?? "");
    const [c] = n ? await tx<{ id: string }[]>`select id from cas_vigilance where numero = ${n}` : [];
    if (!c) throw new ErreurMetier("Ce cas n'existe pas : vérifiez son numéro.");
    casId = c.id;
  }
  return {
    nature: v.nature, titre: v.titre, designation: v.designation, produitId: v.produit, lots: v.lots, fabricant: v.fabricant, description: v.description,
    conseil: v.conseil, noteInterne: v.note_interne, mesureCode: mesure.code, mesureLibelle: mesure.libelle, origine: v.origine, signalId, casId,
    precision: v.precision, parametreId,
  };
}

export async function redigerAlerte(ctx: ContexteVigilance, brut: unknown): Promise<{ numero: string }> {
  if (!peutRedigerAlerte(ctx.compte)) throw new Introuvable();
  const v = lire(schemaRedaction.safeParse(brut));
  return ctx.sql.begin(async (tx) => {
    const c = await contenuDe(tx, v);
    const annee = Number(ctx.jour.slice(0, 4));
    const [k] = await tx<{ dernier: number }[]>`
      insert into compteur_alerte (annee, dernier) values (${annee}, 1)
      on conflict (annee) do update set dernier = compteur_alerte.dernier + 1 returning dernier`;
    const numero = numeroAlerte(annee, k!.dernier);
    const [a] = await tx<{ id: string }[]>`
      insert into alerte_qualite (numero, nature, titre, designation, produit_id, lots, fabricant_declare, description, conseil, note_interne,
                                  mesure_code, mesure_libelle, origine, signal_id, cas_id, precision_origine, parametre_id, redigee_par)
      values (${numero}, ${c.nature}, ${c.titre}, ${c.designation}, ${c.produitId}, ${c.lots}, ${c.fabricant}, ${c.description}, ${c.conseil},
              ${c.noteInterne}, ${c.mesureCode}, ${c.mesureLibelle}, ${c.origine}, ${c.signalId}, ${c.casId}, ${c.precision}, ${c.parametreId}, ${ctx.compte.id})
      returning id`;
    await geste(tx, a!.id, "redaction", ctx.compte.id, null, { nature: c.nature, mesure: c.mesureCode, lots: c.lots.length });
    // Qui diffuse est prévenu qu'un brouillon l'attend.
    await prevenir(tx, await comptesAyantDroit(tx, ["vigilance.alertes.diffuser"], ctx.jour), "alerte_qualite", `${numero} à diffuser : ${c.titre}`, lienAlerte(numero), ctx.compte.id);
    await journaliser(tx, trace(numero, ctx.compte.id, ctx.adresseIp, { operation: "redaction", nature: c.nature, mesure: c.mesureCode, origine: c.origine, lots: c.lots.length }));
    return { numero };
  });
}

async function alertePour(tx: Tx, slug: string): Promise<LigneFiche> {
  const numero = numeroAlerteDeSaisie(slug);
  const r = numero ? await chargerAlerte(tx, numero, true) : null;
  if (!r) throw new Introuvable();
  return r;
}

export async function modifierAlerte(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  if (!peutRedigerAlerte(ctx.compte)) throw new Introuvable();
  const v = lire(schemaRedaction.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const r = await alertePour(tx, slug);
    if (r.etat !== "brouillon") throw new ErreurMetier("Une alerte diffusée ne se modifie pas : complétez-la ou levez-la.");
    const c = await contenuDe(tx, v);
    await tx`
      update alerte_qualite set nature = ${c.nature}, titre = ${c.titre}, designation = ${c.designation}, produit_id = ${c.produitId}, lots = ${c.lots},
             fabricant_declare = ${c.fabricant}, description = ${c.description}, conseil = ${c.conseil}, note_interne = ${c.noteInterne},
             mesure_code = ${c.mesureCode}, mesure_libelle = ${c.mesureLibelle}, origine = ${c.origine}, signal_id = ${c.signalId}, cas_id = ${c.casId},
             precision_origine = ${c.precision}, parametre_id = ${c.parametreId}
      where id = ${r.id}`;
    await geste(tx, r.id, "modification", ctx.compte.id, null, { mesure: c.mesureCode, lots: c.lots.length });
    await journaliser(tx, trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "modification" }));
  });
}

export async function abandonnerAlerte(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  if (!peutRedigerAlerte(ctx.compte)) throw new Introuvable();
  const v = lire(schemaAbandon.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const r = await alertePour(tx, slug);
    if (r.etat !== "brouillon") throw new ErreurMetier("Seul un brouillon s'abandonne ; une alerte diffusée se lève.");
    await tx`update alerte_qualite set etat = 'abandonnee', abandonnee_le = now(), abandonnee_par = ${ctx.compte.id}, motif_abandon = ${v.motif} where id = ${r.id}`;
    await geste(tx, r.id, "abandon", ctx.compte.id, v.motif);
    await journaliser(tx, trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "abandon" }));
  });
}

// ─── Diffusion ─────────────────────────────────────────────────────────────

export type BilanDiffusion = { etablissements: number; joignables: number; comptes: number; publique: boolean };

export async function diffuserAlerte(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<BilanDiffusion> {
  if (!peutDiffuserAlerte(ctx.compte)) throw new Introuvable();
  const v = lire(schemaDiffusion.safeParse(brut));
  return ctx.sql.begin(async (tx) => {
    const r = await alertePour(tx, slug);
    if (r.etat !== "brouillon") throw new ErreurMetier("Cette alerte est déjà diffusée, levée ou abandonnée.");
    const { parametre } = await parametreDuCas(tx, r.parametre_id);
    const categories = [...new Set(v.categories)];
    const departements = [...new Set(v.departements)];
    if (categories.length) {
      const connues = await tx<{ code: string }[]>`select code from nomenclature where liste = 'categorie_etablissement' and actif and code in ${tx(categories)}`;
      const inconnue = categories.find((c) => !connues.some((x) => x.code === c));
      if (inconnue) throw new ErreurMetier(`La catégorie « ${inconnue} » n'est pas une catégorie d'établissement active.`);
    }
    const etabs = categories.length
      ? await tx<{ id: string }[]>`
          select id from etablissement
          where statut = 'actif' and categorie in ${tx(categories)}
            ${departements.length ? tx`and departement in ${tx(departements)}` : tx``}
          order by id`
      : [];
    if (categories.length && !etabs.length) {
      throw new ErreurMetier("Aucun établissement actif ne correspond à ces catégories et départements : élargissez la diffusion.");
    }
    const echeance = accusesAvant(ctx.jour, parametre.alertes.accuse_jours);
    await tx`
      update alerte_qualite set etat = 'diffusee', publique = ${v.publique}, categories = ${categories}, departements = ${departements.length ? departements : null},
             diffusee_le = now(), diffusee_par = ${ctx.compte.id}, accuses_avant = ${echeance}
      where id = ${r.id}`;
    let joignables = 0;
    const comptes = new Set<string>();
    const titre = `${r.numero} · alerte qualité : ${r.titre}. Accusez réception avant le ${formatDate(echeance)}`;
    for (const e of etabs) {
      const reps = await representantsDe(tx, e.id);
      await tx`insert into destinataire_alerte (alerte_id, etablissement_id, transmis_par, canal, comptes_prevenus)
               values (${r.id}, ${e.id}, ${ctx.compte.id}, 'plateforme', ${reps.length})`;
      if (reps.length) joignables++;
      for (const c of reps) comptes.add(c);
    }
    // Un compte qui représente plusieurs établissements visés ne reçoit qu'une notification.
    await prevenir(tx, comptes, "alerte_qualite", titre, lienAlertePortail(r.numero));
    await prevenir(tx, [r.redigee_par_id], "alerte_qualite", `${r.numero} diffusée`, lienAlerte(r.numero), ctx.compte.id);
    await geste(tx, r.id, "diffusion", ctx.compte.id, null, {
      publique: v.publique, categories, ...(departements.length ? { departements } : {}), etablissements: etabs.length, joignables, comptes: comptes.size, accuses_avant: echeance,
    });
    await journaliser(tx, trace(r.numero, ctx.compte.id, ctx.adresseIp, {
      operation: "diffusion", publique: v.publique, categories, etablissements: etabs.length, joignables, comptes: comptes.size,
    }));
    return { etablissements: etabs.length, joignables, comptes: comptes.size, publique: v.publique };
  });
}

// ─── Après la diffusion ───────────────────────────────────────────────────

export async function transmettreAlerte(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  if (!peutRedigerAlerte(ctx.compte)) throw new Introuvable();
  const v = lire(schemaTransmission.safeParse(brut));
  if (v.transmis_le > ctx.jour) throw new ErreurMetier("La date de transmission ne peut pas être dans le futur.");
  await ctx.sql.begin(async (tx) => {
    const r = await alertePour(tx, slug);
    if (r.etat !== "diffusee") throw new ErreurMetier("Seule une alerte diffusée, non levée, se transmet.");
    if (r.diffusee_le && v.transmis_le < r.diffusee_le.toISOString().slice(0, 10)) {
      throw new ErreurMetier("Une alerte se transmet après sa diffusion : vérifiez la date.");
    }
    const [deja] = await tx<{ id: string }[]>`select id from destinataire_alerte where alerte_id = ${r.id} and lower(btrim(partenaire)) = lower(btrim(${v.partenaire}))`;
    if (deja) throw new ErreurMetier("Ce partenaire a déjà reçu l'alerte.");
    // Heure de midi du jour déclaré : la date seule compte.
    await tx`insert into destinataire_alerte (alerte_id, partenaire, transmis_le, transmis_par, canal)
             values (${r.id}, ${v.partenaire}, (${v.transmis_le}::date + time '12:00') at time zone 'UTC', ${ctx.compte.id}, ${v.canal})`;
    await geste(tx, r.id, "transmission", ctx.compte.id, null, { partenaire: v.partenaire, canal: v.canal, transmis_le: v.transmis_le });
    await journaliser(tx, trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "transmission", canal: v.canal }));
  });
}

/** L'agence inscrit un accusé reçu hors plateforme (établissement sans compte, partenaire). */
export async function inscrireAccuse(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  if (!peutRedigerAlerte(ctx.compte)) throw new Introuvable();
  const v = lire(schemaAccuseHorsPlateforme.safeParse(brut));
  if (v.recu_le > ctx.jour) throw new ErreurMetier("La date de réception ne peut pas être dans le futur.");
  await ctx.sql.begin(async (tx) => {
    const r = await alertePour(tx, slug);
    if (r.etat !== "diffusee") throw new ErreurMetier("Cette alerte est levée : ses accusés ne s'inscrivent plus.");
    const [d] = await tx<{ id: string; etablissement_id: string | null; partenaire: string | null; accuse_le: Date | null; transmis_le: Date }[]>`
      select id, etablissement_id, partenaire, accuse_le, transmis_le from destinataire_alerte where id = ${v.destinataire} and alerte_id = ${r.id} for update`;
    if (!d) throw new ErreurMetier("Ce destinataire n'a pas reçu cette alerte.");
    if (d.accuse_le) throw new ErreurMetier("Ce destinataire a déjà accusé réception.");
    if (v.recu_le < d.transmis_le.toISOString().slice(0, 10)) throw new ErreurMetier("Un accusé se reçoit après la transmission : vérifiez la date.");
    if (d.partenaire && v.detention) throw new ErreurMetier("La détention des lots ne se demande qu'aux établissements.");
    await tx`
      update destinataire_alerte set accuse_le = now(), accuse_par = ${ctx.compte.id}, accuse_recu_le = ${v.recu_le}, accuse_canal = ${v.canal},
             detention = ${v.detention}, quantite = ${v.quantite}, observation = ${v.observation}
      where id = ${d.id}`;
    await geste(tx, r.id, "accuse", ctx.compte.id, null, {
      destinataire: d.id, canal: v.canal, recu_le: v.recu_le, ...(v.detention ? { detention: v.detention } : {}),
    });
    await journaliser(tx, trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "accuse", hors_plateforme: true, canal: v.canal, detention: v.detention }));
  });
}

/** Relance des établissements sans accusé qui ont un compte au portail ; les autres sont à joindre hors plateforme. */
export async function relancerAlerte(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<{ relances: number; aJoindre: number }> {
  if (!peutRedigerAlerte(ctx.compte)) throw new Introuvable();
  const v = lire(schemaRelance.safeParse(brut));
  return ctx.sql.begin(async (tx) => {
    const r = await alertePour(tx, slug);
    if (r.etat !== "diffusee") throw new ErreurMetier("Cette alerte est levée : on ne relance plus.");
    const b = await relancer(tx, r, `${r.numero} · relance : accusez réception de l'alerte « ${r.titre} »`);
    if (!b.relances) {
      throw new ErreurMetier(
        b.aJoindre
          ? `Aucun établissement sans accusé n'a de compte au portail : ${pluriel(b.aJoindre, "établissement est", "établissements sont")} à joindre par téléphone ou courrier.`
          : "Tous les établissements ont accusé réception.",
      );
    }
    await geste(tx, r.id, "relance", ctx.compte.id, v.message, { etablissements: b.relances, comptes: b.comptes });
    await journaliser(tx, trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "relance", etablissements: b.relances, comptes: b.comptes }));
    return { relances: b.relances, aJoindre: b.aJoindre };
  });
}

async function relancer(tx: Tx, r: { id: string; numero: string }, titre: string): Promise<{ relances: number; comptes: number; aJoindre: number }> {
  const attente = await tx<{ id: string; etablissement_id: string }[]>`
    select id, etablissement_id from destinataire_alerte
    where alerte_id = ${r.id} and accuse_le is null and etablissement_id is not null order by id for update`;
  const comptes = new Set<string>();
  let relances = 0;
  let aJoindre = 0;
  for (const d of attente) {
    const reps = await representantsDe(tx, d.etablissement_id);
    if (!reps.length) {
      aJoindre++;
      continue;
    }
    await tx`update destinataire_alerte set relance_le = now(), relances = relances + 1 where id = ${d.id}`;
    relances++;
    for (const c of reps) comptes.add(c);
  }
  await prevenir(tx, comptes, "relance", titre, lienAlertePortail(r.numero));
  return { relances, comptes: comptes.size, aJoindre };
}

export async function completerAlerte(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  if (!peutDiffuserAlerte(ctx.compte)) throw new Introuvable();
  const v = lire(schemaComplement.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const r = await alertePour(tx, slug);
    if (r.etat !== "diffusee") throw new ErreurMetier("Seule une alerte diffusée, non levée, se complète.");
    await geste(tx, r.id, "complement", ctx.compte.id, v.texte);
    // Les destinataires qui ont un compte sont prévenus du complément.
    const etabs = await tx<{ etablissement_id: string }[]>`select etablissement_id from destinataire_alerte where alerte_id = ${r.id} and etablissement_id is not null`;
    const comptes = new Set<string>();
    for (const e of etabs) for (const c of await representantsDe(tx, e.etablissement_id)) comptes.add(c);
    await prevenir(tx, comptes, "alerte_qualite", `${r.numero} · complément à l'alerte « ${r.titre} »`, lienAlertePortail(r.numero));
    await journaliser(tx, trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "complement", comptes: comptes.size }));
  });
}

export async function leverAlerte(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  if (!peutDiffuserAlerte(ctx.compte)) throw new Introuvable();
  const v = lire(schemaLevee.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const r = await alertePour(tx, slug);
    if (r.etat !== "diffusee") throw new ErreurMetier("Seule une alerte diffusée se lève.");
    await tx`update alerte_qualite set etat = 'levee', levee_le = now(), levee_par = ${ctx.compte.id}, motif_levee = ${v.motif} where id = ${r.id}`;
    await geste(tx, r.id, "levee", ctx.compte.id, v.motif);
    const etabs = await tx<{ etablissement_id: string }[]>`select etablissement_id from destinataire_alerte where alerte_id = ${r.id} and etablissement_id is not null`;
    const comptes = new Set<string>();
    for (const e of etabs) for (const c of await representantsDe(tx, e.etablissement_id)) comptes.add(c);
    await prevenir(tx, comptes, "alerte_qualite", `${r.numero} · alerte levée : ${r.titre}`, lienAlertePortail(r.numero));
    await journaliser(tx, trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "levee", comptes: comptes.size }));
  });
}

// ─── Portail ──────────────────────────────────────────────────────────────

export type AlertePortail = {
  numero: string;
  titre: string;
  nature: NatureAlerte;
  designation: string;
  lots: string[];
  fabricant: string | null;
  description: string;
  conseil: string;
  mesure: string;
  etat: EtatAlerte;
  diffuseeLe: Date;
  leveeLe: Date | null;
  motifLevee: string | null;
  accusesAvant: string;
  complements: { le: Date; texte: string }[];
  /** Les établissements du compte visés par l'alerte, avec leur accusé. */
  etablissements: {
    id: string;
    nom: string;
    lieu: string | null;
    accuseLe: Date | null;
    accuseRecuLe: string | null;
    accusePar: string | null;
    detention: Detention | null;
    quantite: number | null;
    observation: string | null;
  }[];
};

type LignePortail = {
  id: string; numero: string; titre: string; nature: NatureAlerte; designation: string; lots: string[]; fabricant_declare: string | null; description: string;
  conseil: string; mesure_libelle: string; etat: EtatAlerte; diffusee_le: Date; levee_le: Date | null; motif_levee: string | null; accuses_avant: string;
};

/** Les alertes adressées aux établissements des organisations que le compte représente. */
async function alertesDuCompte(sql: Executeur, compteId: string, numero: string | null): Promise<AlertePortail[]> {
  const l = await sql<(LignePortail & { d_id: string; e_id: string; e_nom: string; lieu: string | null; accuse_le: Date | null; accuse_recu_le: string | null;
    ap_prenom: string | null; ap_nom: string | null; ap_espace: "agents" | "usagers" | null; detention: Detention | null; quantite: number | null; observation: string | null })[]>`
    select a.id, a.numero, a.titre, a.nature, a.designation, a.lots, a.fabricant_declare, a.description, a.conseil, a.mesure_libelle, a.etat, a.diffusee_le,
           a.levee_le, a.motif_levee, a.accuses_avant::text as accuses_avant,
           d.id as d_id, e.id as e_id, e.nom as e_nom, nullif(concat_ws(', ', e.commune, e.departement), '') as lieu,
           d.accuse_le, d.accuse_recu_le::text as accuse_recu_le, ap.prenom as ap_prenom, ap.nom as ap_nom, ap.espace as ap_espace,
           d.detention, d.quantite, d.observation
    from destinataire_alerte d
    join alerte_qualite a on a.id = d.alerte_id and a.etat in ('diffusee', 'levee')
    join etablissement e on e.id = d.etablissement_id
    left join compte ap on ap.id = d.accuse_par
    where e.organisation_id in (
            select r.organisation_id from representation r
            where r.compte_id = ${compteId} and r.debut <= now() and (r.fin is null or r.fin > now()))
      ${numero ? sql`and a.numero = ${numero}` : sql``}
    order by a.diffusee_le desc, lower(e.nom)`;
  const ids = [...new Set(l.map((x) => x.id))];
  const complements = ids.length
    ? await sql<{ alerte_id: string; le: Date; motif: string }[]>`
        select alerte_id, le, motif from geste_alerte where nature = 'complement' and alerte_id in ${sql(ids)} order by ordre`
    : [];
  const r = new Map<string, AlertePortail>();
  for (const x of l) {
    let a = r.get(x.id);
    if (!a) {
      a = {
        numero: x.numero, titre: x.titre, nature: x.nature, designation: x.designation, lots: x.lots, fabricant: x.fabricant_declare, description: x.description,
        conseil: x.conseil, mesure: x.mesure_libelle, etat: x.etat, diffuseeLe: x.diffusee_le, leveeLe: x.levee_le, motifLevee: x.motif_levee,
        accusesAvant: x.accuses_avant, complements: complements.filter((c) => c.alerte_id === x.id).map((c) => ({ le: c.le, texte: c.motif })), etablissements: [],
      };
      r.set(x.id, a);
    }
    a.etablissements.push({
      id: x.e_id, nom: x.e_nom, lieu: x.lieu, accuseLe: x.accuse_le, accuseRecuLe: x.accuse_recu_le,
      accusePar: x.ap_espace === "agents" ? "L'agence (reçu hors plateforme)" : nom(x.ap_prenom, x.ap_nom),
      detention: x.detention, quantite: x.quantite, observation: x.observation,
    });
  }
  return [...r.values()];
}

export async function alertesPortail(sql: Sql, compte: Compte): Promise<AlertePortail[]> {
  if (compte.espace !== "usagers") throw new Introuvable();
  return alertesDuCompte(sql, compte.id, null);
}

/**
 * Pour le menu du portail : le compte a-t-il reçu des alertes (pour un
 * établissement qu'il représente), et combien d'accusés attendent encore.
 */
export async function resumeAlertesPortail(sql: Sql, compte: Compte): Promise<{ acces: boolean; aFaire: number }> {
  if (compte.espace !== "usagers") return { acces: false, aFaire: 0 };
  const [r] = await sql<{ recues: number; a_faire: number }[]>`
    select count(*)::int as recues, (count(*) filter (where d.accuse_le is null and a.etat = 'diffusee'))::int as a_faire
    from destinataire_alerte d
    join alerte_qualite a on a.id = d.alerte_id and a.etat in ('diffusee', 'levee')
    join etablissement e on e.id = d.etablissement_id
    where e.organisation_id in (
      select r.organisation_id from representation r where r.compte_id = ${compte.id} and r.debut <= now() and (r.fin is null or r.fin > now()))`;
  return { acces: (r?.recues ?? 0) > 0, aFaire: r?.a_faire ?? 0 };
}

export async function alertePortail(sql: Sql, compte: Compte, slug: string): Promise<AlertePortail> {
  if (compte.espace !== "usagers") throw new Introuvable();
  const numero = numeroAlerteDeSaisie(slug);
  const [a] = numero ? await alertesDuCompte(sql, compte.id, numero) : [];
  if (!a) throw new Introuvable();
  return a;
}

/** Un établissement que le compte représente accuse réception, en disant s'il détient les lots. */
export async function accuserReception(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  if (ctx.compte.espace !== "usagers") throw new Introuvable();
  const v = lire(schemaAccusePortail.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const numero = numeroAlerteDeSaisie(slug);
    const [d] = numero
      ? await tx<{ id: string; accuse_le: Date | null; etat: EtatAlerte; numero: string; alerte_id: string; nom: string }[]>`
          select d.id, d.accuse_le, a.etat, a.numero, a.id as alerte_id, e.nom
          from destinataire_alerte d
          join alerte_qualite a on a.id = d.alerte_id
          join etablissement e on e.id = d.etablissement_id
          where a.numero = ${numero} and d.etablissement_id = ${v.etablissement}
            and e.organisation_id in (
              select r.organisation_id from representation r
              where r.compte_id = ${ctx.compte.id} and r.debut <= now() and (r.fin is null or r.fin > now()))
          for update of d`
      : [];
    if (!d) throw new Introuvable();
    if (d.etat !== "diffusee") throw new ErreurMetier("Cette alerte est levée : il n'y a plus à accuser réception.");
    if (d.accuse_le) throw new ErreurMetier("Cet établissement a déjà accusé réception.");
    await tx`
      update destinataire_alerte set accuse_le = now(), accuse_par = ${ctx.compte.id}, accuse_recu_le = ${ctx.jour}, accuse_canal = 'plateforme',
             detention = ${v.detention}, quantite = ${v.quantite}, observation = ${v.observation}
      where id = ${d.id}`;
    await geste(tx, d.alerte_id, "accuse", ctx.compte.id, null, { destinataire: d.id, canal: "plateforme", recu_le: ctx.jour, detention: v.detention });
    // Des lots détenus : l'auteur de l'alerte est prévenu (vérification du retrait).
    if (v.detention !== "aucun") {
      const [a] = await tx<{ redigee_par: string }[]>`select redigee_par from alerte_qualite where id = ${d.alerte_id}`;
      const titre = `${d.numero} · ${d.nom} détient des lots${v.quantite !== null ? ` (${v.quantite} unités)` : ""} : ${v.detention === "quarantaine" ? "mis en quarantaine" : "retournés"}`;
      await prevenir(tx, [a!.redigee_par], "alerte_qualite", titre, lienAlerte(d.numero));
    }
    await journaliser(tx, trace(d.numero, ctx.compte.id, ctx.adresseIp, { operation: "accuse", etablissement: v.etablissement, detention: v.detention }));
  });
}

// ─── Échéancier ───────────────────────────────────────────────────────────

/**
 * Accusés en retard : une fois par alerte, les établissements qui ont un
 * compte et n'ont pas accusé réception sont relancés, et l'auteur de
 * l'alerte est prévenu du nombre d'établissements sans accusé.
 */
export async function relancerAccuses(sql: Sql, jour: string): Promise<number> {
  return sql.begin(async (tx) => {
    const retards = await tx<{ id: string; numero: string; titre: string; redigee_par: string }[]>`
      update alerte_qualite set relance_auto_le = now()
      where etat = 'diffusee' and accuses_avant < ${jour} and relance_auto_le is null
        and exists (select 1 from destinataire_alerte d where d.alerte_id = alerte_qualite.id and d.accuse_le is null and d.etablissement_id is not null)
      returning id, numero, titre, redigee_par`;
    for (const r of retards) {
      const b = await relancer(tx, r, `${r.numero} · relance : accusez réception de l'alerte « ${r.titre} »`);
      const sans = b.relances + b.aJoindre;
      await prevenir(
        tx,
        [r.redigee_par],
        "relance",
        `${r.numero} : ${pluriel(sans, "établissement n'a", "établissements n'ont")} pas accusé réception${b.aJoindre ? `, dont ${b.aJoindre} à joindre hors plateforme` : ""}`,
        lienAlerte(r.numero),
      );
      await geste(tx, r.id, "relance_auto", null, null, { etablissements: b.relances, comptes: b.comptes, a_joindre: b.aJoindre });
    }
    if (retards.length) await journaliser(tx, retards.map((r) => trace(r.numero, null, null, { operation: "relance_auto" })));
    return retards.length;
  });
}

// ─── Public ───────────────────────────────────────────────────────────────

export type AlertePublique = {
  numero: string;
  nature: NatureAlerte;
  titre: string;
  designation: string;
  lots: string[];
  fabricant: string | null;
  description: string;
  conseil: string;
  mesure: string;
  diffuseeLe: Date;
  leveeLe: Date | null;
  motifLevee: string | null;
  complements: { le: Date; texte: string }[];
};

type LignePublique = {
  id: string; numero: string; nature: NatureAlerte; titre: string; designation: string; lots: string[]; fabricant_declare: string | null; description: string;
  conseil: string; mesure_libelle: string; diffusee_le: Date; levee_le: Date | null; motif_levee: string | null;
};

const publique = (x: LignePublique, complements: { alerte_id: string; le: Date; texte: string }[]): AlertePublique => ({
  numero: x.numero, nature: x.nature, titre: x.titre, designation: x.designation, lots: x.lots, fabricant: x.fabricant_declare, description: x.description,
  conseil: x.conseil, mesure: x.mesure_libelle, diffuseeLe: x.diffusee_le, leveeLe: x.levee_le, motifLevee: x.motif_levee,
  complements: complements.filter((c) => c.alerte_id === x.id).map((c) => ({ le: c.le, texte: c.texte })),
});

/** Alertes publiées (vue alertes_publiques), les plus récentes d'abord ; recherche sur le produit, les lots, le numéro. */
export async function alertesPubliques(sql: Sql, q: string | undefined, levees: boolean, limite = 100): Promise<AlertePublique[]> {
  const motif = q ? `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const l = await sql<LignePublique[]>`
    select id, numero, nature, titre, designation, lots, fabricant_declare, description, conseil, mesure_libelle, diffusee_le, levee_le, motif_levee
    from alertes_publiques
    where ${levees ? sql`true` : sql`levee_le is null`}
      ${motif ? sql`and (lower(unaccent(titre || ' ' || designation || ' ' || numero || ' ' || array_to_string(lots, ' '))) like unaccent(${motif}))` : sql``}
    order by diffusee_le desc limit ${limite}`;
  const ids = l.map((x) => x.id);
  const c = ids.length ? await sql<{ alerte_id: string; le: Date; texte: string }[]>`select alerte_id, le, texte from complements_alertes_publiques where alerte_id in ${sql(ids)} order by le` : [];
  return l.map((x) => publique(x, c));
}

export async function alertePublique(sql: Sql, slug: string): Promise<AlertePublique> {
  const numero = numeroAlerteDeSaisie(slug);
  const [x] = numero
    ? await sql<LignePublique[]>`
        select id, numero, nature, titre, designation, lots, fabricant_declare, description, conseil, mesure_libelle, diffusee_le, levee_le, motif_levee
        from alertes_publiques where numero = ${numero}`
    : [];
  if (!x) throw new Introuvable();
  const c = await sql<{ alerte_id: string; le: Date; texte: string }[]>`select alerte_id, le, texte from complements_alertes_publiques where alerte_id = ${x.id} order by le`;
  return publique(x, c);
}
