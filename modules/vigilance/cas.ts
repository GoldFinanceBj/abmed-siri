import "server-only";
import { createHash } from "node:crypto";
import type postgres from "postgres";
import { peutEvaluerCas, peutSaisirCas, peutTrierCas, peutVoirDeclarant, peutVoirVigilance, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser, type Evenement } from "@/lib/journal";
import { codeVerification, normaliserCode } from "@/modules/documents/gabarit";
import { representationsDuCompte } from "@/modules/homologation/depot";
import { comptesAyantDroit } from "@/modules/inspection/mesures";
import {
  ajouterJours,
  contenuDeLaDeclaration,
  controlerContenu,
  controlerEvaluation,
  criteresMinimaux,
  estGrave,
  memeContenu,
  numeroDeSaisie,
  resumeCas,
  ressemblance,
  schemaContenu,
  schemaDeclarationPortail,
  schemaDeclarationPublique,
  schemaDemandeComplement,
  schemaEvaluation,
  schemaSaisieAgent,
  schemaTri,
  slugCas,
  type CanalCas,
  type Contenu,
  type Declarant,
  type EtatCas,
  type NatureCas,
} from "@/modules/vigilance/cas-regles";
import { empecheClore, type Attente } from "@/modules/vigilance/comites-regles";
import { parametreDuCas } from "@/modules/vigilance/parametrage";
import type { Parametre } from "@/modules/vigilance/regles";

// Cas de vigilance (migration 0030, VIG-01 à VIG-04) : un guichet unique —
// formulaire public sans compte, portail du titulaire, saisie par un agent —
// puis le tri (validité, doublons, information demandée), l'évaluation
// (codage, gravité, imputabilité, avis) et la clôture ; une information
// nouvelle s'ajoute en version et rouvre un cas clos. L'échéancier prévient
// les trieurs d'un délai dépassé. Ni le journal ni les notifications ne
// reprennent les coordonnées du déclarant ni le contenu de la déclaration.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export type ContexteVigilance = { sql: Sql; compte: Compte; jour: string; adresseIp?: string | null };

/** Au-delà, une même adresse attend une heure avant d'envoyer une autre déclaration (formulaire public). */
export const DECLARATIONS_PAR_HEURE = 5;

const empreinte = (code: string) => createHash("sha256").update(code).digest();
export const lienCas = (numero: string) => `/vigilance/cas/${slugCas(numero)}`;

function lire<T>(r: { success: true; data: T } | { success: false; error: { issues: { message: string }[] } }): T {
  if (!r.success) throw new ErreurMetier(r.error.issues[0]?.message ?? "Saisie incomplète.");
  return r.data;
}

async function prevenir(tx: Executeur, comptes: Iterable<string>, numero: string, titre: string) {
  for (const c of new Set(comptes)) {
    await tx`insert into notification (compte_id, type, titre, lien) values (${c}, 'vigilance', ${titre.slice(0, 300)}, ${lienCas(numero)})`;
  }
}

/** Le titulaire qui a déclaré depuis son portail est prévenu qu'une information lui est demandée (rien du contenu). */
async function prevenirDeclarant(tx: Executeur, casId: string, numero: string) {
  const [d] = await tx<{ declare_par: string | null }[]>`select declare_par from cas_vigilance where id = ${casId} and canal = 'portail'`;
  if (!d?.declare_par) return;
  await tx`
    insert into notification (compte_id, type, titre, lien)
    values (${d.declare_par}, 'vigilance', ${`Déclaration ${numero} : l'agence vous demande une information complémentaire`}, ${`/mon-espace/vigilance/${slugCas(numero)}`})`;
}

const trace = (numero: string, compteId: string | null, adresseIp: string | null | undefined, details: Record<string, unknown>): Evenement => ({
  action: "vigilance",
  compteId,
  adresseIp: adresseIp ?? null,
  entite: "cas_vigilance",
  entiteId: numero,
  details,
});

async function geste(tx: Tx, casId: string, nature: string, par: string | null, motif: string | null, details: Record<string, unknown> = {}) {
  await tx`insert into geste_cas (cas_id, nature, par, motif, details) values (${casId}, ${nature}, ${par}, ${motif}, ${tx.json(details as postgres.JSONValue)})`;
}

const trieurs = (tx: Executeur, jour: string) => comptesAyantDroit(tx, ["vigilance.trier"], jour);

// ─── Réception ─────────────────────────────────────────────────────────────

type Reception = {
  canal: CanalCas;
  declarant: Declarant;
  nature: NatureCas;
  contenu: Contenu;
  declarant_nom: string | null;
  declarant_contact: string | null;
  organisation_id: string | null;
  declare_par: string | null;
  saisi_par: string | null;
};

async function controlerAutorisations(sql: Executeur, c: Contenu): Promise<void> {
  const ids = [...new Set(c.produits.map((p) => p.autorisation_id).filter((x): x is string => x !== null))];
  if (!ids.length) return;
  const [n] = await sql<{ n: number }[]>`select count(*)::int as n from autorisation where id in ${sql(ids)}`;
  if ((n?.n ?? 0) !== ids.length) throw new ErreurMetier("Un médicament choisi n'est plus au référentiel : choisissez-le de nouveau.");
}

/** Numérote et inscrit une déclaration ; prévient les trieurs. */
async function recevoir(tx: Tx, r: Reception, o: { code: string | null; jour: string; adresseIp?: string | null }): Promise<{ id: string; numero: string }> {
  const annee = Number(o.jour.slice(0, 4));
  const [cpt] = await tx<{ dernier: number }[]>`
    insert into compteur_cas_vigilance (annee, dernier) values (${annee}, 1)
    on conflict (annee) do update set dernier = compteur_cas_vigilance.dernier + 1
    returning dernier`;
  const numero = `VIG ${annee}-${String(cpt!.dernier).padStart(4, "0")}`;
  const p = await parametreDuCas(tx, null);
  const grave = estGrave(r.contenu);
  const [c] = await tx<{ id: string; trier_avant: Date }[]>`
    insert into cas_vigilance (numero, canal, declarant, nature, organisation_id, declare_par, saisi_par, code_suivi,
                               declarant_nom, declarant_contact, parametre_id, grave_declare, trier_avant)
    values (${numero}, ${r.canal}, ${r.declarant}, ${r.nature}, ${r.organisation_id}, ${r.declare_par}, ${r.saisi_par},
            ${o.code ? empreinte(o.code) : null}, ${r.declarant_nom}, ${r.declarant_contact}, ${p.id}, ${grave},
            now() + make_interval(days => ${p.parametre.delais.tri_jours}))
    returning id, trier_avant`;
  await tx`
    insert into cas_version (cas_id, numero, origine, contenu, saisi_par)
    values (${c!.id}, 1, ${r.canal === "e2b" ? "e2b" : "declaration"}, ${tx.json(r.contenu as postgres.JSONValue)}, ${r.saisi_par ?? r.declare_par})`;
  await geste(tx, c!.id, "recu", r.saisi_par ?? r.declare_par, null, { canal: r.canal });
  const auteur = r.saisi_par ?? r.declare_par;
  await prevenir(
    tx,
    (await trieurs(tx, o.jour)).filter((x) => x !== auteur),
    numero,
    `Nouveau cas ${numero}${grave ? " (grave selon le déclarant)" : ""} : à trier sous ${p.parametre.delais.tri_jours} j`,
  );
  await journaliser(
    tx,
    trace(numero, auteur, o.adresseIp, {
      operation: "recu", canal: r.canal, declarant: r.declarant, nature: r.nature, grave_declare: grave, trier_avant: c!.trier_avant.toISOString(),
    }),
  );
  return { id: c!.id, numero };
}

