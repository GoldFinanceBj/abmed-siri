import "server-only";
import type postgres from "postgres";
import {
  peutControlerImport,
  peutDeciderImport,
  peutDemanderControleImport,
  peutEnregistrerImport,
  peutLireImport,
  peutProgrammerImport,
  peutVoirInspection,
  type Compte,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { formatDate } from "@/lib/format";
import { journaliser, type Evenement } from "@/lib/journal";
import { codeVerification } from "@/modules/documents/gabarit";
import {
  comparerImports,
  etatImport,
  IMPORTATION_DEFAUT,
  instantLocal,
  margeLot,
  numeroImportDeSaisie,
  preavisHeures,
  risqueImport,
  schemaControle,
  schemaDecisionImport,
  schemaDemandeImport,
  schemaDemandeImportInterne,
  schemaProgrammation,
  slugImport,
  type CanalImport,
  type DecisionImport,
  type DemandeImport,
  type EtatImport,
  type MotifLot,
  type PointEntree,
  type ReglageImport,
  type RisqueImport,
} from "@/modules/inspection/importations-regles";
import { comptesAyantDroit } from "@/modules/inspection/mesures";
import { parametreEnVigueur } from "@/modules/inspection/parametrage";

// Contrôle technique à l'importation (migration 0022, IP-POS-0002, étapes
// C3.1 à C3.6) : la demande de l'importateur (en ligne depuis son espace, ou
// saisie par un agent), le préavis et les marges de péremption calculés au
// dépôt, une priorité proposée par le risque ; la programmation par la
// direction de l'inspection, le contrôle sur site par l'inspecteur désigné,
// la décision (mainlevée, consignation, refoulement) notifiée à l'importateur
// et vérifiable par la douane avec son code.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export type ContexteImport = { sql: Sql; compte: Compte; jour: string; fuseau: string; adresseIp?: string | null };

const nomDe = (c: Pick<Compte, "prenom" | "nom">) => [c.prenom, c.nom].filter(Boolean).join(" ");
const lienAgents = (numero: string) => `/inspection/importations/${slugImport(numero)}`;
const lienImportateur = (numero: string) => `/mon-espace/importations/${slugImport(numero)}`;

function lire<T>(r: { success: true; data: T } | { success: false; error: { issues: { message: string }[] } }): T {
  if (!r.success) throw new ErreurMetier(r.error.issues[0]?.message ?? "Saisie incomplète.");
  return r.data;
}

async function prevenir(tx: Executeur, comptes: string[], lien: string, type: string, titre: string) {
  for (const c of new Set(comptes)) {
    await tx`insert into notification (compte_id, type, titre, lien) values (${c}, ${type}, ${titre.slice(0, 300)}, ${lien})`;
  }
}

export async function reglageImport(sql: Executeur): Promise<ReglageImport> {
  return (await parametreEnVigueur(sql))?.parametre.importation ?? IMPORTATION_DEFAUT;
}

const trace = (numero: string, compteId: string | null, adresseIp: string | null | undefined, details: Record<string, unknown>): Evenement => ({
  action: "importation",
  compteId,
  adresseIp: adresseIp ?? null,
  entite: "importation",
  entiteId: numero,
  details,
});

// ─── Dépôt (C3.1, C3.2) ────────────────────────────────────────────────────

/** Établissements qui peuvent demander un contrôle (en activité), avec leur catégorie. */
export async function importateursAuChoix(sql: Sql): Promise<{ code: string; libelle: string }[]> {
  return sql<{ code: string; libelle: string }[]>`
    select e.id as code,
           concat_ws(' · ', e.nom, coalesce(n.libelle, e.categorie), e.commune) as libelle
    from etablissement e
    left join nomenclature n on n.liste = 'categorie_etablissement' and n.code = e.categorie
    where e.statut = 'actif'
    order by lower(e.nom), e.commune`;
}

type Origine = { canal: CanalImport; demandeurId: string | null; saisiPar: string | null };

async function recevoir(ctx: ContexteImport, v: DemandeImport, o: Origine): Promise<{ numero: string; preavis: number; exige: number }> {
  const maintenant = new Date();
  const arrivee = instantLocal(v.arrivee_jour, v.arrivee_heure, ctx.fuseau);
  if (arrivee.getTime() - maintenant.getTime() > 366 * 86_400_000) {
    throw new ErreurMetier("L'arrivée prévue est à plus d'un an : vérifiez la date.");
  }
  if (maintenant.getTime() - arrivee.getTime() > 30 * 86_400_000) {
    throw new ErreurMetier("L'arrivée déclarée remonte à plus d'un mois : vérifiez la date, ou adressez-vous à l'inspection.");
  }
  return ctx.sql.begin(async (tx) => {
    const [e] = await tx<{ nom: string; statut: string; organisation_id: string | null }[]>`
      select nom, statut, organisation_id from etablissement where id = ${v.etablissement}`;
    if (!e) throw new ErreurMetier("Établissement introuvable dans le référentiel : choisissez-le de nouveau.");
    if (e.statut !== "actif") throw new ErreurMetier(`${e.nom} est ${e.statut === "suspendu" ? "suspendu" : "fermé"} : il ne peut pas importer. Adressez-vous à l'agence.`);

    // Autorisation d'importation : rattachée si le référentiel la connaît ; non valable, elle pèse sur la priorité.
    let autorisationId: string | null = null;
    let autorisationValable = true;
    if (v.autorisation_numero) {
      const [a] = await tx<{ id: string; statut: string; expire_le: string | null; etablissement_id: string | null; organisation_id: string | null }[]>`
        select id, statut, expire_le, etablissement_id, organisation_id from autorisation
        where type = 'autorisation_importation' and upper(numero) = upper(${v.autorisation_numero})`;
      if (a) {
        const titulaire = a.etablissement_id === v.etablissement || (a.etablissement_id === null && a.organisation_id !== null && a.organisation_id === e.organisation_id);
        if (!titulaire) throw new ErreurMetier(`L'autorisation d'importation ${v.autorisation_numero} n'est pas délivrée à ${e.nom} : vérifiez le numéro.`);
        autorisationId = a.id;
        autorisationValable = a.statut === "valide" && (!a.expire_le || a.expire_le >= v.arrivee_jour);
      }
    }

    const reglage = await reglageImport(tx);
    const produits = [...new Set(v.lots.map((l) => l.produit_id).filter((x): x is string => x !== null))];
    const amm = produits.length
      ? await tx<{ id: string; valable: boolean }[]>`
          select p.id, exists (select 1 from autorisation a where a.produit_id = p.id and a.type = 'amm' and a.statut = 'valide'
                                 and (a.expire_le is null or a.expire_le >= ${v.arrivee_jour})) as valable
          from produit p where p.id in ${tx(produits)}`
      : [];
    if (amm.length !== produits.length) throw new ErreurMetier("Un produit choisi n'est plus au référentiel : choisissez-le de nouveau.");
    const ammValable = new Map(amm.map((x) => [x.id, x.valable]));
    const lots = v.lots.map((l) => ({ ...l, marge: margeLot(l, v.arrivee_jour, reglage) }));

    const [ant] = await tx<{ n: number }[]>`
      select count(*)::int as n from controle_import
      where etablissement_id = ${v.etablissement} and decision in ('consignation', 'refoulement') and decide_le > now() - interval '12 months'`;
    const preavis = preavisHeures(maintenant, arrivee);
    const r = risqueImport({
      preavisRespecte: preavis >= reglage.preavis_heures,
      chaineFroid: v.chaine_froid,
      lotsAHomologuer: lots.filter((l) => l.motif === "a_homologuer").length,
      lotsHorsMarge: lots.filter((l) => !l.marge.ok).length,
      antecedents: ant?.n ?? 0,
    });
    const raisons = [...r.raisons];
    let niveau = r.niveau;
    const sansAmm = lots.filter((l) => l.motif === "homologue" && l.produit_id && !ammValable.get(l.produit_id)).length;
    if (sansAmm) raisons.unshift(`${sansAmm} lot${sansAmm > 1 ? "s" : ""} d'un produit sans AMM valable`);
    if (!autorisationValable) raisons.unshift("autorisation d'importation non valable");
    if (sansAmm || !autorisationValable) niveau = "eleve";

    const annee = Number(ctx.jour.slice(0, 4));
    const [cpt] = await tx<{ dernier: number }[]>`
      insert into compteur_controle_import (annee, dernier) values (${annee}, 1)
      on conflict (annee) do update set dernier = compteur_controle_import.dernier + 1
      returning dernier`;
    const numero = `IMP ${annee}-${String(cpt!.dernier).padStart(4, "0")}`;
    const [c] = await tx<{ id: string }[]>`
      insert into controle_import (numero, depose_le, canal, demandeur_id, saisi_par, etablissement_id, autorisation_numero, autorisation_id,
                                   provenance, point_entree, lieu_controle, arrivee_prevue, chaine_froid, temperature, observations,
                                   preavis_heures, preavis_exige_heures, reglage, risque_propose, raisons_risque)
      values (${numero}, ${maintenant}, ${o.canal}, ${o.demandeurId}, ${o.saisiPar}, ${v.etablissement}, ${v.autorisation_numero}, ${autorisationId},
              ${v.provenance}, ${v.point_entree}, ${v.lieu_controle}, ${arrivee}, ${v.chaine_froid}, ${v.chaine_froid ? v.temperature : null},
              ${v.observations}, ${preavis}, ${reglage.preavis_heures},
              ${tx.json({ marge_mois: reglage.marge_mois, fraction_numerateur: reglage.fraction_numerateur, fraction_denominateur: reglage.fraction_denominateur })},
              ${niveau}, ${raisons})
      returning id`;
    for (const [i, l] of lots.entries()) {
      await tx`
        insert into controle_import_lot (controle_id, rang, produit, produit_id, lot, peremption, motif, duree_vie_mois, quantite,
                                         marge_reste_mois, marge_min_mois, marge_ok)
        values (${c!.id}, ${i + 1}, ${l.produit}, ${l.produit_id}, ${l.lot}, ${`${l.peremption}-01`}, ${l.motif},
                ${l.duree_vie_mois}, ${l.quantite},
                ${l.marge.reste}, ${l.marge.min}, ${l.marge.ok})`;
    }
    const direction = (await comptesAyantDroit(tx, ["inspection.valider", "inspection.programmer"], ctx.jour)).filter((x) => x !== o.saisiPar);
    const hors = preavis < reglage.preavis_heures;
    await prevenir(
      tx,
      direction,
      lienAgents(numero),
      hors ? "importation_retard" : "importation",
      `Contrôle à l'importation ${numero} : arrivée le ${formatDate(v.arrivee_jour)}${hors ? `, préavis de ${Math.max(preavis, 0)} h (${reglage.preavis_heures} h exigées)` : ""}`,
    );
    await journaliser(
      tx,
      trace(numero, o.demandeurId ?? o.saisiPar, ctx.adresseIp, {
        operation: "depot",
        canal: o.canal,
        etablissement: e.nom,
        lots: lots.length,
        preavis_heures: preavis,
        priorite_proposee: niveau,
      }),
    );
    return { numero, preavis, exige: reglage.preavis_heures };
  });
}

/** L'importateur demande le contrôle depuis son espace (C3.1). */
export async function deposerDemandeImport(ctx: ContexteImport, brut: unknown): Promise<{ numero: string; preavis: number; exige: number }> {
  if (!peutDemanderControleImport(ctx.compte)) throw new Introuvable();
  const v = lire(schemaDemandeImport.safeParse(brut));
  return recevoir(ctx, v, { canal: "portail", demandeurId: ctx.compte.id, saisiPar: null });
}

/** Une demande reçue par courriel, courrier ou à l'agence, saisie par un agent (C3.2). */
export async function enregistrerDemandeImport(ctx: ContexteImport, brut: unknown): Promise<{ numero: string; preavis: number; exige: number }> {
  if (!peutEnregistrerImport(ctx.compte)) throw new Introuvable();
  const v = lire(schemaDemandeImportInterne.safeParse(brut));
  return recevoir(ctx, v, { canal: v.canal, demandeurId: null, saisiPar: ctx.compte.id });
}

// ─── Lecture ───────────────────────────────────────────────────────────────

export type LigneImport = {
  numero: string;
  slug: string;
  deposeLe: Date;
  canal: CanalImport;
  importateur: string;
  arrivee: Date;
  preavis: number;
  preavisExige: number;
  priorite: RisqueImport;
  prioriteConfirmee: boolean;
  inspecteurs: string[];
  controlePrevu: string | null;
  etat: EtatImport;
  decision: DecisionImport | null;
  lots: number;
  horsMarge: number;
};

type LigneBrute = {
  numero: string;
  depose_le: Date;
  canal: CanalImport;
  importateur: string;
  arrivee_prevue: Date;
  preavis_heures: number;
  preavis_exige_heures: number;
  risque_propose: RisqueImport;
  priorite: RisqueImport | null;
  inspecteurs: string[];
  controle_prevu: string | null;
  programme_le: Date | null;
  controle_le: Date | null;
  decide_le: Date | null;
  decision: DecisionImport | null;
  lots: number;
  hors_marge: number;
};

const ligne = (x: LigneBrute): LigneImport => ({
  numero: x.numero,
  slug: slugImport(x.numero),
  deposeLe: x.depose_le,
  canal: x.canal,
  importateur: x.importateur,
  arrivee: x.arrivee_prevue,
  preavis: x.preavis_heures,
  preavisExige: x.preavis_exige_heures,
  priorite: x.priorite ?? x.risque_propose,
  prioriteConfirmee: x.priorite !== null,
  inspecteurs: x.inspecteurs,
  controlePrevu: x.controle_prevu,
  etat: etatImport(x),
  decision: x.decision,
  lots: x.lots,
  horsMarge: x.hors_marge,
});

const choisir = (tx: Executeur) => tx`
  select c.numero, c.depose_le, c.canal, e.nom as importateur, c.arrivee_prevue, c.preavis_heures, c.preavis_exige_heures,
         c.risque_propose, c.priorite, c.controle_prevu, c.programme_le, c.controle_le, c.decide_le, c.decision,
         coalesce((select array_agg(concat_ws(' ', k.prenom, k.nom) order by i.ordre) from controle_import_inspecteur i
                   join compte k on k.id = i.compte_id where i.controle_id = c.id), '{}') as inspecteurs,
         (select count(*)::int from controle_import_lot l where l.controle_id = c.id) as lots,
         (select count(*)::int from controle_import_lot l where l.controle_id = c.id and not l.marge_ok) as hors_marge
  from controle_import c join etablissement e on e.id = c.etablissement_id`;

/** Les demandes, dans l'ordre où les traiter : par la priorité, puis l'arrivée la plus proche (et non par l'ordre de dépôt). */
export async function listeImports(sql: Sql, compte: Compte, toutes: boolean): Promise<LigneImport[]> {
  if (!peutVoirInspection(compte)) throw new Introuvable();
  const l = await sql<LigneBrute[]>`
    ${choisir(sql)}
    ${toutes ? sql`where c.depose_le > now() - interval '18 months'` : sql`where c.decide_le is null`}
    order by c.arrivee_prevue limit 500`;
  return l.map(ligne).sort(comparerImports);
}

/** Pour le compteur du menu : demandes à programmer. */
export async function importsAProgrammer(sql: Sql): Promise<number> {
  const [r] = await sql<{ n: number }[]>`select count(*)::int as n from controle_import where programme_le is null and decide_le is null`;
  return r?.n ?? 0;
}

/** Les demandes de l'importateur connecté. */
export async function mesDemandesImport(sql: Sql, compte: Compte): Promise<LigneImport[]> {
  if (compte.espace !== "usagers") return [];
  const l = await sql<LigneBrute[]>`${choisir(sql)} where c.demandeur_id = ${compte.id} order by c.depose_le desc limit 200`;
  return l.map(ligne);
}

export type LotImport = {
  id: string;
  rang: number;
  produit: string;
  produitId: string | null;
  /** AMM du produit au référentiel, s'il y est rattaché (une AMM « valide » peut être échue : voir `expireLe`). */
  amm: { numero: string; statut: string; expireLe: string | null } | null;
  lot: string;
  peremption: string;
  motif: MotifLot;
  dureeVie: number | null;
  quantite: string;
  marge: { reste: number; min: number; ok: boolean };
  conforme: boolean | null;
};

export type FicheImport = LigneImport & {
  demandeur: string | null;
  saisiPar: string | null;
  etablissementId: string;
  autorisation: { numero: string; rattachee: boolean; statut: string | null; expireLe: string | null } | null;
  /** Produits retenus par l'autorisation d'importation, quand SIRI l'a délivrée (démarche LI). */
  produitsAutorises: { designation: string; quantite: string; amm: string | null }[];
  provenance: string;
  pointEntree: PointEntree;
  lieuControle: string;
  chaineFroid: boolean;
  temperature: string | null;
  observations: string | null;
  reglage: Pick<ReglageImport, "marge_mois" | "fraction_numerateur" | "fraction_denominateur">;
  risquePropose: RisqueImport;
  raisons: string[];
  designes: string[];
  programmation: { le: Date; par: string } | null;
  controle: { le: Date; par: string; documentaire: boolean; physique: boolean; constats: string } | null;
  decisionRendue: { le: Date; par: string; motif: string | null; code: string } | null;
  lotsDetail: LotImport[];
  historique: { le: Date; qui: string | null; operation: string; details: Record<string, unknown> }[];
};

export async function ficheImport(sql: Sql, compte: Compte, slug: string): Promise<FicheImport> {
  const numero = numeroImportDeSaisie(slug);
  if (!numero) throw new Introuvable();
  const [c] = await sql<
    (LigneBrute & {
      id: string;
      demandeur_id: string | null;
      demandeur: string | null;
      saisi_par: string | null;
      etablissement_id: string;
      autorisation_numero: string | null;
      autorisation_id: string | null;
      autorisation_statut: string | null;
      autorisation_expire_le: string | null;
      provenance: string;
      point_entree: PointEntree;
      lieu_controle: string;
      chaine_froid: boolean;
      temperature: string | null;
      observations: string | null;
      reglage: ReglageImport;
      raisons_risque: string[];
      designes: string[];
      programme_nom: string | null;
      documentaire_conforme: boolean | null;
      physique_conforme: boolean | null;
      constats: string | null;
      controle_nom: string | null;
      motif_decision: string | null;
      decide_nom: string | null;
      code_verification: string | null;
    })[]
  >`
    select c.numero, c.depose_le, c.canal, e.nom as importateur, c.arrivee_prevue, c.preavis_heures, c.preavis_exige_heures,
           c.risque_propose, c.priorite, c.controle_prevu, c.programme_le, c.controle_le, c.decide_le, c.decision,
           coalesce((select array_agg(concat_ws(' ', k.prenom, k.nom) order by i.ordre) from controle_import_inspecteur i
                     join compte k on k.id = i.compte_id where i.controle_id = c.id), '{}') as inspecteurs,
           coalesce((select array_agg(i.compte_id::text order by i.ordre) from controle_import_inspecteur i where i.controle_id = c.id), '{}') as designes,
           (select count(*)::int from controle_import_lot l where l.controle_id = c.id) as lots,
           (select count(*)::int from controle_import_lot l where l.controle_id = c.id and not l.marge_ok) as hors_marge,
           c.id, c.demandeur_id, nullif(concat_ws(' ', dm.prenom, dm.nom), '') as demandeur, nullif(concat_ws(' ', sp.prenom, sp.nom), '') as saisi_par,
           c.etablissement_id, c.autorisation_numero, c.autorisation_id, a.statut as autorisation_statut, a.expire_le as autorisation_expire_le,
           c.provenance, c.point_entree, c.lieu_controle, c.chaine_froid, c.temperature, c.observations, c.reglage, c.raisons_risque,
           nullif(concat_ws(' ', pp.prenom, pp.nom), '') as programme_nom,
           c.documentaire_conforme, c.physique_conforme, c.constats, nullif(concat_ws(' ', cp.prenom, cp.nom), '') as controle_nom,
           c.motif_decision, nullif(concat_ws(' ', dp.prenom, dp.nom), '') as decide_nom, c.code_verification
    from controle_import c
    join etablissement e on e.id = c.etablissement_id
    left join autorisation a on a.id = c.autorisation_id
    left join compte dm on dm.id = c.demandeur_id
    left join compte sp on sp.id = c.saisi_par
    left join compte pp on pp.id = c.programme_par
    left join compte cp on cp.id = c.controle_par
    left join compte dp on dp.id = c.decide_par
    where c.numero = ${numero}`;
  if (!c || !peutLireImport(compte, c.demandeur_id)) throw new Introuvable();
  const agent = compte.espace === "agents";
  const lots = await sql<
    {
      id: string; rang: number; produit: string; produit_id: string | null; amm_numero: string | null; amm_statut: string | null;
      amm_expire_le: string | null; lot: string;
      peremption: string; motif: MotifLot; duree_vie_mois: number | null; quantite: string; marge_reste_mois: number; marge_min_mois: number;
      marge_ok: boolean; conforme: boolean | null;
    }[]
  >`
    select l.id, l.rang, l.produit, l.produit_id, a.numero as amm_numero, a.statut as amm_statut, a.expire_le as amm_expire_le, l.lot, l.peremption, l.motif, l.duree_vie_mois,
           l.quantite, l.marge_reste_mois, l.marge_min_mois, l.marge_ok, l.conforme
    from controle_import_lot l
    left join lateral (select numero, statut, expire_le from autorisation where produit_id = l.produit_id and type = 'amm'
                       order by (statut = 'valide') desc, delivree_le desc nulls last limit 1) a on l.produit_id is not null
    where l.controle_id = ${c.id} order by l.rang`;
  // Une autorisation délivrée par une démarche porte la liste des produits retenus : l'inspecteur la
  // rapproche des lots présentés.
  const produitsAutorises = c.autorisation_id
    ? await sql<{ designation: string; quantite: string; amm: string | null }[]>`
        select l.designation, l.quantite, coalesce(am.numero, l.amm_numero) as amm
        from autorisation a
        join ligne_importation l on l.dossier_id = a.dossier_id and l.retenue
        left join autorisation am on am.id = l.amm_id
        where a.id = ${c.autorisation_id} order by l.rang`
    : [];
  const historique = agent
    ? await sql<{ survenu_le: Date; qui: string | null; details: Record<string, unknown> }[]>`
        select ev.survenu_le, nullif(concat_ws(' ', k.prenom, k.nom), '') as qui, ev.details
        from evenement ev left join compte k on k.id = ev.compte_id
        where ev.entite = 'importation' and ev.entite_id = ${numero} order by ev.id`
    : [];
  return {
    ...ligne(c),
    demandeur: c.demandeur,
    saisiPar: c.saisi_par,
    etablissementId: c.etablissement_id,
    autorisation: c.autorisation_numero
      ? { numero: c.autorisation_numero, rattachee: c.autorisation_id !== null, statut: c.autorisation_statut, expireLe: c.autorisation_expire_le }
      : null,
    produitsAutorises: [...produitsAutorises],
    provenance: c.provenance,
    pointEntree: c.point_entree,
    lieuControle: c.lieu_controle,
    chaineFroid: c.chaine_froid,
    temperature: c.temperature,
    observations: c.observations,
    reglage: { ...IMPORTATION_DEFAUT, ...c.reglage },
    risquePropose: c.risque_propose,
    // Les raisons de la priorité et les notes de l'inspection ne regardent que l'agence.
    raisons: agent ? c.raisons_risque : [],
    designes: agent ? c.designes : [],
    programmation: c.programme_le ? { le: c.programme_le, par: agent ? (c.programme_nom ?? "") : "" } : null,
    controle:
      c.controle_le && c.documentaire_conforme !== null && c.physique_conforme !== null
        ? { le: c.controle_le, par: agent ? (c.controle_nom ?? "") : "", documentaire: c.documentaire_conforme, physique: c.physique_conforme, constats: agent ? (c.constats ?? "") : "" }
        : null,
    decisionRendue: c.decide_le && c.code_verification ? { le: c.decide_le, par: agent ? (c.decide_nom ?? "") : "", motif: c.motif_decision, code: c.code_verification } : null,
    lotsDetail: lots.map((l) => ({
      id: l.id,
      rang: l.rang,
      produit: l.produit,
      produitId: l.produit_id,
      amm: l.amm_numero ? { numero: l.amm_numero, statut: l.amm_statut ?? "", expireLe: l.amm_expire_le } : null,
      lot: l.lot,
      peremption: l.peremption.slice(0, 7),
      motif: l.motif,
      dureeVie: l.duree_vie_mois,
      quantite: l.quantite,
      marge: { reste: l.marge_reste_mois, min: l.marge_min_mois, ok: l.marge_ok },
      conforme: l.conforme,
    })),
    historique: historique.map((h) => ({ le: h.survenu_le, qui: h.qui, operation: String(h.details.operation ?? ""), details: h.details })),
  };
}

/** Inspecteurs qui peuvent être désignés pour un contrôle à l'importation. */
export async function inspecteursImport(sql: Sql, jour: string): Promise<{ id: string; nom: string }[]> {
  const ids = await comptesAyantDroit(sql, ["inspection.importations"], jour);
  return ids.length
    ? sql<{ id: string; nom: string }[]>`select id, concat_ws(' ', prenom, nom) as nom from compte where id in ${sql(ids)} order by compte.nom, compte.prenom`
    : [];
}

// ─── Programmation, contrôle, décision (C3.3 à C3.6) ───────────────────────

type Verrouille = {
  id: string;
  numero: string;
  demandeur_id: string | null;
  depose_le: Date;
  programme_le: Date | null;
  controle_le: Date | null;
  decide_le: Date | null;
  designes: string[];
};

async function verrouiller(tx: Tx, slug: string): Promise<Verrouille> {
  const numero = numeroImportDeSaisie(slug);
  if (!numero) throw new Introuvable();
  const [c] = await tx<Verrouille[]>`
    select c.id, c.numero, c.demandeur_id, c.depose_le, c.programme_le, c.controle_le, c.decide_le,
           coalesce((select array_agg(i.compte_id::text order by i.ordre) from controle_import_inspecteur i where i.controle_id = c.id), '{}') as designes
    from controle_import c where c.numero = ${numero} for update of c`;
  if (!c) throw new Introuvable();
  return c;
}

/** Priorité, inspecteur(s) désigné(s) et date du contrôle ; se refait tant que le contrôle n'est pas inscrit. */
export async function programmerImport(ctx: ContexteImport, slug: string, brut: unknown): Promise<void> {
  if (!peutProgrammerImport(ctx.compte)) throw new Introuvable();
  const v = lire(schemaProgrammation.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    if (c.controle_le) throw new ErreurMetier("Le contrôle est inscrit : la programmation ne change plus.");
    const r = await reglageImport(tx);
    const inspecteurs = [...new Set(v.inspecteurs)];
    if (inspecteurs.length < r.inspecteurs_min) throw new ErreurMetier(`Désignez ${r.inspecteurs_min} inspecteurs au moins (réglages de l'inspection).`);
    if (inspecteurs.length > r.inspecteurs_max) throw new ErreurMetier(`${r.inspecteurs_max} inspecteurs au plus pour un contrôle à l'importation.`);
    const habilites = new Set(await comptesAyantDroit(tx, ["inspection.importations"], ctx.jour));
    if (inspecteurs.some((x) => !habilites.has(x))) throw new ErreurMetier("Choisissez des inspecteurs habilités au contrôle à l'importation.");
    const depot = new Intl.DateTimeFormat("en-CA", { timeZone: ctx.fuseau }).format(c.depose_le);
    if (v.controle_prevu < depot) throw new ErreurMetier("La date du contrôle ne peut pas précéder la demande.");
    const reprise = c.programme_le !== null;
    await tx`
      update controle_import set priorite = ${v.priorite}, controle_prevu = ${v.controle_prevu}, programme_le = now(), programme_par = ${ctx.compte.id}
      where id = ${c.id}`;
    await tx`delete from controle_import_inspecteur where controle_id = ${c.id}`;
    for (const [i, x] of inspecteurs.entries()) {
      await tx`insert into controle_import_inspecteur (controle_id, compte_id, ordre) values (${c.id}, ${x}, ${i})`;
    }
    const nouveaux = inspecteurs.filter((x) => x !== ctx.compte.id && !(reprise && c.designes.includes(x)));
    await prevenir(tx, nouveaux, lienAgents(c.numero), "importation", `Contrôle à l'importation ${c.numero} le ${formatDate(v.controle_prevu)} : vous êtes désigné`);
    if (c.demandeur_id) {
      await prevenir(tx, [c.demandeur_id], lienImportateur(c.numero), "importation", `Contrôle ${c.numero} programmé le ${formatDate(v.controle_prevu)}`);
    }
    const noms = await tx<{ nom: string }[]>`select concat_ws(' ', prenom, nom) as nom from compte where id in ${tx(inspecteurs)}`;
    await journaliser(
      tx,
      trace(c.numero, ctx.compte.id, ctx.adresseIp, {
        operation: "programmation",
        priorite: v.priorite,
        controle_prevu: v.controle_prevu,
        inspecteurs: noms.map((x) => x.nom).join(", "),
        ...(reprise ? { reprogrammation: true } : {}),
      }),
    );
  });
}

