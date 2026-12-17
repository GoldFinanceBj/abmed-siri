import "server-only";
import { createHash } from "node:crypto";
import type postgres from "postgres";
import { peutReleverMission, peutVoirInspection, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import type { CodePays } from "@/lib/pays";
import type { Stockage } from "@/lib/stockage";
import type { ReglageAntivirus } from "@/modules/ged/analyse";
import { analyserFlux } from "@/modules/ged/antivirus";
import { demanderProcesVerbaux, inscrireActionsImmediates, jourDeTablette } from "@/modules/inspection/mesures";
import { avancerMission } from "@/modules/inspection/avancement";
import { ficheMission, type FicheMission, type Personne } from "@/modules/inspection/missions";
import { slugMission } from "@/modules/inspection/programmation";
import type { Gravite, PointGrille } from "@/modules/inspection/regles";
import {
  decider,
  estJpeg,
  estPng,
  schemaFichier,
  schemaSynchronisation,
  TAILLE_MAX_PHOTO,
  TAILLE_MAX_SIGNATURE,
  type Courant,
  type EtatDocumentSite,
  type Jalon,
  type PartiePresence,
  type Reunion,
  type StatutConstat,
} from "@/modules/inspection/releve-regles";

// Relevé de terrain (migration 0014). La tablette précharge la mission
// (fiches des établissements, historique, grilles, produits), relève hors
// connexion, puis synchronise : fichiers d'abord (photos, signatures), un par
// requête, idempotents ; puis jalons, constats et signatures en une fois.
// Deux saisies concurrentes d'un même point sont renvoyées à la tablette, qui
// fait trancher l'inspecteur. Seuls les inspecteurs de l'équipe relèvent
// (peutReleverMission) ; la mission doit être validée.

type Executeur = Sql | postgres.TransactionSql<{ dateSeule: string }>;

/** Le pays, l'origine et le fuseau servent aux procès-verbaux des mesures (sans eux, pas de PDF). */
export type Contexte = { sql: Sql; stockage: Stockage; compte: Compte; jour: string; adresseIp?: string | null; pays?: CodePays; origine?: string; fuseau?: string };

const NON_VALIDEE = "Cette mission n'est pas encore validée : elle ne se relève pas.";

async function missionPourReleve(sql: Sql, c: Compte, reference: string): Promise<FicheMission> {
  const f = await ficheMission(sql, reference);
  if (!f || !peutReleverMission(c, f.equipe.map((x) => x.id))) throw new Introuvable();
  if (f.statut !== "validee") throw new ErreurMetier(NON_VALIDEE);
  return f;
}

const grilleDe = (f: FicheMission, categorie: string): PointGrille[] | null => f.parametre.parametre.grilles[categorie]?.points ?? null;

function etablissementDe(f: FicheMission, id: string) {
  const e = f.etablissements.find((x) => x.id === id);
  if (!e) throw new ErreurMetier("Cet établissement n'est pas dans la mission : préchargez-la de nouveau.");
  return e;
}

function pointDe(f: FicheMission, etablissement: string, point: string): PointGrille {
  const e = etablissementDe(f, etablissement);
  const p = grilleDe(f, e.categorie)?.find((x) => x.code === point);
  if (!p) throw new ErreurMetier(`Le point « ${point} » n'est pas dans la grille de ${e.nom} : préchargez la mission de nouveau.`);
  return p;
}

// ─── Missions à relever ────────────────────────────────────────────────────

export type MissionTerrain = {
  reference: string;
  slug: string;
  type: string;
  debut: string;
  fin: string;
  etablissements: { id: string; nom: string; commune: string | null }[];
  equipe: Personne[];
};

/** Missions validées dont l'agent est dans l'équipe, en cours ou à venir (et le mois écoulé, pour finir un relevé). */
export async function missionsATerrain(sql: Sql, c: Compte, jour: string): Promise<MissionTerrain[]> {
  const l = await sql<{ reference: string }[]>`
    select m.reference from mission m join mission_equipe q on q.mission_id = m.id and q.compte_id = ${c.id}
    where m.statut = 'validee' and m.fin >= ${jour}::date - 30
    order by m.debut, m.reference`;
  const r: MissionTerrain[] = [];
  for (const { reference } of l) {
    const f = await ficheMission(sql, reference);
    if (!f || !peutReleverMission(c, f.equipe.map((x) => x.id))) continue;
    r.push({
      reference,
      slug: slugMission(reference),
      type: f.type_libelle,
      debut: f.debut,
      fin: f.fin,
      etablissements: f.etablissements.map(({ id, nom, commune }) => ({ id, nom, commune })),
      equipe: f.equipe,
    });
  }
  return r;
}

// ─── Préchargement ─────────────────────────────────────────────────────────

export type ConstatServeur = {
  revision: number;
  statut: StatutConstat;
  gravite: Gravite | null;
  commentaire: string;
  saisi_le: string;
  saisi_par: string;
};

export type EtablissementPaquet = {
  id: string;
  nom: string;
  categorie: string;
  categorieLibelle: string;
  adresse: string | null;
  commune: string | null;
  departement: string | null;
  responsable: { nom: string | null; qualite: string | null };
  niveauRisque: string | null;
  autorisations: { type: string; numero: string; statut: string; expire_le: string | null }[];
  historique: { reference: string; type: string; debut: string; fin: string; statut: string }[];
  grille: PointGrille[] | null;
  /** Documents demandés d'habitude pour cette catégorie (réglages), proposés sur la tablette ; absents d'un paquet ancien. */
  documentsProposes?: string[];
  releve: {
    constats: Record<string, ConstatServeur>;
    jalons: Partial<Record<Jalon, { fait_le: string; par: string }>>;
    photos: Record<string, number>;
    signatures: number;
    /** Présents notés aux réunions (absents d'un paquet ancien). */
    presences?: PresenceSite[];
    /** Documents demandés sur site et leur état courant (absents d'un paquet ancien). */
    documents?: DocumentSite[];
  };
};

export type PresenceSite = { id: string; reunion: Reunion; partie: PartiePresence; nom: string; qualite: string };
export type DocumentSite = {
  id: string;
  intitule: string;
  demande_le: string;
  par: string;
  etat: { id: string; etat: EtatDocumentSite; observation: string | null; note_le: string; par: string } | null;
};

export type ProduitPaquet = {
  id: string;
  nom: string;
  forme: string | null;
  substances: string;
  titulaire: string | null;
  amm: { numero: string; statut: string; expire_le: string | null } | null;
};

export type Paquet = {
  format: 1;
  genere_le: string;
  jour: string;
  mission: {
    id: string;
    reference: string;
    slug: string;
    type: string;
    format: string | null;
    debut: string;
    fin: string;
    equipe: (Personne & { principal: boolean })[];
    parametre: number;
  };
  photosMax: number;
  /** Délais de l'alerte et de la décision sur une mesure, pour les dire sur place (absents d'un paquet ancien). */
  delais?: { evaluation_heures: number; information_dg_heures: number; mesure_decision_jours: number };
  /** Ordre de mission signé, à présenter à l'ouverture (absent d'un paquet ancien ; nul s'il n'est pas encore signé). */
  ordre?: { numero: string; code: string; signe_le: string; signe_par: string } | null;
  etablissements: EtablissementPaquet[];
  produits: ProduitPaquet[];
};

/** Présents et documents demandés d'une mission, par établissement (ordre de la liste : réunion, puis équipe, établissement, experts, observateurs). */
export async function presencesEtDocuments(sql: Executeur, missionId: string): Promise<Map<string, { presences: (PresenceSite & { notee_le: Date; par: string })[]; documents: DocumentSite[] }>> {
  const presences = await sql<{ id: string; etablissement_id: string; reunion: Reunion; partie: PartiePresence; nom: string; qualite: string; notee_le: Date; par: string }[]>`
    select p.id, p.etablissement_id, p.reunion, p.partie, p.nom, p.qualite, p.notee_le, concat_ws(' ', c.prenom, c.nom) as par
    from visite_presence p join compte c on c.id = p.notee_par
    where p.mission_id = ${missionId}
    order by array_position(array['ouverture', 'cloture'], p.reunion), array_position(array['inspection', 'etablissement', 'expert', 'observateur'], p.partie), p.notee_le, p.nom`;
  const documents = await sql<
    { id: string; etablissement_id: string; intitule: string; demande_le: Date; par: string; etat_id: string | null; etat: EtatDocumentSite | null; observation: string | null; note_le: Date | null; etat_par: string | null }[]
  >`
    select d.id, d.etablissement_id, d.intitule, d.demande_le, concat_ws(' ', c.prenom, c.nom) as par,
           e.id as etat_id, e.etat, e.observation, e.note_le, nullif(concat_ws(' ', ce.prenom, ce.nom), '') as etat_par
    from visite_document d join compte c on c.id = d.demande_par
    left join lateral (
      select x.id, x.etat, x.observation, x.note_le, x.note_par from visite_document_etat x
      where x.document_id = d.id order by x.note_le desc, x.recu_le desc limit 1
    ) e on true
    left join compte ce on ce.id = e.note_par
    where d.mission_id = ${missionId}
    order by d.demande_le, d.intitule`;
  const r = new Map<string, { presences: (PresenceSite & { notee_le: Date; par: string })[]; documents: DocumentSite[] }>();
  const de = (e: string) => {
    let x = r.get(e);
    if (!x) r.set(e, (x = { presences: [], documents: [] }));
    return x;
  };
  for (const { etablissement_id, ...p } of presences) de(etablissement_id).presences.push(p);
  for (const d of documents) {
    de(d.etablissement_id).documents.push({
      id: d.id,
      intitule: d.intitule,
      demande_le: d.demande_le.toISOString(),
      par: d.par,
      etat: d.etat_id ? { id: d.etat_id, etat: d.etat!, observation: d.observation, note_le: d.note_le!.toISOString(), par: d.etat_par ?? "" } : null,
    });
  }
  return r;
}

/** Plafond du référentiel des produits emporté sur la tablette. */
const PRODUITS_MAX = 20000;

async function constatsCourants(sql: Executeur, missionId: string): Promise<Map<string, ConstatServeur & { etablissement: string; point: string }>> {
  const l = await sql<{ etablissement_id: string; point: string; revision: number; statut: StatutConstat; gravite: Gravite | null; commentaire: string | null; saisi_le: Date; par: string }[]>`
    select distinct on (k.etablissement_id, k.point) k.etablissement_id, k.point, k.revision, k.statut, k.gravite, k.commentaire, k.saisi_le,
           concat_ws(' ', c.prenom, c.nom) as par
    from constat k join compte c on c.id = k.saisi_par
    where k.mission_id = ${missionId} and k.revision is not null
    order by k.etablissement_id, k.point, k.revision desc`;
  return new Map(
    l.map((x) => [
      `${x.etablissement_id}|${x.point}`,
      {
        etablissement: x.etablissement_id,
        point: x.point,
        revision: x.revision,
        statut: x.statut,
        gravite: x.gravite,
        commentaire: x.commentaire ?? "",
        saisi_le: x.saisi_le.toISOString(),
        saisi_par: x.par,
      },
    ]),
  );
}

export async function paquetMission(ctx: Contexte, reference: string): Promise<Paquet> {
  const { sql } = ctx;
  const f = await missionPourReleve(sql, ctx.compte, reference);
  const ids = f.etablissements.map((e) => e.id);

  const etabs = await sql<
    { id: string; nom: string; categorie: string; categorie_libelle: string | null; adresse: string | null; commune: string | null; departement: string | null; responsable_nom: string | null; responsable_qualite: string | null; niveau_risque: string | null }[]
  >`
    select e.id, e.nom, e.categorie, n.libelle as categorie_libelle, e.adresse, e.commune, e.departement,
           e.responsable_nom, e.responsable_qualite, e.niveau_risque
    from etablissement e left join nomenclature n on n.liste = 'categorie_etablissement' and n.code = e.categorie
    where e.id = any(${ids}::uuid[])`;
  const autorisations = await sql<{ etablissement_id: string; type: string; numero: string; statut: string; expire_le: string | null }[]>`
    select etablissement_id, type, numero, statut, expire_le from autorisation
    where etablissement_id = any(${ids}::uuid[]) order by delivree_le desc nulls last`;
  const historique = await sql<{ etablissement_id: string; reference: string; type: string; debut: string; fin: string; statut: string }[]>`
    select me.etablissement_id, m.reference, coalesce(t.libelle, m.type) as type, m.debut, m.fin, m.statut
    from mission_etablissement me join mission m on m.id = me.mission_id
    left join nomenclature t on t.liste = 'type_inspection' and t.code = m.type
    where me.etablissement_id = any(${ids}::uuid[]) and m.id <> ${f.id} and m.statut in ('validee', 'a_valider', 'a_revoir')
    order by m.debut desc`;
  const courants = await constatsCourants(sql, f.id);
  const jalons = await sql<{ etablissement_id: string; jalon: Jalon; fait_le: Date; par: string }[]>`
    select j.etablissement_id, j.jalon, j.fait_le, concat_ws(' ', c.prenom, c.nom) as par
    from visite_jalon j join compte c on c.id = j.fait_par where j.mission_id = ${f.id}`;
  const photos = await sql<{ etablissement_id: string; point: string; n: number }[]>`
    select etablissement_id, point, count(*)::int as n from releve_fichier
    where mission_id = ${f.id} and nature = 'photo' group by etablissement_id, point`;
  const signatures = await sql<{ etablissement_id: string; n: number }[]>`
    select etablissement_id, count(*)::int as n from visite_signature where mission_id = ${f.id} and objet = 'cloture' group by etablissement_id`;
  const pd = await presencesEtDocuments(sql, f.id);

  const produits = await sql<{ id: string; nom: string; forme: string | null; substances: string | null; titulaire: string | null; numero: string | null; statut: string | null; expire_le: string | null }[]>`
    select p.id, p.nom, p.forme, coalesce(o.sigle, o.raison_sociale) as titulaire,
           (select string_agg(concat_ws(' ', s.dci, s.dosage::text, s.unite), ' + ' order by s.rang) from produit_substance s where s.produit_id = p.id) as substances,
           a.numero, a.statut, a.expire_le
    from produit p
    left join organisation o on o.id = p.titulaire_id
    left join lateral (
      select numero, statut, expire_le from autorisation
      where produit_id = p.id and type = 'amm'
      order by (statut = 'valide') desc, delivree_le desc nulls last limit 1
    ) a on true
    order by lower(p.nom)
    limit ${PRODUITS_MAX}`;

  const [om] = await sql<{ numero: string; code: string; signe_le: string; signe_par: string }[]>`
    select d.numero, d.code_verification as code, o.signe_le, concat_ws(' ', c.prenom, c.nom) as signe_par
    from ordre_mission o join document d on d.id = o.document_id join compte c on c.id = o.signe_par
    where o.mission_id = ${f.id} and o.statut = 'signe'`;
  const ordre = new Map(ids.map((id, i) => [id, i]));
  const paquet: Paquet = {
    format: 1,
    genere_le: new Date().toISOString(),
    jour: ctx.jour,
    mission: {
      id: f.id,
      reference: f.reference,
      slug: slugMission(f.reference),
      type: f.type_libelle,
      format: f.format,
      debut: f.debut,
      fin: f.fin,
      equipe: f.equipe.map((p, i) => ({ ...p, principal: i === 0 })),
      parametre: f.parametre.numero,
    },
    photosMax: f.parametre.parametre.photos_max,
    delais: { ...f.parametre.parametre.alerte, mesure_decision_jours: f.parametre.parametre.mesure_decision_jours },
    ordre: om ?? null,
    etablissements: etabs
      .sort((a, b) => ordre.get(a.id)! - ordre.get(b.id)!)
      .map((e) => ({
        id: e.id,
        nom: e.nom,
        categorie: e.categorie,
        categorieLibelle: e.categorie_libelle ?? e.categorie,
        adresse: e.adresse,
        commune: e.commune,
        departement: e.departement,
        responsable: { nom: e.responsable_nom, qualite: e.responsable_qualite },
        niveauRisque: e.niveau_risque,
        autorisations: autorisations.filter((a) => a.etablissement_id === e.id).map(({ etablissement_id: _, ...a }) => a),
        historique: historique.filter((h) => h.etablissement_id === e.id).slice(0, 10).map(({ etablissement_id: _, ...h }) => h),
        grille: grilleDe(f, e.categorie),
        documentsProposes: f.parametre.parametre.grilles[e.categorie]?.documents ?? [],
        releve: {
          constats: Object.fromEntries(
            [...courants.values()].filter((k) => k.etablissement === e.id).map(({ etablissement: _, point, ...k }) => [point, k]),
          ),
          jalons: Object.fromEntries(jalons.filter((j) => j.etablissement_id === e.id).map((j) => [j.jalon, { fait_le: j.fait_le.toISOString(), par: j.par }])),
          photos: Object.fromEntries(photos.filter((p) => p.etablissement_id === e.id).map((p) => [p.point, p.n])),
          signatures: signatures.find((s) => s.etablissement_id === e.id)?.n ?? 0,
          presences: (pd.get(e.id)?.presences ?? []).map(({ notee_le: _n, par: _p, ...x }) => x),
          documents: pd.get(e.id)?.documents ?? [],
        },
      })),
    produits: produits.map((p) => ({
      id: p.id,
      nom: p.nom,
      forme: p.forme,
      substances: p.substances ?? "",
      titulaire: p.titulaire,
      amm: p.numero ? { numero: p.numero, statut: p.statut!, expire_le: p.expire_le } : null,
    })),
  };
  await journaliser(sql, {
    action: "inspection",
    compteId: ctx.compte.id,
    adresseIp: ctx.adresseIp,
    entite: "mission",
    entiteId: f.id,
    details: { geste: "prechargement", etablissements: paquet.etablissements.length, produits: paquet.produits.length },
  });
  return paquet;
}

// ─── Fichiers (photos, signatures) ─────────────────────────────────────────

export async function deposerFichier(ctx: Contexte, reference: string, brut: unknown, octets: Uint8Array): Promise<{ id: string; deja: boolean }> {
  const { sql } = ctx;
  const f = await missionPourReleve(sql, ctx.compte, reference);
  const lu = schemaFichier.safeParse(brut);
  if (!lu.success) throw new ErreurMetier("Fichier mal décrit par la tablette : mettez SIRI à jour sur la tablette (rechargez la page en ligne).");
  const m = lu.data;
  etablissementDe(f, m.etablissement);
  if (m.nature === "photo") {
    if (!m.point) throw new ErreurMetier("Une photo se rattache à un point de la grille.");
    pointDe(f, m.etablissement, m.point);
  } else if (m.point) {
    throw new ErreurMetier("Une signature ne se rattache pas à un point de la grille.");
  }

  const [deja] = await sql<{ mission_id: string; sha256: string }[]>`select mission_id, sha256 from releve_fichier where id = ${m.id}`;
  if (deja) {
    if (deja.mission_id !== f.id || deja.sha256 !== m.sha256) throw new ErreurMetier("Ce fichier a déjà été reçu avec un autre contenu.");
    return { id: m.id, deja: true };
  }

  const photo = m.nature === "photo";
  if (octets.length === 0 || octets.length > (photo ? TAILLE_MAX_PHOTO : TAILLE_MAX_SIGNATURE)) {
    throw new ErreurMetier(photo ? "Photo trop lourde (4 Mo au plus) : reprenez-la." : "Signature trop lourde : faites-la signer de nouveau.");
  }
  if (photo ? !estJpeg(octets) : !estPng(octets)) {
    throw new ErreurMetier(photo ? "Ce fichier n'est pas une photo JPEG." : "Cette signature n'est pas une image PNG.");
  }
  if (createHash("sha256").update(octets).digest("hex") !== m.sha256) {
    throw new ErreurMetier("Le fichier reçu ne correspond pas à celui de la tablette : il sera renvoyé à la prochaine synchronisation.");
  }
  if (photo) {
    const [n] = await sql<{ n: number }[]>`
      select count(*)::int as n from releve_fichier
      where mission_id = ${f.id} and etablissement_id = ${m.etablissement} and nature = 'photo' and point = ${m.point}`;
    if (n!.n >= f.parametre.parametre.photos_max) {
      throw new ErreurMetier(`${f.parametre.parametre.photos_max} photos au plus par point de la grille.`);
    }
  }

  const type = photo ? "image/jpeg" : "image/png";
  const cle = `terrain/${f.id}/${photo ? "photos" : "signatures"}/${m.id}.${photo ? "jpg" : "png"}`;
  await ctx.stockage.ecrire(cle, octets, type);
  const cree = await sql.begin(async (tx) => {
    const r = await tx`
      insert into releve_fichier (id, mission_id, etablissement_id, nature, point, type_mime, taille, sha256, cle_stockage, pris_le, depose_par)
      values (${m.id}, ${f.id}, ${m.etablissement}, ${m.nature}, ${m.point}, ${type}, ${octets.length}, ${m.sha256}, ${cle},
              ${m.pris_le}, ${ctx.compte.id})
      on conflict (id) do nothing`;
    if (r.count === 0) return false;
    await journaliser(tx, {
      action: "depot_fichier",
      compteId: ctx.compte.id,
      adresseIp: ctx.adresseIp,
      entite: "mission",
      entiteId: f.id,
      details: { releve: m.nature, fichier: m.id, etablissement: m.etablissement, point: m.point, taille: octets.length, sha256: m.sha256 },
    });
    return true;
  });
  return { id: m.id, deja: !cree };
}

const ESSAIS_MAX = 10;
type Resultat = "saine" | "infectee" | "non_analysee" | "en_attente";

/** Analyse antivirus d'un fichier du relevé, comme une version de pièce (modules/ged/analyse.ts). */
export async function analyserFichierReleve(sql: Sql, stockage: Stockage, reglage: ReglageAntivirus, id: string): Promise<Resultat> {
  const [v] = await sql<{ id: string; mission_id: string; cle_stockage: string; sha256: string; essais_analyse: number }[]>`
    select id, mission_id, cle_stockage, sha256, essais_analyse from releve_fichier where id = ${id} and etat_analyse = 'en_attente'`;
  if (!v) return "saine";
  const conclure = async (etat: "saine" | "infectee" | "non_analysee", detail: string | null) => {
    await sql.begin(async (tx) => {
      const r = await tx`update releve_fichier set etat_analyse = ${etat}, analyse_le = now(), analyse_detail = ${detail}
                         where id = ${v.id} and etat_analyse = 'en_attente'`;
      if (r.count === 0) return;
      await journaliser(tx, {
        action: "analyse_antivirus",
        entite: "mission",
        entiteId: v.mission_id,
        details: { releve: v.id, resultat: etat, ...(detail ? { detail } : {}) },
      });
    });
  };
  const echec = async (detail: string): Promise<Resultat> => {
    const essais = v.essais_analyse + 1;
    await sql.begin(async (tx) => {
      await tx`update releve_fichier set essais_analyse = ${essais}, analyse_detail = ${detail.slice(0, 300)}
               where id = ${v.id} and etat_analyse = 'en_attente'`;
      if (essais === ESSAIS_MAX) {
        await journaliser(tx, { action: "analyse_antivirus", entite: "mission", entiteId: v.mission_id, details: { releve: v.id, resultat: "echec", essais } });
      }
    });
    return "en_attente";
  };
  if (!reglage.adresse) {
    if (!reglage.sansAntivirus) return echec("Antivirus non configuré : le fichier reste en attente.");
    await conclure("non_analysee", reglage.motif ?? "Antivirus absent.");
    return "non_analysee";
  }
  try {
    const octets = await stockage.lire(v.cle_stockage);
    if (!octets) return echec("Fichier introuvable dans le stockage.");
    if (createHash("sha256").update(octets).digest("hex") !== v.sha256) return echec("Empreinte du fichier relu différente de celle du dépôt.");
    const verdict = await analyserFlux(reglage.adresse, new Blob([octets as Uint8Array<ArrayBuffer>]).stream());
    if (verdict.saine) {
      await conclure("saine", null);
      return "saine";
    }
    await conclure("infectee", verdict.signature);
    return "infectee";
  } catch (e) {
    return echec(e instanceof Error ? e.message : String(e));
  }
}

/** Reprend les fichiers du relevé encore en attente (échéancier). */
export async function analyserFichiersReleveEnAttente(sql: Sql, stockage: Stockage, reglage: ReglageAntivirus, limite = 50): Promise<number> {
  const l = await sql<{ id: string }[]>`
    select id from releve_fichier where etat_analyse = 'en_attente' and essais_analyse < ${ESSAIS_MAX} order by recu_le limit ${limite}`;
  for (const x of l) await analyserFichierReleve(sql, stockage, reglage, x.id);
  return l.length;
}

// ─── Synchronisation ───────────────────────────────────────────────────────

export type ResultatConstat = {
  etablissement: string;
  point: string;
  resultat: "enregistre" | "identique" | "ecarte" | "conflit";
  revision: number;
  /** Ce que le serveur tient pour ce point (conflit, ou version gardée après arbitrage). */
  serveur?: ConstatServeur;
};

export type BilanSynchronisation = {
  constats: ResultatConstat[];
  conflits: number;
  jalons: number;
  signatures: number;
  alertes: number;
  mesures: number;
  presences: number;
  documents_demandes: number;
  etats_documents: number;
  /** Procès-verbaux demandés, à produire après la réponse (retirés avant l'envoi à la tablette). */
  documents: string[];
};

export async function synchroniser(ctx: Contexte, reference: string, brut: unknown): Promise<BilanSynchronisation> {
  const { sql } = ctx;
  const f = await missionPourReleve(sql, ctx.compte, reference);
  const lu = schemaSynchronisation.safeParse(brut);
  if (!lu.success) throw new ErreurMetier(lu.error.issues[0]?.message ?? "Relevé illisible : rechargez la page en ligne.");
  const s = lu.data;
  for (const j of s.jalons) etablissementDe(f, j.etablissement);
  for (const k of s.constats) pointDe(f, k.etablissement, k.point);
  for (const g of s.signatures) etablissementDe(f, g.etablissement);
  for (const a of s.alertes) etablissementDe(f, a.etablissement);
  for (const m of s.mesures) etablissementDe(f, m.etablissement);
  for (const x of s.presences) {
    etablissementDe(f, x.etablissement);
    jourDeTablette(f, x.notee_le, ctx.jour, ctx.fuseau, "Une présence");
  }
  for (const d of s.documents) {
    etablissementDe(f, d.etablissement);
    jourDeTablette(f, d.demande_le, ctx.jour, ctx.fuseau, "Un document demandé");
  }
  for (const e of s.etats_documents) jourDeTablette(f, e.note_le, ctx.jour, ctx.fuseau, "L'état d'un document demandé");

  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${"releve:" + f.id}))`;
    let jalons = 0;
    for (const j of s.jalons) {
      const r = await tx`
        insert into visite_jalon (mission_id, etablissement_id, jalon, fait_le, fait_par, latitude, longitude, precision_m, position_refusee)
        values (${f.id}, ${j.etablissement}, ${j.jalon}, ${j.fait_le}, ${ctx.compte.id},
                ${j.position ? j.position.latitude.toFixed(6) : null}, ${j.position ? j.position.longitude.toFixed(6) : null},
                ${j.position ? Math.round(j.position.precision) : null}, ${j.position_refusee})
        on conflict do nothing`;
      jalons += r.count;
    }

    const courants = await constatsCourants(tx, f.id);
    const resultats: ResultatConstat[] = [];
    let arbitrages = 0;
    for (const k of s.constats) {
      const cle = `${k.etablissement}|${k.point}`;
      const c = courants.get(cle) ?? null;
      const courant: Courant | null = c ? { revision: c.revision, statut: c.statut, gravite: c.gravite, commentaire: c.commentaire } : null;
      const d = decider(k, courant);
      if (d.quoi === "refus") throw new ErreurMetier(d.message);
      const base = { etablissement: k.etablissement, point: k.point, revision: d.revision };
      if (d.quoi === "enregistrer" || d.quoi === "ecarter") {
        const [x] = await tx<{ saisi_le: Date }[]>`
          insert into constat (mission_id, etablissement_id, point, revision, statut, gravite, commentaire, saisi_le, saisi_par, arbitrage)
          values (${f.id}, ${k.etablissement}, ${k.point}, ${d.quoi === "enregistrer" ? d.revision : null}, ${k.statut}, ${k.gravite},
                  ${k.commentaire || null}, ${k.saisi_le}, ${ctx.compte.id},
                  ${d.quoi === "ecarter" ? "serveur" : k.resolution === "mienne" ? "mienne" : null})
          returning saisi_le`;
        if (k.resolution) arbitrages++;
        if (d.quoi === "enregistrer") {
          courants.set(cle, {
            etablissement: k.etablissement,
            point: k.point,
            revision: d.revision,
            statut: k.statut,
            gravite: k.gravite,
            commentaire: k.commentaire,
            saisi_le: x!.saisi_le.toISOString(),
            saisi_par: [ctx.compte.prenom, ctx.compte.nom].filter(Boolean).join(" "),
          });
          resultats.push({ ...base, resultat: "enregistre" });
        } else {
          resultats.push({ ...base, resultat: "ecarte", serveur: sansCle(c!) });
        }
      } else if (d.quoi === "identique") {
        resultats.push({ ...base, resultat: "identique" });
      } else {
        resultats.push({ ...base, resultat: "conflit", serveur: sansCle(c!) });
      }
    }

    // Alertes et mesures avant les signatures : celles du procès-verbal s'y rattachent.
    const actions = await inscrireActionsImmediates(tx, ctx, f, s);

    let signatures = 0;
    for (const g of s.signatures) {
      if (g.fichier) {
        const [x] = await tx<{ n: number }[]>`
          select count(*)::int as n from releve_fichier
          where id = ${g.fichier} and mission_id = ${f.id} and etablissement_id = ${g.etablissement} and nature = 'signature'`;
        if (x!.n === 0) throw new ErreurMetier("L'image d'une signature n'est pas encore arrivée : synchronisez de nouveau.");
      }
      const r = await tx`
        insert into visite_signature (id, mission_id, etablissement_id, objet, mesure_id, role, nom, qualite, refus, motif_refus, fichier_id, signee_le, recueillie_par)
        values (${g.id}, ${f.id}, ${g.etablissement}, ${g.objet}, ${g.mesure}, ${g.role}, ${g.nom}, ${g.qualite}, ${g.refus}, ${g.motif_refus || null},
                ${g.fichier}, ${g.signee_le}, ${ctx.compte.id})
        on conflict (id) do nothing`;
      signatures += r.count;
    }
    const pv = await demanderProcesVerbaux(tx, ctx, f, actions.mesures);

    // Présents (une personne une fois par réunion, même notée par deux tablettes), documents demandés, puis leurs états.
    let presences = 0;
    for (const x of s.presences) {
      const r = await tx`
        insert into visite_presence (id, mission_id, etablissement_id, reunion, partie, nom, qualite, notee_le, notee_par)
        values (${x.id}, ${f.id}, ${x.etablissement}, ${x.reunion}, ${x.partie}, ${x.nom}, ${x.qualite}, ${x.notee_le}, ${ctx.compte.id})
        on conflict do nothing`;
      presences += r.count;
    }
    let documentsDemandes = 0;
    for (const d of s.documents) {
      const r = await tx`
        insert into visite_document (id, mission_id, etablissement_id, intitule, demande_le, demande_par)
        values (${d.id}, ${f.id}, ${d.etablissement}, ${d.intitule}, ${d.demande_le}, ${ctx.compte.id})
        on conflict (id) do nothing`;
      documentsDemandes += r.count;
    }
    let etatsDocuments = 0;
    for (const e of s.etats_documents) {
      const [d] = await tx`select 1 from visite_document where id = ${e.document} and mission_id = ${f.id}`;
      if (!d) throw new ErreurMetier("Un document demandé n'est pas encore arrivé : synchronisez de nouveau.");
      const r = await tx`
        insert into visite_document_etat (id, document_id, etat, observation, note_le, note_par)
        values (${e.id}, ${e.document}, ${e.etat}, ${e.observation}, ${e.note_le}, ${ctx.compte.id})
        on conflict (id) do nothing`;
      etatsDocuments += r.count;
    }

    const conflits = resultats.filter((r) => r.resultat === "conflit").length;
    const enregistres = resultats.filter((r) => r.resultat === "enregistre").length;
    const alertes = actions.alertes.length;
    const mesures = actions.mesures.length;
    if (jalons || enregistres || conflits || arbitrages || signatures || alertes || mesures || presences || documentsDemandes || etatsDocuments) {
      await journaliser(tx, [
        ...pv.evenements,
        {
          action: "inspection",
          compteId: ctx.compte.id,
          adresseIp: ctx.adresseIp,
          entite: "mission",
          entiteId: f.id,
          details: {
            geste: "synchronisation",
            jalons,
            constats: enregistres,
            conflits,
            arbitrages,
            signatures,
            alertes,
            mesures,
            presences,
            documents_demandes: documentsDemandes,
            etats_documents: etatsDocuments,
          },
        },
        ...(await avancerMission(tx, f.id, { compteId: ctx.compte.id, jour: ctx.jour, adresseIp: ctx.adresseIp ?? null })),
      ]);
    }
    return {
      constats: resultats,
      conflits,
      jalons,
      signatures,
      alertes,
      mesures,
      presences,
      documents_demandes: documentsDemandes,
      etats_documents: etatsDocuments,
      documents: pv.documents,
    };
  });
}

function sansCle(c: ConstatServeur & { etablissement: string; point: string }): ConstatServeur {
  const { etablissement: _e, point: _p, ...x } = c;
  return x;
}

// ─── Lecture du relevé (fiche de la mission) ───────────────────────────────

export type ReleveEtablissement = {
  constats: (ConstatServeur & { point: string; ecartees: number })[];
  jalons: { jalon: Jalon; fait_le: Date; par: string; position: { latitude: number; longitude: number; precision: number | null } | null; refusee: boolean }[];
  photos: { point: string; n: number; enAttente: number; bloquees: number }[];
  signatures: { nom: string; qualite: string; refus: boolean; motif: string | null; signee_le: Date; par: string }[];
  presences: (PresenceSite & { notee_le: Date; par: string })[];
  documents: DocumentSite[];
};

/** Le relevé synchronisé d'une mission, par établissement (les droits de lecture sont vérifiés par l'appelant). */
export async function releveDeMission(sql: Sql, missionId: string): Promise<Map<string, ReleveEtablissement>> {
  const courants = await constatsCourants(sql, missionId);
  const ecartees = await sql<{ etablissement_id: string; point: string; n: number }[]>`
    select etablissement_id, point, count(*)::int as n from constat
    where mission_id = ${missionId} and revision is null group by etablissement_id, point`;
  const jalons = await sql<{ etablissement_id: string; jalon: Jalon; fait_le: Date; par: string; latitude: string | null; longitude: string | null; precision_m: number | null; position_refusee: boolean }[]>`
    select j.etablissement_id, j.jalon, j.fait_le, concat_ws(' ', c.prenom, c.nom) as par, j.latitude, j.longitude, j.precision_m, j.position_refusee
    from visite_jalon j join compte c on c.id = j.fait_par where j.mission_id = ${missionId}
    order by array_position(array['ouverture', 'visite', 'retour', 'huis_clos', 'cloture'], j.jalon)`;
  const photos = await sql<{ etablissement_id: string; point: string; n: number; en_attente: number; bloquees: number }[]>`
    select etablissement_id, point, count(*)::int as n,
           count(*) filter (where etat_analyse = 'en_attente')::int as en_attente,
           count(*) filter (where etat_analyse = 'infectee')::int as bloquees
    from releve_fichier where mission_id = ${missionId} and nature = 'photo' group by etablissement_id, point`;
  const signatures = await sql<{ etablissement_id: string; nom: string; qualite: string; refus: boolean; motif_refus: string | null; signee_le: Date; par: string }[]>`
    select s.etablissement_id, s.nom, s.qualite, s.refus, s.motif_refus, s.signee_le, concat_ws(' ', c.prenom, c.nom) as par
    from visite_signature s join compte c on c.id = s.recueillie_par where s.mission_id = ${missionId} and s.objet = 'cloture' order by s.signee_le`;

  const r = new Map<string, ReleveEtablissement>();
  const de = (e: string) => {
    let x = r.get(e);
    if (!x) r.set(e, (x = { constats: [], jalons: [], photos: [], signatures: [], presences: [], documents: [] }));
    return x;
  };
  for (const k of courants.values()) {
    de(k.etablissement).constats.push({
      ...sansCle(k),
      point: k.point,
      ecartees: ecartees.find((x) => x.etablissement_id === k.etablissement && x.point === k.point)?.n ?? 0,
    });
  }
  for (const j of jalons) {
    de(j.etablissement_id).jalons.push({
      jalon: j.jalon,
      fait_le: j.fait_le,
      par: j.par,
      position: j.latitude && j.longitude ? { latitude: Number(j.latitude), longitude: Number(j.longitude), precision: j.precision_m } : null,
      refusee: j.position_refusee,
    });
  }
  for (const p of photos) de(p.etablissement_id).photos.push({ point: p.point, n: p.n, enAttente: p.en_attente, bloquees: p.bloquees });
  for (const s of signatures) {
    de(s.etablissement_id).signatures.push({ nom: s.nom, qualite: s.qualite, refus: s.refus, motif: s.motif_refus, signee_le: s.signee_le, par: s.par });
  }
  for (const [e, x] of await presencesEtDocuments(sql, missionId)) Object.assign(de(e), x);
  return r;
}

// ─── Lecture d'une photo du relevé (rapport, fiche de la mission) ──────────

/** URL signée (60 s) d'une photo saine (ou non analysée, instance sans antivirus) du relevé, lecture journalisée ; hors des droits de l'inspection, introuvable. */
export async function urlPhotoReleve(ctx: { sql: Sql; stockage: Stockage; compte: Compte; adresseIp?: string | null }, id: string): Promise<string> {
  if (!peutVoirInspection(ctx.compte)) throw new Introuvable();
  const [f] = await ctx.sql<{ id: string; mission_id: string; reference: string; point: string; cle_stockage: string; type_mime: string; etat_analyse: string; nom: string }[]>`
    select f.id, f.mission_id, m.reference, f.point, f.cle_stockage, f.type_mime, f.etat_analyse, e.nom
    from releve_fichier f join mission m on m.id = f.mission_id join etablissement e on e.id = f.etablissement_id
    where f.id = ${id} and f.nature = 'photo'`;
  if (!f) throw new Introuvable();
  if (f.etat_analyse === "en_attente") throw new ErreurMetier("Cette photo est en cours d'analyse antivirus : réessayez dans une minute.");
  if (f.etat_analyse !== "saine" && f.etat_analyse !== "non_analysee") throw new ErreurMetier("L'antivirus a bloqué cette photo : elle ne peut pas être ouverte.");
  await journaliser(ctx.sql, {
    action: "telechargement",
    compteId: ctx.compte.id,
    adresseIp: ctx.adresseIp ?? null,
    entite: "mission",
    entiteId: f.mission_id,
    details: { reference: f.reference, photo: f.id, point: f.point, etablissement: f.nom },
  });
  const nom = `${slugMission(f.reference)}-${f.point}-${f.id.slice(0, 8)}.${f.type_mime === "image/png" ? "png" : "jpg"}`;
  return ctx.stockage.urlLecture(f.cle_stockage, { nom, type: f.type_mime, duree: 60 });
}