/**
 * Le formulaire public : sans compte. Rend le numéro et le code de suivi,
 * montrés une fois au déclarant (seule l'empreinte du code est gardée).
 */
export async function deposerDeclarationPublique(sql: Sql, brut: unknown, o: { jour: string; adresseIp?: string | null }): Promise<{ numero: string; code: string }> {
  const v = lire(schemaDeclarationPublique.safeParse(brut));
  const contenu = contenuDeLaDeclaration(v);
  const erreur = controlerContenu(contenu, o.jour);
  if (erreur) throw new ErreurMetier(erreur);
  if (o.adresseIp) {
    const [n] = await sql<{ n: number }[]>`
      select count(*)::int as n from evenement
      where action = 'vigilance' and adresse_ip = ${o.adresseIp}::inet and compte_id is null
        and survenu_le > now() - interval '1 hour' and details->>'operation' = 'recu'`;
    if ((n?.n ?? 0) >= DECLARATIONS_PAR_HEURE) {
      throw new ErreurMetier("Plusieurs déclarations viennent d'être envoyées depuis cette connexion : réessayez dans une heure, ou appelez l'agence.");
    }
  }
  const code = codeVerification();
  const { numero } = await sql.begin((tx) =>
    recevoir(
      tx,
      {
        canal: "formulaire", declarant: v.declarant, nature: v.nature, contenu,
        declarant_nom: v.declarant_nom, declarant_contact: v.declarant_contact, organisation_id: null, declare_par: null, saisi_par: null,
      },
      { code, jour: o.jour, adresseIp: o.adresseIp },
    ),
  );
  return { numero, code };
}

/** Une déclaration reçue par courrier, courriel, téléphone, à l'accueil ou sur fiche, saisie par un agent. */
export async function enregistrerCas(ctx: ContexteVigilance, brut: unknown): Promise<{ numero: string }> {
  if (!peutSaisirCas(ctx.compte)) throw new Introuvable();
  const v = lire(schemaSaisieAgent.safeParse(brut));
  const erreur = controlerContenu(v.contenu, ctx.jour);
  if (erreur) throw new ErreurMetier(erreur);
  await controlerAutorisations(ctx.sql, v.contenu);
  const { numero } = await ctx.sql.begin((tx) =>
    recevoir(tx, { ...v, organisation_id: null, declare_par: null, saisi_par: ctx.compte.id }, { code: null, jour: ctx.jour, adresseIp: ctx.adresseIp }),
  );
  return { numero };
}

/** Le titulaire déclare depuis son portail, au nom d'une organisation qu'il représente. */
export async function declarerDepuisPortail(ctx: ContexteVigilance, organisationId: string, brut: unknown): Promise<{ numero: string }> {
  if (ctx.compte.espace !== "usagers") throw new Introuvable();
  const rep = (await representationsDuCompte(ctx.sql, ctx.compte.id)).find((r) => r.organisation_id === organisationId);
  if (!rep) throw new Introuvable();
  const v = lire(schemaDeclarationPortail.safeParse(brut));
  const erreur = controlerContenu(v.contenu, ctx.jour);
  if (erreur) throw new ErreurMetier(erreur);
  await controlerAutorisations(ctx.sql, v.contenu);
  const { numero } = await ctx.sql.begin((tx) =>
    recevoir(
      tx,
      {
        canal: "portail", declarant: "titulaire", nature: v.nature, contenu: v.contenu,
        declarant_nom: null, declarant_contact: null, organisation_id: organisationId, declare_par: ctx.compte.id, saisi_par: null,
      },
      { code: null, jour: ctx.jour, adresseIp: ctx.adresseIp },
    ),
  );
  return { numero };
}

/** Page de suivi du déclarant : l'état en clair, rien de l'évaluation. Null si le numéro et le code ne vont pas ensemble. */
export async function suiviCas(sql: Sql, numeroSaisi: string, codeSaisi: string): Promise<{ numero: string; recuLe: Date; etat: EtatCas } | null> {
  const numero = numeroDeSaisie(numeroSaisi);
  const code = normaliserCode(codeSaisi);
  if (!numero || !code) return null;
  const [c] = await sql<{ numero: string; recu_le: Date; etat: EtatCas }[]>`
    select numero, recu_le, etat from cas_vigilance where numero = ${numero} and code_suivi = ${empreinte(code)}`;
  return c ? { numero: c.numero, recuLe: c.recu_le, etat: c.etat } : null;
}

// ─── Lecture ───────────────────────────────────────────────────────────────

export type LigneCas = {
  id: string;
  numero: string;
  recuLe: Date;
  canal: CanalCas;
  declarant: Declarant;
  nature: NatureCas;
  etat: EtatCas;
  grave: boolean | null;
  graveDeclare: boolean;
  trierAvant: Date;
  evaluerAvant: Date | null;
  complementAvant: string | null;
  evaluateurId: string | null;
  evaluateur: string | null;
  versions: number;
  produit: string;
  effet: string;
  imputabilite: string | null;
  /** Ce que le cas attend hors de son évaluation : investigation, instance (0031). */
  attente: Attente;
  /** Dernière classification arrêtée par une instance. */
  avisComite: string | null;
};