/** Contrôle technique sur site par l'inspecteur désigné : un lot hors marge n'est jamais conforme. */
export async function controlerImport(ctx: ContexteImport, slug: string, brut: unknown): Promise<void> {
  const v = lire(schemaControle.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    if (!peutVoirInspection(ctx.compte)) throw new Introuvable();
    if (!c.programme_le) throw new ErreurMetier("Ce contrôle n'est pas encore programmé.");
    if (!peutControlerImport(ctx.compte, c.designes)) throw new ErreurMetier("Seul l'inspecteur désigné inscrit ce contrôle : demandez à la direction de l'inspection de vous le confier.");
    if (c.controle_le) throw new ErreurMetier("Le contrôle de cette demande est déjà inscrit.");
    const lots = await tx<{ id: string; marge_ok: boolean }[]>`select id, marge_ok from controle_import_lot where controle_id = ${c.id}`;
    const ids = new Set(lots.map((l) => l.id));
    const ko = new Set(v.lots_non_conformes);
    if ([...ko].some((x) => !ids.has(x))) throw new ErreurMetier("Un lot coché n'appartient pas à cette demande : rechargez la page.");
    for (const l of lots) {
      await tx`update controle_import_lot set conforme = ${l.marge_ok && !ko.has(l.id)} where id = ${l.id}`;
    }
    await tx`
      update controle_import set documentaire_conforme = ${v.documentaire === "conforme"}, physique_conforme = ${v.physique === "conforme"},
             constats = ${v.constats}, controle_le = now(), controle_par = ${ctx.compte.id}
      where id = ${c.id}`;
    const nonConformes = lots.filter((l) => !l.marge_ok || ko.has(l.id)).length;
    const direction = (await comptesAyantDroit(tx, ["inspection.valider"], ctx.jour)).filter((x) => x !== ctx.compte.id);
    await prevenir(tx, direction, lienAgents(c.numero), "importation", `Contrôle ${c.numero} effectué : décision à prendre`);
    await journaliser(
      tx,
      trace(c.numero, ctx.compte.id, ctx.adresseIp, {
        operation: "controle",
        documentaire: v.documentaire,
        physique: v.physique,
        lots_non_conformes: nonConformes,
        lots: lots.length,
      }),
    );
  });
}