type LigneBrute = {
  id: string; numero: string; recu_le: Date; canal: CanalCas; declarant: Declarant; nature: NatureCas; etat: EtatCas;
  grave: boolean | null; grave_declare: boolean; trier_avant: Date; evaluer_avant: Date | null; complement_avant: string | null;
  evaluateur_id: string | null; evaluateur: string | null; versions: number; contenu: Contenu; imputabilite: string | null;
  investigation: boolean; saisine: "saisine" | "inscrit" | null; avis_comite: string | null;
};

const SELECTION = (sql: Executeur) => sql`
  c.id, c.numero, c.recu_le, c.canal, c.declarant, c.nature, c.etat, c.grave, c.grave_declare, c.trier_avant, c.evaluer_avant,
  c.complement_avant::text as complement_avant, c.evaluateur_id,
  nullif(concat_ws(' ', ev.prenom, ev.nom), '') as evaluateur,
  v.numero as versions, v.contenu,
  (select e.imputabilite->0->>'categorie' from evaluation_cas e where e.cas_id = c.id order by e.le desc limit 1) as imputabilite,
  exists (select 1 from investigation_mapi i where i.cas_id = c.id and i.rendue_le is null and i.annulee_le is null) as investigation,
  (select case when exists (select 1 from point_vigilance p where p.saisine_id = sc.id and p.retire_le is null and p.traite_le is null) then 'inscrit' else 'saisine' end
     from saisine_comite sc where sc.cas_id = c.id and sc.avis_le is null and sc.retiree_le is null) as saisine,
  (select p.classification_libelle from saisine_comite sc join point_vigilance p on p.id = sc.point_id
     where sc.cas_id = c.id order by sc.avis_le desc limit 1) as avis_comite`;

const DERNIERE_VERSION = (sql: Executeur) => sql`
  join lateral (select numero, contenu from cas_version where cas_id = c.id order by numero desc limit 1) v on true
  left join compte ev on ev.id = c.evaluateur_id`;

function ligne(x: LigneBrute, p: Parametre | null): LigneCas {
  const r = resumeCas(x.contenu);
  const imput = x.imputabilite && p ? (p.imputabilite.categories.find((k) => k.code === x.imputabilite)?.libelle ?? x.imputabilite) : x.imputabilite;
  return {
    id: x.id, numero: x.numero, recuLe: x.recu_le, canal: x.canal, declarant: x.declarant, nature: x.nature, etat: x.etat,
    grave: x.grave, graveDeclare: x.grave_declare, trierAvant: x.trier_avant, evaluerAvant: x.evaluer_avant,
    complementAvant: x.complement_avant, evaluateurId: x.evaluateur_id, evaluateur: x.evaluateur, versions: x.versions,
    produit: r.produit, effet: r.effet, imputabilite: imput,
    attente: x.investigation ? "investigation" : x.saisine, avisComite: x.avis_comite,
  };
}

/** Les cas, les plus récents d'abord ; les états finaux au-delà d'un an ne sont pas listés. */
export async function listeCas(sql: Sql, compte: Compte, limite = 500): Promise<LigneCas[]> {
  if (!peutVoirVigilance(compte)) throw new Introuvable();
  const l = await sql<LigneBrute[]>`
    select ${SELECTION(sql)} from cas_vigilance c ${DERNIERE_VERSION(sql)}
    where c.etat not in ('clos', 'non_retenu', 'fusionne') or c.recu_le > now() - interval '1 year'
    order by c.recu_le desc limit ${limite}`;
  const p = (await parametreDuCas(sql, null)).parametre;
  return l.map((x) => ligne(x, p));
}

/** Le nombre du menu : les cas à trier pour qui trie, sinon ceux que le compte a à évaluer. */
export async function casAFaire(sql: Sql, compte: Compte): Promise<number> {
  if (!peutVoirVigilance(compte)) return 0;
  const [n] = peutTrierCas(compte)
    ? await sql<{ n: number }[]>`select count(*)::int as n from cas_vigilance where etat = 'a_trier'`
    : await sql<{ n: number }[]>`select count(*)::int as n from cas_vigilance where etat = 'evaluation' and evaluateur_id = ${compte.id}`;
  const [i] = await sql<{ n: number }[]>`
    select count(*)::int as n from investigation_mapi where enqueteur_id = ${compte.id} and rendue_le is null and annulee_le is null`;
  return n!.n + i!.n;
}

/** Compteurs de la liste : à trier, graves à évaluer, information demandée, MAPI ouvertes. */
export async function compteursCas(sql: Sql): Promise<{ aTrier: number; gravesAEvaluer: number; complement: number; mapi: number; ceMois: number }> {
  const [n] = await sql<{ a_trier: number; graves: number; complement: number; mapi: number; ce_mois: number }[]>`
    select count(*) filter (where etat = 'a_trier')::int as a_trier,
           count(*) filter (where etat = 'evaluation' and grave)::int as graves,
           count(*) filter (where etat = 'complement')::int as complement,
           count(*) filter (where nature = 'mapi' and etat in ('a_trier', 'complement', 'evaluation'))::int as mapi,
           count(*) filter (where recu_le >= date_trunc('month', now()))::int as ce_mois
    from cas_vigilance`;
  return { aTrier: n!.a_trier, gravesAEvaluer: n!.graves, complement: n!.complement, mapi: n!.mapi, ceMois: n!.ce_mois };
}

export type VersionCas = { numero: number; recuLe: Date; origine: string; contenu: Contenu; saisiPar: string | null };
export type EvaluationLue = {
  id: string; version: number; le: Date; par: string; grave: boolean; criteres: string[];
  codage: { effet: number; terme: string; code: string | null }[];
  imputabilite: { produit: number; effet: number; categorie: string }[];
  methode: string; avis: string;
};
export type GesteLu = { nature: string; le: Date; par: string | null; motif: string | null; details: Record<string, unknown>; /** L'évaluateur désigné, nommé. */ cible: string | null };
export type CasProche = { numero: string; recuLe: Date; etat: EtatCas; raisons: string[] };

export type FicheCas = LigneCas & {
  organisation: string | null;
  validele: Date | null;
  closLe: Date | null;
  doublonDe: string | null;
  fusionnes: string[];
  /** Coordonnées du déclarant : seulement pour qui trie ou évalue. */
  contact: { nom: string | null; contact: string | null } | null;
  versionsLues: VersionCas[];
  evaluations: EvaluationLue[];
  gestes: GesteLu[];
  criteres: ReturnType<typeof criteresMinimaux>;
  proches: CasProche[];
  parametre: Parametre;
  droits: { trier: boolean; evaluer: boolean; saisir: boolean; prendre: boolean };
};

const ETATS_OUVERTS: readonly EtatCas[] = ["a_trier", "complement", "evaluation"];

async function casDuSlug(sql: Executeur, slug: string): Promise<LigneBrute & { valide_le: Date | null; clos_le: Date | null; doublon_de: string | null; parametre_id: string | null; organisation: string | null; declarant_nom: string | null; declarant_contact: string | null }> {
  const numero = numeroDeSaisie(slug);
  if (!numero) throw new Introuvable();
  const [c] = await sql<(LigneBrute & { valide_le: Date | null; clos_le: Date | null; doublon_de: string | null; parametre_id: string | null; organisation: string | null; declarant_nom: string | null; declarant_contact: string | null })[]>`
    select ${SELECTION(sql)}, c.valide_le, c.clos_le, d.numero as doublon_de, c.parametre_id,
           coalesce(o.sigle, o.raison_sociale) as organisation, c.declarant_nom, c.declarant_contact
    from cas_vigilance c ${DERNIERE_VERSION(sql)}
    left join cas_vigilance d on d.id = c.doublon_de
    left join organisation o on o.id = c.organisation_id
    where c.numero = ${numero}`;
  if (!c) throw new Introuvable();
  return c;
}

/** Les cas qui ressemblent à celui-ci (même produit suspect, et dates proches ou même patient), reçus à moins d'un an. */
async function casProches(sql: Executeur, id: string, contenu: Contenu, p: Parametre): Promise<CasProche[]> {
  const l = await sql<{ numero: string; recu_le: Date; etat: EtatCas; contenu: Contenu }[]>`
    select c.numero, c.recu_le, c.etat, v.contenu
    from cas_vigilance c
    join lateral (select contenu from cas_version where cas_id = c.id order by numero desc limit 1) v on true
    where c.id <> ${id} and c.etat <> 'fusionne' and c.recu_le > now() - interval '1 year'
    order by c.recu_le desc limit 2000`;
  return l
    .map((x) => ({ numero: x.numero, recuLe: x.recu_le, etat: x.etat, raisons: ressemblance(contenu, x.contenu, p.doublons.fenetre_jours) }))
    .filter((x) => x.raisons.length)
    .slice(0, 10);
}

export async function ficheCas(sql: Sql, compte: Compte, slug: string): Promise<FicheCas> {
  if (!peutVoirVigilance(compte)) throw new Introuvable();
  const c = await casDuSlug(sql, slug);
  const { parametre } = await parametreDuCas(sql, c.parametre_id);
  const versions = await sql<{ numero: number; recu_le: Date; origine: string; contenu: unknown; saisi_par: string | null }[]>`
    select v.numero, v.recu_le, v.origine, v.contenu, nullif(concat_ws(' ', s.prenom, s.nom), '') as saisi_par
    from cas_version v left join compte s on s.id = v.saisi_par where v.cas_id = ${c.id} order by v.numero`;
  const evaluations = await sql<(Omit<EvaluationLue, "version" | "par"> & { version_numero: number; par: string })[]>`
    select e.id, e.version_numero, e.le, concat_ws(' ', p.prenom, p.nom) as par, e.grave, e.criteres, e.codage, e.imputabilite, e.methode, e.avis
    from evaluation_cas e join compte p on p.id = e.par where e.cas_id = ${c.id} order by e.le desc`;
  const gestes = await sql<GesteLu[]>`
    select g.nature, g.le, nullif(concat_ws(' ', p.prenom, p.nom), '') as par, g.motif, g.details,
           nullif(concat_ws(' ', d.prenom, d.nom), '') as cible
    from geste_cas g left join compte p on p.id = g.par left join compte d on d.id::text = g.details->>'evaluateur'
    where g.cas_id = ${c.id} order by g.ordre`;
  const fusionnes = (await sql<{ numero: string }[]>`select numero from cas_vigilance where doublon_de = ${c.id} order by numero`).map((x) => x.numero);
  const contenu = schemaContenu.parse(c.contenu);
  const ouvert = ETATS_OUVERTS.includes(c.etat);
  return {
    ...ligne(c, parametre),
    organisation: c.organisation,
    validele: c.valide_le,
    closLe: c.clos_le,
    doublonDe: c.doublon_de,
    fusionnes,
    contact: peutVoirDeclarant(compte) ? { nom: c.declarant_nom, contact: c.declarant_contact } : null,
    versionsLues: versions.map((v) => ({ numero: v.numero, recuLe: v.recu_le, origine: v.origine, contenu: schemaContenu.parse(v.contenu), saisiPar: v.saisi_par })),
    evaluations: evaluations.map(({ version_numero, ...e }) => ({ ...e, version: version_numero })),
    gestes,
    criteres: criteresMinimaux(contenu, { declarant: c.declarant, canal: c.canal, contact: Boolean(c.declarant_contact) }),
    proches: c.etat === "a_trier" || c.etat === "complement" ? await casProches(sql, c.id, contenu, parametre) : [],
    parametre,
    droits: {
      trier: peutTrierCas(compte) && (c.etat === "a_trier" || c.etat === "complement"),
      evaluer: peutEvaluerCas(compte, c.evaluateur_id) && c.etat === "evaluation",
      saisir: peutSaisirCas(compte) && !["non_retenu", "fusionne"].includes(c.etat),
      prendre: c.evaluateur_id === null && ouvert && peutEvaluerCas(compte, null),
    },
  };
}

/** Les médicaments du référentiel (AMM), pour rattacher un produit déclaré ; « nom · numéro ». */
export async function medicamentsAuChoix(sql: Executeur, organisations?: string[]): Promise<{ id: string; libelle: string }[]> {
  if (organisations && !organisations.length) return [];
  return sql<{ id: string; libelle: string }[]>`
    select a.id, p.nom || ' · ' || a.numero as libelle
    from autorisation a join produit p on p.id = a.produit_id
    where a.type = 'amm' ${organisations ? sql`and a.organisation_id in ${sql(organisations)}` : sql``}
    order by lower(p.nom), a.numero limit 5000`;
}

/** Évaluateurs qu'un trieur peut désigner. */
export async function evaluateursAuChoix(sql: Sql, jour: string): Promise<{ id: string; nom: string }[]> {
  const ids = await comptesAyantDroit(sql, ["vigilance.evaluer"], jour);
  if (!ids.length) return [];
  return sql<{ id: string; nom: string }[]>`
    select id, concat_ws(' ', prenom, nom) as nom from compte where id in ${sql(ids)} order by nom, prenom`;
}

// ─── Gestes ────────────────────────────────────────────────────────────────