/** Décision de la direction de l'inspection, notifiée à l'importateur ; son code se vérifie sans compte (douane). */
export async function deciderImport(ctx: ContexteImport, slug: string, brut: unknown): Promise<{ code: string }> {
  if (!peutDeciderImport(ctx.compte)) throw new Introuvable();
  const v = lire(schemaDecisionImport.safeParse(brut));
  return ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    if (!c.controle_le) throw new ErreurMetier("Le contrôle sur site n'est pas encore inscrit.");
    if (c.decide_le) throw new ErreurMetier("La décision sur ce lot importé est déjà rendue.");
    const [n] = await tx<{ lots: number; non_conformes: number }[]>`
      select count(*)::int as lots, count(*) filter (where not conforme)::int as non_conformes from controle_import_lot where controle_id = ${c.id}`;
    if (v.decision === "mainlevee" && n!.non_conformes > 0) {
      throw new ErreurMetier(`${n!.non_conformes} lot${n!.non_conformes > 1 ? "s ne sont pas conformes" : " n'est pas conforme"} : consignez ou refoulez.`);
    }
    if (v.decision === "consignation" && n!.non_conformes === 0) throw new ErreurMetier("Aucun lot n'est non conforme : il n'y a rien à consigner.");
    const code = codeVerification();
    await tx`
      update controle_import set decision = ${v.decision}, motif_decision = ${v.decision === "mainlevee" ? null : v.motif},
             decide_le = now(), decide_par = ${ctx.compte.id}, code_verification = ${code}
      where id = ${c.id}`;
    if (c.demandeur_id) {
      await prevenir(tx, [c.demandeur_id], lienImportateur(c.numero), "decision", `Décision sur votre importation ${c.numero}`);
    }
    await prevenir(tx, c.designes.filter((x) => x !== ctx.compte.id), lienAgents(c.numero), "importation", `Décision rendue sur ${c.numero}`);
    await journaliser(
      tx,
      trace(c.numero, ctx.compte.id, ctx.adresseIp, {
        operation: "decision",
        decision: v.decision,
        lots_consignes: v.decision === "consignation" ? n!.non_conformes : 0,
        par: nomDe(ctx.compte),
      }),
    );
    return { code };
  });
}