type Verrou = { id: string; numero: string; etat: EtatCas; evaluateur_id: string | null; valide_le: Date | null; grave: boolean | null; parametre_id: string | null; nature: NatureCas };

async function verrouiller(tx: Tx, slug: string): Promise<Verrou> {
  const numero = numeroDeSaisie(slug);
  if (!numero) throw new Introuvable();
  const [c] = await tx<Verrou[]>`
    select id, numero, etat, evaluateur_id, valide_le, grave, parametre_id, nature from cas_vigilance where numero = ${numero} for update`;
  if (!c) throw new Introuvable();
  return c;
}

const FINAL = "Ce cas est fusionné ou non retenu : il ne change plus.";

async function controlerEvaluateur(tx: Executeur, id: string, jour: string): Promise<void> {
  if (!(await comptesAyantDroit(tx, ["vigilance.evaluer"], jour)).includes(id)) {
    throw new ErreurMetier("Ce compte n'évalue pas les cas de vigilance : choisissez un évaluateur de la liste.");
  }
}

/** Le trieur désigne (ou change) l'évaluateur d'un cas ouvert. */
export async function designerEvaluateur(ctx: ContexteVigilance, slug: string, brut: { evaluateur?: unknown }): Promise<void> {
  if (!peutTrierCas(ctx.compte)) throw new Introuvable();
  const evaluateur = typeof brut.evaluateur === "string" ? brut.evaluateur : "";
  if (!/^[0-9a-f-]{36}$/.test(evaluateur)) throw new ErreurMetier("Choisissez l'évaluateur.");
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    if (!ETATS_OUVERTS.includes(c.etat)) throw new ErreurMetier("Ce cas n'est plus ouvert : l'évaluateur ne change plus.");
    await controlerEvaluateur(tx, evaluateur, ctx.jour);
    if (c.evaluateur_id === evaluateur) return;
    await tx`update cas_vigilance set evaluateur_id = ${evaluateur} where id = ${c.id}`;
    await geste(tx, c.id, "designation", ctx.compte.id, null, { evaluateur });
    if (evaluateur !== ctx.compte.id) await prevenir(tx, [evaluateur], c.numero, `Cas ${c.numero} : vous en êtes l'évaluateur`);
    await journaliser(tx, trace(c.numero, ctx.compte.id, ctx.adresseIp, { operation: "designation", evaluateur }));
  });
}

/** Un évaluateur prend un cas que personne n'évalue encore. */
export async function prendreCas(ctx: ContexteVigilance, slug: string): Promise<void> {
  if (!peutEvaluerCas(ctx.compte, null)) throw new Introuvable();
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    if (!ETATS_OUVERTS.includes(c.etat)) throw new ErreurMetier("Ce cas n'est plus ouvert.");
    if (c.evaluateur_id) throw new ErreurMetier("Un évaluateur est déjà désigné : rechargez la page.");
    await tx`update cas_vigilance set evaluateur_id = ${ctx.compte.id} where id = ${c.id}`;
    await geste(tx, c.id, "designation", ctx.compte.id, null, { evaluateur: ctx.compte.id, pris: true });
    await journaliser(tx, trace(c.numero, ctx.compte.id, ctx.adresseIp, { operation: "designation", evaluateur: ctx.compte.id, pris: true }));
  });
}

/** Tri : valide (part à l'évaluation, délai selon la gravité), information demandée, ou non retenu. */
export async function trierCas(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  if (!peutTrierCas(ctx.compte)) throw new Introuvable();
  const t = lire(schemaTri.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    if (c.etat !== "a_trier" && c.etat !== "complement") throw new ErreurMetier("Ce cas est déjà trié : rechargez la page.");
    const { parametre } = await parametreDuCas(tx, c.parametre_id);
    if (t.evaluateur) await controlerEvaluateur(tx, t.evaluateur, ctx.jour);
    const evaluateur = t.evaluateur ?? c.evaluateur_id;
    if (t.decision === "valide") {
      const jours = t.grave ? parametre.delais.evaluation_grave_jours : parametre.delais.evaluation_non_grave_jours;
      const [u] = await tx<{ evaluer_avant: Date }[]>`
        update cas_vigilance
        set etat = 'evaluation', nature = ${t.nature}, valide_le = now(), grave = ${t.grave}, evaluer_avant = now() + make_interval(days => ${jours}),
            complement_avant = null, evaluateur_id = ${evaluateur}
        where id = ${c.id} returning evaluer_avant`;
      await geste(tx, c.id, "tri", ctx.compte.id, t.motif, { decision: "valide", grave: t.grave, nature: t.nature });
      if (evaluateur && evaluateur !== ctx.compte.id) {
        await prevenir(tx, [evaluateur], c.numero, `Cas ${c.numero}${t.grave ? " grave" : ""} à évaluer sous ${jours} j`);
      }
      await journaliser(tx, trace(c.numero, ctx.compte.id, ctx.adresseIp, {
        operation: "tri", decision: "valide", grave: t.grave, nature: t.nature, evaluateur, evaluer_avant: u!.evaluer_avant.toISOString(),
      }));
    } else if (t.decision === "complement") {
      const avant = ajouterJours(new Date(`${ctx.jour}T12:00:00Z`), parametre.delais.complement_jours).toISOString().slice(0, 10);
      await tx`update cas_vigilance set etat = 'complement', nature = ${t.nature}, complement_avant = ${avant}, evaluateur_id = ${evaluateur} where id = ${c.id}`;
      await geste(tx, c.id, "complement_demande", ctx.compte.id, t.motif, { avant, au_tri: true });
      await prevenirDeclarant(tx, c.id, c.numero);
      await journaliser(tx, trace(c.numero, ctx.compte.id, ctx.adresseIp, { operation: "tri", decision: "complement", avant }));
    } else {
      await tx`update cas_vigilance set etat = 'non_retenu', nature = ${t.nature}, complement_avant = null where id = ${c.id}`;
      await geste(tx, c.id, "tri", ctx.compte.id, t.motif, { decision: "non_retenu" });
      await journaliser(tx, trace(c.numero, ctx.compte.id, ctx.adresseIp, { operation: "tri", decision: "non_retenu" }));
    }
  });
}