// ─── Vérification publique (douane) ────────────────────────────────────────

export type VerificationImport = {
  numero: string;
  importateur: string;
  decision: DecisionImport;
  decideLe: Date;
  lots: number;
  consignes: { produit: string; lot: string }[];
};

/** Ce que la douane lit avec le code de la décision : l'issue et les lots consignés, rien des constats. */
export async function verifierDecisionImport(sql: Sql, code: string): Promise<VerificationImport | null> {
  const [c] = await sql<{ id: string; numero: string; importateur: string; decision: DecisionImport; decide_le: Date }[]>`
    select c.id, c.numero, e.nom as importateur, c.decision, c.decide_le
    from controle_import c join etablissement e on e.id = c.etablissement_id
    where c.code_verification = ${code} and c.decide_le is not null`;
  if (!c) return null;
  const lots = await sql<{ produit: string; lot: string; conforme: boolean }[]>`
    select produit, lot, conforme from controle_import_lot where controle_id = ${c.id} order by rang`;
  return {
    numero: c.numero,
    importateur: c.importateur,
    decision: c.decision,
    decideLe: c.decide_le,
    lots: lots.length,
    consignes: c.decision === "consignation" ? lots.filter((l) => !l.conforme).map(({ produit, lot }) => ({ produit, lot })) : [],
  };
}