/** En cours d'évaluation, l'évaluateur (ou un trieur) demande une information complémentaire. */
export async function demanderComplement(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const v = lire(schemaDemandeComplement.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    if (!peutTrierCas(ctx.compte) && !peutEvaluerCas(ctx.compte, c.evaluateur_id)) throw new Introuvable();
    if (c.etat !== "evaluation") throw new ErreurMetier("On demande une information sur un cas en cours d'évaluation ; au tri, choisissez « information demandée ».");
    const { parametre } = await parametreDuCas(tx, c.parametre_id);
    const avant = ajouterJours(new Date(`${ctx.jour}T12:00:00Z`), parametre.delais.complement_jours).toISOString().slice(0, 10);
    await tx`update cas_vigilance set etat = 'complement', complement_avant = ${avant} where id = ${c.id}`;
    await geste(tx, c.id, "complement_demande", ctx.compte.id, v.motif, { avant });
    await prevenirDeclarant(tx, c.id, c.numero);
    await journaliser(tx, trace(c.numero, ctx.compte.id, ctx.adresseIp, { operation: "complement_demande", avant }));
  });
}

/**
 * Une information nouvelle (du déclarant, recueillie par l'agence, ou reçue
 * en E2B) : une version complète de plus. Elle répond à une demande
 * d'information (retour au tri, ou à l'évaluation si le cas était valide),
 * ou rouvre un cas clos (nouveau délai d'évaluation).
 */
async function ajouterVersion(
  tx: Tx,
  c: Verrou,
  contenu: Contenu,
  origine: "complement_declarant" | "complement_agence" | "e2b",
  par: string | null,
  o: { jour: string; adresseIp?: string | null },
): Promise<number> {
  if (c.etat === "fusionne" || c.etat === "non_retenu") throw new ErreurMetier(FINAL);
  const [v] = await tx<{ numero: number }[]>`
    insert into cas_version (cas_id, numero, origine, contenu, saisi_par)
    values (${c.id}, (select max(numero) + 1 from cas_version where cas_id = ${c.id}), ${origine}, ${tx.json(contenu as postgres.JSONValue)}, ${par})
    returning numero`;
  await geste(tx, c.id, "complement_recu", par, null, { version: v!.numero, origine });
  let operation = "complement_recu";
  if (c.etat === "complement") {
    await tx`update cas_vigilance set etat = ${c.valide_le ? "evaluation" : "a_trier"}, complement_avant = null where id = ${c.id}`;
  } else if (c.etat === "clos") {
    const { parametre } = await parametreDuCas(tx, c.parametre_id);
    const jours = c.grave ? parametre.delais.evaluation_grave_jours : parametre.delais.evaluation_non_grave_jours;
    await tx`update cas_vigilance set etat = 'evaluation', clos_le = null, evaluer_avant = now() + make_interval(days => ${jours}), escalade_evaluation_le = null where id = ${c.id}`;
    await geste(tx, c.id, "reouverture", par, null, { version: v!.numero });
    operation = "reouverture";
  }
  if (c.evaluateur_id && c.evaluateur_id !== par) {
    await prevenir(tx, [c.evaluateur_id], c.numero, `Cas ${c.numero} : information nouvelle (version ${v!.numero})${operation === "reouverture" ? ", le cas est rouvert" : ""}`);
  }
  await journaliser(tx, trace(c.numero, par, o.adresseIp, { operation, version: v!.numero, origine }));
  return v!.numero;
}

// ─── Échanges E2B (0035) ───────────────────────────────────────────────────

/** Un cas reçu dans un lot E2B : inscrit comme une déclaration, saisi par l'agent qui importe. */
export function recevoirParE2B(
  tx: Tx,
  r: { declarant: Declarant; nature: NatureCas; contenu: Contenu; par: string },
  o: { jour: string; adresseIp?: string | null },
): Promise<{ id: string; numero: string }> {
  return recevoir(
    tx,
    { canal: "e2b", declarant: r.declarant, nature: r.nature, contenu: r.contenu, declarant_nom: null, declarant_contact: null, organisation_id: null, declare_par: null, saisi_par: r.par },
    { code: null, ...o },
  );
}

/**
 * Un rapport reçu sur un cas connu : une version de plus (qui répond à une
 * demande d'information ou rouvre le cas clos), sauf s'il répète la dernière.
 * Un cas fusionné ou non retenu ne reçoit plus rien.
 */
export async function completerParE2B(
  tx: Tx,
  casId: string,
  contenu: Contenu,
  par: string,
  o: { jour: string; adresseIp?: string | null },
): Promise<{ numero: string; version: number; nouvelle: boolean }> {
  const [c] = await tx<Verrou[]>`
    select id, numero, etat, evaluateur_id, valide_le, grave, parametre_id, nature from cas_vigilance where id = ${casId} for update`;
  if (!c) throw new Introuvable();
  const [v] = await tx<{ numero: number; contenu: unknown }[]>`
    select numero, contenu from cas_version where cas_id = ${c.id} order by numero desc limit 1`;
  if (memeContenu(schemaContenu.parse(v!.contenu), contenu)) return { numero: c.numero, version: v!.numero, nouvelle: false };
  return { numero: c.numero, version: await ajouterVersion(tx, c, contenu, "e2b", par, o), nouvelle: true };
}

/** Un échange E2B dans l'histoire du cas (envoi, accusé, import). */
export async function gesteE2B(tx: Tx, casId: string, par: string, details: Record<string, unknown>): Promise<void> {
  await geste(tx, casId, "e2b", par, null, details);
}

/** Un agent saisit une information recueillie (appel au déclarant, dossier médical…). */
export async function ajouterInformation(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<{ version: number }> {
  if (!peutSaisirCas(ctx.compte)) throw new Introuvable();
  const contenu = lire(schemaContenu.safeParse(brut));
  const erreur = controlerContenu(contenu, ctx.jour);
  if (erreur) throw new ErreurMetier(erreur);
  await controlerAutorisations(ctx.sql, contenu);
  const version = await ctx.sql.begin(async (tx) => ajouterVersion(tx, await verrouiller(tx, slug), contenu, "complement_agence", ctx.compte.id, ctx));
  return { version };
}

/** Le titulaire complète, depuis son portail, un cas qu'il a déclaré. */
export async function completerDepuisPortail(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<{ version: number }> {
  if (ctx.compte.espace !== "usagers") throw new Introuvable();
  const contenu = lire(schemaContenu.safeParse(brut));
  const erreur = controlerContenu(contenu, ctx.jour);
  if (erreur) throw new ErreurMetier(erreur);
  await controlerAutorisations(ctx.sql, contenu);
  const portee = await porteePortail(ctx.sql, ctx.compte.id);
  const version = await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    const [o] = await tx<{ organisation_id: string | null; declare_par: string | null; canal: CanalCas }[]>`
      select organisation_id, declare_par, canal from cas_vigilance where id = ${c.id}`;
    if (!o || !visibleAuPortail(o, portee, ctx.compte.id)) throw new Introuvable();
    return ajouterVersion(tx, c, contenu, "complement_declarant", ctx.compte.id, ctx);
  });
  return { version };
}

/** Le trieur rattache une déclaration au cas qu'elle répète : elle ne bouge plus, le cas principal le dit. */
export async function fusionnerCas(ctx: ContexteVigilance, slug: string, brut: { principal?: unknown; motif?: unknown }): Promise<void> {
  if (!peutTrierCas(ctx.compte)) throw new Introuvable();
  const principal = numeroDeSaisie(typeof brut.principal === "string" ? brut.principal : "");
  if (!principal) throw new ErreurMetier("Indiquez le numéro du cas principal (VIG AAAA-nnnn).");
  const motif = typeof brut.motif === "string" && brut.motif.trim().length >= 3 ? brut.motif.trim().slice(0, 4000) : null;
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    if (c.etat !== "a_trier" && c.etat !== "complement") throw new ErreurMetier("Seule une déclaration encore au tri se fusionne.");
    if (principal === c.numero) throw new ErreurMetier("Un cas ne se fusionne pas avec lui-même.");
    const [p] = await tx<{ id: string; etat: EtatCas; evaluateur_id: string | null }[]>`
      select id, etat, evaluateur_id from cas_vigilance where numero = ${principal} for update`;
    if (!p) throw new ErreurMetier("Cas principal introuvable : vérifiez le numéro.");
    if (p.etat === "fusionne" || p.etat === "non_retenu") throw new ErreurMetier("Le cas principal est lui-même fusionné ou non retenu : choisissez le cas qui reste.");
    await tx`update cas_vigilance set etat = 'fusionne', doublon_de = ${p.id}, complement_avant = null where id = ${c.id}`;
    await geste(tx, c.id, "fusion", ctx.compte.id, motif, { principal });
    await geste(tx, p.id, "fusion", ctx.compte.id, motif, { absorbe: c.numero });
    if (p.evaluateur_id && p.evaluateur_id !== ctx.compte.id) {
      await prevenir(tx, [p.evaluateur_id], principal, `Cas ${principal} : la déclaration ${c.numero} lui est rattachée (doublon)`);
    }
    await journaliser(tx, trace(c.numero, ctx.compte.id, ctx.adresseIp, { operation: "fusion", principal }));
  });
}

/** L'évaluation de la dernière version (revérifiée) : codage, gravité, imputabilité, avis. */
export async function evaluerCas(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const e = lire(schemaEvaluation.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    if (!peutEvaluerCas(ctx.compte, c.evaluateur_id)) throw new Introuvable();
    if (c.etat !== "evaluation") throw new ErreurMetier("Ce cas n'est pas à évaluer : rechargez la page.");
    const [v] = await tx<{ numero: number; contenu: unknown }[]>`
      select numero, contenu from cas_version where cas_id = ${c.id} order by numero desc limit 1`;
    if (v!.numero !== e.version) throw new ErreurMetier("Une information nouvelle est arrivée entre-temps : relisez la dernière version avant d'évaluer.");
    const contenu = schemaContenu.parse(v!.contenu);
    const { parametre } = await parametreDuCas(tx, c.parametre_id);
    const erreur = controlerEvaluation(e, contenu, parametre);
    if (erreur) throw new ErreurMetier(erreur);
    const grave = e.criteres.length > 0;
    await tx`
      insert into evaluation_cas (cas_id, version_numero, par, grave, criteres, codage, imputabilite, methode, avis)
      values (${c.id}, ${v!.numero}, ${ctx.compte.id}, ${grave}, ${e.criteres}::text[], ${tx.json(e.codage as postgres.JSONValue)},
              ${tx.json(e.imputabilite as postgres.JSONValue)}, ${parametre.imputabilite.methode}, ${e.avis})`;
    await tx`update cas_vigilance set grave = ${grave}, evaluateur_id = coalesce(evaluateur_id, ${ctx.compte.id}) where id = ${c.id}`;
    await geste(tx, c.id, "evaluation", ctx.compte.id, null, { version: v!.numero, grave });
    await journaliser(tx, trace(c.numero, ctx.compte.id, ctx.adresseIp, { operation: "evaluation", version: v!.numero, grave, criteres: e.criteres }));
  });
}

/** Clôture : la dernière version est évaluée. */
export async function cloreCas(ctx: ContexteVigilance, slug: string): Promise<void> {
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    if (!peutEvaluerCas(ctx.compte, c.evaluateur_id)) throw new Introuvable();
    if (c.etat !== "evaluation") throw new ErreurMetier("Ce cas n'est pas en cours d'évaluation : rechargez la page.");
    const [ok] = await tx`
      select 1 from evaluation_cas e
      where e.cas_id = ${c.id} and e.version_numero = (select max(numero) from cas_version where cas_id = ${c.id})`;
    if (!ok) throw new ErreurMetier("Évaluez la dernière version du cas avant de le clore.");
    const [a] = await tx<{ investigation: boolean; saisine: boolean }[]>`
      select exists (select 1 from investigation_mapi where cas_id = ${c.id} and rendue_le is null and annulee_le is null) as investigation,
             exists (select 1 from saisine_comite where cas_id = ${c.id} and avis_le is null and retiree_le is null) as saisine`;
    const empeche = empecheClore(a!);
    if (empeche) throw new ErreurMetier(empeche);
    await tx`update cas_vigilance set etat = 'clos', clos_le = now() where id = ${c.id}`;
    await geste(tx, c.id, "cloture", ctx.compte.id, null);
    await journaliser(tx, trace(c.numero, ctx.compte.id, ctx.adresseIp, { operation: "cloture" }));
  });
}

// ─── Portail du titulaire ──────────────────────────────────────────────────

// Le titulaire voit les déclarations qu'il a faites, et celles de ses
// collègues pour les titulaires qu'il représente sans restriction de
// produits. Il ne lit que ce que le titulaire a déclaré (première version et
// ses compléments) : ni l'évaluation, ni les informations recueillies par
// l'agence auprès d'autres sources. Une demande d'information lui est montrée.

type Portee = { entieres: Set<string>; toutes: Set<string> };

async function porteePortail(sql: Executeur, compteId: string): Promise<Portee> {
  const reps = await representationsDuCompte(sql, compteId);
  return { entieres: new Set(reps.filter((r) => !r.produits).map((r) => r.organisation_id)), toutes: new Set(reps.map((r) => r.organisation_id)) };
}