// ─── Échéancier ────────────────────────────────────────────────────────────

/** Arrivée déclarée passée sans contrôle programmé : la direction de l'inspection est prévenue, une fois. */
export async function escaladerImports(sql: Sql, jour: string): Promise<number> {
  return sql.begin(async (tx) => {
    const echus = await tx<{ id: string; numero: string }[]>`
      select id, numero from controle_import
      where programme_le is null and decide_le is null and escalade_le is null and arrivee_prevue < now()
      order by numero for update`;
    if (!echus.length) return 0;
    const direction = await comptesAyantDroit(tx, ["inspection.valider", "inspection.programmer"], jour);
    const evenements: Evenement[] = [];
    for (const x of echus) {
      await tx`update controle_import set escalade_le = now() where id = ${x.id}`;
      await prevenir(tx, direction, lienAgents(x.numero), "importation_retard", `Contrôle à l'importation ${x.numero} : les produits sont arrivés, contrôle non programmé`);
      evenements.push({ action: "escalade", entite: "importation", entiteId: x.numero, details: { operation: "escalade_programmation", prevenus: direction.length } });
    }
    await journaliser(tx, evenements);
    return echus.length;
  });
}

/** Produits du référentiel proposés à la saisie d'un lot (un nom reconnu rattache le lot au produit et à son AMM). */
export async function produitsAuChoix(sql: Sql): Promise<{ id: string; nom: string }[]> {
  return sql<{ id: string; nom: string }[]>`select id, nom from produit order by lower(nom) limit 5000`;
}