function visibleAuPortail(c: { organisation_id: string | null; declare_par: string | null; canal: CanalCas }, p: Portee, compteId: string): boolean {
  if (c.canal !== "portail" || !c.organisation_id || !p.toutes.has(c.organisation_id)) return false;
  return c.declare_par === compteId || p.entieres.has(c.organisation_id);
}

const DU_DECLARANT = ["declaration", "complement_declarant"];

export type CasDuPortail = { numero: string; recuLe: Date; etat: EtatCas; nature: NatureCas; organisation: string; produit: string; effet: string; complementAvant: string | null };

export async function casDuPortail(sql: Sql, compte: Compte): Promise<CasDuPortail[]> {
  if (compte.espace !== "usagers") throw new Introuvable();
  const p = await porteePortail(sql, compte.id);
  if (!p.toutes.size) return [];
  const l = await sql<{ numero: string; recu_le: Date; etat: EtatCas; nature: NatureCas; organisation: string; complement_avant: string | null; organisation_id: string; declare_par: string | null; canal: CanalCas; contenu: Contenu }[]>`
    select c.numero, c.recu_le, c.etat, c.nature, coalesce(o.sigle, o.raison_sociale) as organisation, c.complement_avant::text as complement_avant,
           c.organisation_id, c.declare_par, c.canal, v.contenu
    from cas_vigilance c join organisation o on o.id = c.organisation_id
    join lateral (select contenu from cas_version where cas_id = c.id and origine in ${sql(DU_DECLARANT)} order by numero desc limit 1) v on true
    where c.canal = 'portail' and c.organisation_id in ${sql([...p.toutes])}
    order by c.recu_le desc limit 500`;
  return l
    .filter((x) => visibleAuPortail(x, p, compte.id))
    .map((x) => {
      const r = resumeCas(x.contenu);
      return { numero: x.numero, recuLe: x.recu_le, etat: x.etat, nature: x.nature, organisation: x.organisation, produit: r.produit, effet: r.effet, complementAvant: x.complement_avant };
    });
}

export type FicheCasPortail = {
  numero: string;
  recuLe: Date;
  etat: EtatCas;
  nature: NatureCas;
  organisation: string;
  versions: { numero: number; recuLe: Date; origine: string; contenu: Contenu }[];
  /** La dernière demande d'information, quand le cas l'attend. */
  demande: { motif: string | null; avant: string | null } | null;
  peutCompleter: boolean;
};

export async function ficheCasPortail(sql: Sql, compte: Compte, slug: string): Promise<FicheCasPortail> {
  if (compte.espace !== "usagers") throw new Introuvable();
  const numero = numeroDeSaisie(slug);
  if (!numero) throw new Introuvable();
  const [c] = await sql<{ id: string; numero: string; recu_le: Date; etat: EtatCas; nature: NatureCas; organisation: string; organisation_id: string | null; declare_par: string | null; canal: CanalCas; complement_avant: string | null }[]>`
    select c.id, c.numero, c.recu_le, c.etat, c.nature, coalesce(o.sigle, o.raison_sociale) as organisation, c.organisation_id, c.declare_par, c.canal,
           c.complement_avant::text as complement_avant
    from cas_vigilance c join organisation o on o.id = c.organisation_id where c.numero = ${numero}`;
  if (!c || !visibleAuPortail(c, await porteePortail(sql, compte.id), compte.id)) throw new Introuvable();
  const versions = await sql<{ numero: number; recu_le: Date; origine: string; contenu: Contenu }[]>`
    select numero, recu_le, origine, contenu from cas_version where cas_id = ${c.id} and origine in ${sql(DU_DECLARANT)} order by numero`;
  let demande: FicheCasPortail["demande"] = null;
  if (c.etat === "complement") {
    const [g] = await sql<{ motif: string | null }[]>`
      select motif from geste_cas where cas_id = ${c.id} and nature = 'complement_demande' order by ordre desc limit 1`;
    demande = { motif: g?.motif ?? null, avant: c.complement_avant };
  }
  return {
    numero: c.numero, recuLe: c.recu_le, etat: c.etat, nature: c.nature, organisation: c.organisation,
    versions: versions.map((v) => ({ numero: v.numero, recuLe: v.recu_le, origine: v.origine, contenu: v.contenu })),
    demande,
    peutCompleter: c.etat !== "fusionne" && c.etat !== "non_retenu",
  };
}

/** Les organisations au nom desquelles le compte peut déclarer. */
export async function organisationsDuDeclarant(sql: Sql, compte: Compte): Promise<{ id: string; libelle: string }[]> {
  if (compte.espace !== "usagers") throw new Introuvable();
  const vues = new Map<string, string>();
  for (const r of await representationsDuCompte(sql, compte.id)) vues.set(r.organisation_id, r.organisation);
  return [...vues].map(([id, libelle]) => ({ id, libelle }));
}

// ─── Échéancier ────────────────────────────────────────────────────────────

/** Tri ou évaluation en retard : les trieurs (et l'évaluateur désigné) sont prévenus, une fois par échéance. */
export async function escaladerCas(sql: Sql, jour: string): Promise<number> {
  return sql.begin(async (tx) => {
    const tri = await tx<{ id: string; numero: string }[]>`
      update cas_vigilance set escalade_tri_le = now()
      where etat = 'a_trier' and trier_avant < now() and escalade_tri_le is null
      returning id, numero`;
    const evaluation = await tx<{ id: string; numero: string; evaluateur_id: string | null; grave: boolean }[]>`
      update cas_vigilance set escalade_evaluation_le = now()
      where etat = 'evaluation' and evaluer_avant < now() and escalade_evaluation_le is null
      returning id, numero, evaluateur_id, grave`;
    if (!tri.length && !evaluation.length) return 0;
    const t = await trieurs(tx, jour);
    for (const c of tri) {
      await prevenir(tx, t, c.numero, `Cas ${c.numero} : le délai de tri est dépassé`);
      await geste(tx, c.id, "escalade", null, null, { delai: "tri" });
      await journaliser(tx, trace(c.numero, null, null, { operation: "escalade", delai: "tri" }));
    }
    for (const c of evaluation) {
      await prevenir(tx, [...t, ...(c.evaluateur_id ? [c.evaluateur_id] : [])], c.numero, `Cas ${c.numero}${c.grave ? " grave" : ""} : le délai d'évaluation est dépassé`);
      await geste(tx, c.id, "escalade", null, null, { delai: "evaluation" });
      await journaliser(tx, trace(c.numero, null, null, { operation: "escalade", delai: "evaluation" }));
    }
    return tri.length + evaluation.length;
  });
}
