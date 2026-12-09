import "server-only";
import type postgres from "postgres";
import { z } from "zod";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { formatDate } from "@/lib/format";
import { journaliser, type Evenement } from "@/lib/journal";
import { preparerDossier } from "@/modules/circuits/moteur";
import { schemaParametre, type Parametre } from "@/modules/inspection/regles";
import {
  chevauche,
  controlerEquipe,
  etatPreparation,
  FORMATS,
  referenceMission,
  trimestreDe,
  validationRequise,
  type EtablissementCandidat,
  type Format,
  type StatutMission,
} from "@/modules/inspection/programmation";
import { parametreEnVigueur } from "@/modules/inspection/parametrage";
import type { Auteur } from "@/modules/referentiels/saisie";

// Missions d'inspection (migration 0013). Programmée par l'inspection (droit
// inspection.programmer), une mission attend la validation du directeur de
// l'inspection (inspection.valider), sauf les types dispensés par les
// réglages quand le programme de l'année est signé. Validée, elle ouvre son
// dossier (fonction ri, circuit des réglages sous lesquels elle a été
// programmée), dans la même transaction ; renvoyée, elle se corrige et se
// soumet de nouveau ; non validée, elle s'annule (jamais effacée). Les
// droits sont vérifiés par l'appelant ; ici, l'état attendu, les réglages et
// la cohérence (équipe, dates, établissements).

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export type Personne = { id: string; nom: string };
export type EtablissementMission = { id: string; nom: string; categorie: string; commune: string | null };

export type LigneMission = {
  id: string;
  reference: string;
  type: string;
  type_libelle: string;
  format: Format | null;
  debut: string;
  fin: string;
  statut: StatutMission;
  motif: string | null;
  dossier: { numero: string; etape: string; etapeLibelle: string; statut: string } | null;
  etablissements: EtablissementMission[];
  equipe: Personne[];
};

export type FicheMission = LigneMission & {
  parametre: { id: string; numero: number; parametre: Parametre };
  creeLe: Date;
  creePar: string | null;
  valideLe: Date | null;
  validePar: string | null;
  faits: Map<string, { le: Date; par: string | null }>;
};

const nom = (prenom: string | null, n: string) => [prenom, n].filter(Boolean).join(" ");

async function lignes(sql: Executeur, filtre: { reference?: string; depuis?: string; jusqua?: string; compte?: string }): Promise<(LigneMission & { parametre_inspection_id: string; cree_le: Date; cree_par: string | null; valide_le: Date | null; valide_par: string | null })[]> {
  const l = await sql<
    (Omit<LigneMission, "dossier" | "etablissements" | "equipe"> & {
      parametre_inspection_id: string;
      cree_le: Date;
      cree_par: string | null;
      valide_le: Date | null;
      valide_par: string | null;
      numero: string | null;
      etape_code: string | null;
      etape_libelle: string | null;
      dossier_statut: string | null;
      etablissements: EtablissementMission[];
      equipe: Personne[];
    })[]
  >`
    select m.id, m.reference, m.type, coalesce(t.libelle, m.type) as type_libelle, m.format, m.debut, m.fin, m.statut, m.motif,
           m.parametre_inspection_id, m.cree_le, nullif(concat_ws(' ', cc.prenom, cc.nom), '') as cree_par,
           m.valide_le, nullif(concat_ws(' ', cv.prenom, cv.nom), '') as valide_par,
           d.numero, d.etape_code, d.statut as dossier_statut,
           (select x->>'libelle' from circuit_version cv, jsonb_array_elements(cv.definition->'etapes') x
             where cv.id = d.circuit_version_id and x->>'code' = d.etape_code) as etape_libelle,
           coalesce((select json_agg(json_build_object('id', e.id, 'nom', e.nom, 'categorie', e.categorie, 'commune', e.commune) order by me.ordre)
                     from mission_etablissement me join etablissement e on e.id = me.etablissement_id where me.mission_id = m.id), '[]') as etablissements,
           coalesce((select json_agg(json_build_object('id', c.id, 'nom', concat_ws(' ', c.prenom, c.nom)) order by q.ordre)
                     from mission_equipe q join compte c on c.id = q.compte_id where q.mission_id = m.id), '[]') as equipe
    from mission m
    left join nomenclature t on t.liste = 'type_inspection' and t.code = m.type
    left join dossier d on d.id = m.dossier_id
    left join compte cc on cc.id = m.cree_par
    left join compte cv on cv.id = m.valide_par
    where true
      ${filtre.reference ? sql`and m.reference = ${filtre.reference}` : sql``}
      ${filtre.depuis ? sql`and m.fin >= ${filtre.depuis}` : sql``}
      ${filtre.jusqua ? sql`and m.debut <= ${filtre.jusqua}` : sql``}
      ${filtre.compte ? sql`and exists (select 1 from mission_equipe q where q.mission_id = m.id and q.compte_id = ${filtre.compte})` : sql``}
    order by m.debut, m.reference`;
  return l.map(({ numero, etape_code, etape_libelle, dossier_statut, ...x }) => ({
    ...x,
    dossier: numero ? { numero, etape: etape_code!, etapeLibelle: etape_libelle ?? etape_code!, statut: dossier_statut! } : null,
  }));
}

/** Missions qui recouvrent une période (toutes si elle n'est pas donnée). */
export async function listeMissions(sql: Sql, f: { depuis?: string; jusqua?: string } = {}): Promise<LigneMission[]> {
  return lignes(sql, f);
}

export async function ficheMission(sql: Executeur, reference: string): Promise<FicheMission | null> {
  const [m] = await lignes(sql, { reference });
  if (!m) return null;
  const [v] = await sql<{ id: string; numero: number; contenu: unknown }[]>`
    select id, numero, contenu from parametre_inspection where id = ${m.parametre_inspection_id}`;
  const faits = await sql<{ point: string; fait_le: Date; par: string | null }[]>`
    select p.point, p.fait_le, nullif(concat_ws(' ', c.prenom, c.nom), '') as par
    from mission_preparation p left join compte c on c.id = p.fait_par where p.mission_id = ${m.id}`;
  return {
    ...m,
    parametre: { id: v!.id, numero: v!.numero, parametre: schemaParametre.parse(v!.contenu) },
    creeLe: m.cree_le,
    creePar: m.cree_par,
    valideLe: m.valide_le,
    validePar: m.valide_par,
    faits: new Map(faits.map((x) => [x.point, { le: x.fait_le, par: x.par }])),
  };
}

/** Agents qui peuvent être désignés dans une équipe (droit inspection.inspecter, au jour dit). */
export async function inspecteurs(sql: Executeur, jour: string): Promise<Personne[]> {
  const l = await sql<{ id: string; nom: string; prenom: string | null }[]>`
    select distinct c.id, c.nom, c.prenom
    from compte c
    join affectation a on a.compte_id = c.id
    join role r on r.id = a.role_id
    join role_droit d on d.role_id = r.id
    where c.actif and c.espace = 'agents' and r.actif and d.droit = 'inspection.inspecter'
      and a.debut <= ${jour} and (a.fin is null or a.fin >= ${jour})
    order by c.nom, c.prenom`;
  return l.map((x) => ({ id: x.id, nom: nom(x.prenom, x.nom) }));
}

export type Occupation = { reference: string; debut: string; fin: string };

/** Missions non annulées des agents, qui finissent à partir d'un jour donné. */
export async function occupations(sql: Executeur, depuis: string, sauf: string | null = null): Promise<Map<string, Occupation[]>> {
  const l = await sql<(Occupation & { compte_id: string })[]>`
    select q.compte_id, m.reference, m.debut, m.fin
    from mission_equipe q join mission m on m.id = q.mission_id
    where m.statut <> 'annulee' and m.fin >= ${depuis} and m.id is distinct from ${sauf}
    order by m.debut`;
  const r = new Map<string, Occupation[]>();
  for (const x of l) r.set(x.compte_id, [...(r.get(x.compte_id) ?? []), { reference: x.reference, debut: x.debut, fin: x.fin }]);
  return r;
}

/**
 * Écarts critiques et majeurs du dernier rapport approuvé de l'établissement
 * `e` : la note de risque relatif est « issue de l'inspection précédente ».
 */
export function ecartsDuDernierRapport(sql: Executeur) {
  return sql`
    select r.id,
      (select count(*)::int from ecart_inspection x where x.rapport_id = r.id and x.gravite = 'critique') as critiques,
      (select count(*)::int from ecart_inspection x where x.rapport_id = r.id and x.gravite = 'majeur') as majeurs
    from rapport_inspection r
    where r.etablissement_id = e.id and r.approuve_le is not null
    order by r.approuve_le desc
    limit 1`;
}

/**
 * Établissements actifs, avec leur dernière mission validée passée, l'existence
 * d'une mission à venir, l'inspection de suivi décidée et le contrôle sur place
 * d'une décision qui attendent encore leur mission de suivi, et les écarts de
 * leur dernier rapport approuvé.
 */
export async function candidats(sql: Executeur, jour: string): Promise<(EtablissementCandidat & { commune: string | null })[]> {
  return sql<(EtablissementCandidat & { commune: string | null })[]>`
    select e.id, e.nom, e.categorie, e.commune, e.niveau_risque as niveau,
      (select max(m.fin) from mission m join mission_etablissement me on me.mission_id = m.id
        where me.etablissement_id = e.id and m.statut = 'validee' and m.fin < ${jour}) as derniere,
      exists (select 1 from mission m join mission_etablissement me on me.mission_id = m.id
        where me.etablissement_id = e.id and m.statut <> 'annulee' and m.fin >= ${jour}) as "aVenir",
      (select min(d.suivi_le) from decision_inspection d join rapport_inspection r on r.id = d.rapport_id
        where r.etablissement_id = e.id and d.nature = 'suivi' and d.statut = 'decidee'
          and not exists (select 1 from mission m join mission_etablissement me on me.mission_id = m.id
            where me.etablissement_id = e.id and m.type = 'SUIVI' and m.statut <> 'annulee' and m.cree_le >= d.cree_le)) as suivi,
      (select min(x.echeance_controle) from suite_decision x join decision_inspection d on d.id = x.decision_id
        join rapport_inspection r on r.id = d.rapport_id
        where r.etablissement_id = e.id and x.verification and x.controle_le is null and x.echeance_controle is not null
          and not exists (select 1 from mission m join mission_etablissement me on me.mission_id = m.id
            where me.etablissement_id = e.id and m.type = 'SUIVI' and m.statut <> 'annulee' and m.cree_le >= d.cree_le)) as controle,
      case when der.id is null then null else json_build_object('critiques', der.critiques, 'majeurs', der.majeurs) end as ecarts
    from etablissement e
    left join lateral (${ecartsDuDernierRapport(sql)}) der on true
    where e.statut = 'actif'
    order by e.nom`;
}

const jourIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date invalide.");
const schemaSaisie = z.object({
  etablissements: z.array(z.uuid()).min(1, "Choisissez au moins un établissement.").max(20, "Vingt établissements au plus par mission."),
  type: z.string().min(1, "Choisissez le type d'inspection.").max(40),
  equipe: z.array(z.uuid()).min(1, "Choisissez au moins un inspecteur.").max(20),
  debut: jourIso,
  fin: jourIso,
  soumettre: z.boolean(),
});
export type SaisieMission = z.input<typeof schemaSaisie>;

/** Contrôles communs à la programmation et à la correction d'une mission. */
async function controler(tx: Tx, brut: unknown, jour: string, sauf: string | null): Promise<{ s: z.output<typeof schemaSaisie>; p: { id: string; numero: number; parametre: Parametre }; avertissements: string[] }> {
  const r = schemaSaisie.safeParse(brut);
  if (!r.success) throw new ErreurMetier(r.error.issues[0]?.message ?? "Saisie incomplète.");
  const s = r.data;
  if (new Set(s.etablissements).size !== s.etablissements.length || new Set(s.equipe).size !== s.equipe.length) {
    throw new ErreurMetier("Un établissement ou un inspecteur est choisi deux fois.");
  }
  const p = await parametreEnVigueur(tx);
  if (!p) throw new ErreurMetier("Aucun réglage d'inspection en vigueur : publiez-les d'abord (Paramétrage → Grilles d'inspection).");
  if (s.debut < jour) throw new ErreurMetier("La mission ne peut pas commencer dans le passé.");
  if (s.fin < s.debut) throw new ErreurMetier("La fin de la mission précède son début.");
  if (s.fin > ajouterJoursSimple(s.debut, 60)) throw new ErreurMetier("Une mission dure soixante jours au plus.");
  const [t] = await tx<{ actif: boolean }[]>`select actif from nomenclature where liste = 'type_inspection' and code = ${s.type}`;
  if (!t?.actif) throw new ErreurMetier("Type d'inspection inconnu ou retiré (Paramétrage → Nomenclatures).");

  const etabs = await tx<{ id: string; nom: string; categorie: string; statut: string }[]>`
    select id, nom, categorie, statut from etablissement where id in ${tx(s.etablissements)}`;
  if (etabs.length !== s.etablissements.length) throw new ErreurMetier("Un établissement choisi n'existe plus.");
  for (const e of etabs) {
    if (e.statut !== "actif") throw new ErreurMetier(`« ${e.nom} » n'est pas actif.`);
    if (!p.parametre.grilles[e.categorie]) {
      throw new ErreurMetier(`« ${e.nom} » : pas de grille pour sa catégorie (Paramétrage → Grilles d'inspection).`);
    }
  }

  const possibles = new Map((await inspecteurs(tx, jour)).map((x) => [x.id, x.nom]));
  for (const c of s.equipe) if (!possibles.has(c)) throw new ErreurMetier("Un membre de l'équipe n'est pas inspecteur (droit « Être désigné dans l'équipe »).");
  const avertissements: string[] = [];
  const regle = controlerEquipe(p.parametre, s.equipe.length);
  if (regle?.bloquant) throw new ErreurMetier(regle.message);
  if (regle) avertissements.push(regle.message);
  const pris = await occupations(tx, s.debut, sauf);
  for (const c of s.equipe) {
    const o = (pris.get(c) ?? []).find((x) => chevauche(x, s));
    if (o) throw new ErreurMetier(`${possibles.get(c)} est déjà en mission ${o.reference} du ${formatDate(o.debut)} au ${formatDate(o.fin)}.`);
  }
  return { s, p, avertissements };
}

function ajouterJoursSimple(j: string, n: number): string {
  const d = new Date(`${j}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

async function programmeSigne(tx: Tx, annee: number): Promise<boolean> {
  const [x] = await tx<{ n: number }[]>`select count(*)::int as n from programme_inspection where annee = ${annee} and statut = 'valide'`;
  return x!.n > 0;
}

async function composer(tx: Tx, missionId: string, s: z.output<typeof schemaSaisie>) {
  await tx`delete from mission_etablissement where mission_id = ${missionId}`;
  await tx`delete from mission_equipe where mission_id = ${missionId}`;
  await tx`insert into mission_etablissement ${tx(s.etablissements.map((e, i) => ({ mission_id: missionId, etablissement_id: e, ordre: i })))}`;
  await tx`insert into mission_equipe ${tx(s.equipe.map((c, i) => ({ mission_id: missionId, compte_id: c, ordre: i })))}`;
}

const trace = (qui: Auteur, id: string, details: Record<string, unknown>): Evenement => ({
  action: "inspection",
  compteId: qui.compteId,
  adresseIp: qui.adresseIp,
  entite: "mission",
  entiteId: id,
  details,
});

/**
 * Validation : ouvre le dossier de la mission (circuit des réglages sous
 * lesquels elle a été programmée), dans la transaction en cours.
 */
async function ouvrirLeDossier(tx: Tx, qui: Auteur, missionId: string, jour: string): Promise<{ numero: string; evenement: Evenement }> {
  const m = await ficheMission(tx, (await tx<{ reference: string }[]>`select reference from mission where id = ${missionId}`)[0]!.reference);
  const circuit = m!.parametre.parametre.circuit;
  if (!circuit) throw new ErreurMetier("Les réglages de cette mission ne désignent pas de circuit des missions (Paramétrage → Grilles d'inspection).");
  const [c] = await tx<{ fonction: string }[]>`select fonction from circuit where code = ${circuit}`;
  if (c?.fonction !== "ri") throw new ErreurMetier(`Le circuit des missions « ${circuit} » n'est pas un circuit de l'inspection.`);
  const noms = m!.etablissements.map((e) => e.nom);
  const d = await preparerDossier(tx, {
    circuitCode: circuit,
    objet: `Mission ${m!.reference} · ${noms.join(", ")}`.slice(0, 500),
    donnees: {
      mission: m!.reference,
      type: m!.type_libelle,
      etablissements: noms.join(", "),
      equipe: m!.equipe.map((x, i) => `${x.nom}${i === 0 ? " (principal)" : ""}`).join(", "),
      debut: formatDate(m!.debut),
      fin: formatDate(m!.fin),
    },
    etablissementId: m!.etablissements[0]?.id ?? null,
    dateDepot: jour,
    compteId: qui.compteId,
    adresseIp: qui.adresseIp,
  });
  await tx`update mission set statut = 'validee', dossier_id = ${d.id}, valide_le = now(), valide_par = ${qui.compteId}, motif = null where id = ${missionId}`;
  return { numero: d.numero, evenement: d.evenement };
}

export async function programmerMission(
  sql: Sql,
  qui: Auteur,
  saisie: unknown,
  jour: string,
): Promise<{ reference: string; statut: StatutMission; avertissements: string[] }> {
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('inspection:missions'))`;
    const { s, p, avertissements } = await controler(tx, saisie, jour, null);
    const annee = Number(s.debut.slice(0, 4));
    const trimestre = trimestreDe(s.debut);
    const [n] = await tx<{ dernier: number }[]>`
      insert into compteur_mission (annee, trimestre, dernier) values (${annee}, ${trimestre}, 1)
      on conflict (annee, trimestre) do update set dernier = compteur_mission.dernier + 1
      returning dernier`;
    const reference = referenceMission(annee, trimestre, n!.dernier);
    const [m] = await tx<{ id: string }[]>`
      insert into mission (reference, annee, trimestre, type, debut, fin, parametre_inspection_id, cree_par)
      values (${reference}, ${annee}, ${trimestre}, ${s.type}, ${s.debut}, ${s.fin}, ${p.id}, ${qui.compteId})
      returning id`;
    await composer(tx, m!.id, s);
    const evts: Evenement[] = [
      trace(qui, m!.id, { operation: "programmation", reference, type: s.type, debut: s.debut, fin: s.fin, etablissements: s.etablissements.length, equipe: s.equipe.length, reglages: p.numero }),
    ];
    let statut: StatutMission = "a_valider";
    if (!validationRequise(p.parametre, s.type, await programmeSigne(tx, annee), s.soumettre)) {
      const d = await ouvrirLeDossier(tx, qui, m!.id, jour);
      statut = "validee";
      evts.push(d.evenement, trace(qui, m!.id, { operation: "validation", reference, dossier: d.numero, sans_validation: true }));
    }
    await journaliser(tx, evts);
    return { reference, statut, avertissements };
  });
}

async function verrouiller(tx: Tx, reference: string, attendus: StatutMission[]): Promise<{ id: string; statut: StatutMission; debut: string }> {
  const [m] = await tx<{ id: string; statut: StatutMission; debut: string }[]>`
    select id, statut, debut from mission where reference = ${reference} for update`;
  if (!m) throw new Introuvable();
  if (!attendus.includes(m.statut)) throw new ErreurMetier("La mission a changé entre-temps : rechargez la page avant d'agir.");
  return m;
}

/** Correction d'une mission à valider ou à revoir : elle repart à la validation du directeur. */
export async function corrigerMission(sql: Sql, qui: Auteur, reference: string, saisie: unknown, jour: string): Promise<{ avertissements: string[] }> {
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('inspection:missions'))`;
    const m = await verrouiller(tx, reference, ["a_valider", "a_revoir"]);
    const { s, avertissements } = await controler(tx, saisie, jour, m.id);
    const avant = await ficheMission(tx, reference);
    if (Number(s.debut.slice(0, 4)) !== Number(avant!.debut.slice(0, 4)) || trimestreDe(s.debut) !== trimestreDe(avant!.debut)) {
      throw new ErreurMetier("La référence d'une mission tient à son trimestre : pour un autre trimestre, annulez-la et programmez-en une autre.");
    }
    await tx`update mission set type = ${s.type}, debut = ${s.debut}, fin = ${s.fin}, statut = 'a_valider' where id = ${m.id}`;
    await composer(tx, m.id, s);
    await journaliser(tx, trace(qui, m.id, { operation: "correction", reference, type: s.type, debut: s.debut, fin: s.fin, etablissements: s.etablissements.length, equipe: s.equipe.length }));
    return { avertissements };
  });
}

export async function validerMission(sql: Sql, qui: Auteur, reference: string, jour: string): Promise<string> {
  return sql.begin(async (tx) => {
    const m = await verrouiller(tx, reference, ["a_valider"]);
    if (m.debut < jour) throw new ErreurMetier("La date de début est passée : renvoyez la mission pour qu'elle soit reprogrammée.");
    const d = await ouvrirLeDossier(tx, qui, m.id, jour);
    await journaliser(tx, [d.evenement, trace(qui, m.id, { operation: "validation", reference, dossier: d.numero })]);
    return d.numero;
  });
}

export async function renvoyerMission(sql: Sql, qui: Auteur, reference: string, motif: string): Promise<void> {
  const x = motif.trim();
  if (x.length < 3) throw new ErreurMetier("Indiquez ce qui est à revoir.");
  if (x.length > 2000) throw new ErreurMetier("Motif : 2 000 caractères au plus.");
  await sql.begin(async (tx) => {
    const m = await verrouiller(tx, reference, ["a_valider"]);
    await tx`update mission set statut = 'a_revoir', motif = ${x} where id = ${m.id}`;
    await journaliser(tx, trace(qui, m.id, { operation: "renvoi", reference, motif: x }));
  });
}

export async function annulerMission(sql: Sql, qui: Auteur, reference: string, motif: string): Promise<void> {
  const x = motif.trim();
  if (x.length < 3) throw new ErreurMetier("Indiquez le motif de l'annulation.");
  if (x.length > 2000) throw new ErreurMetier("Motif : 2 000 caractères au plus.");
  await sql.begin(async (tx) => {
    const m = await verrouiller(tx, reference, ["a_valider", "a_revoir"]);
    await tx`update mission set statut = 'annulee', motif = ${x} where id = ${m.id}`;
    await journaliser(tx, trace(qui, m.id, { operation: "annulation", reference, motif: x }));
  });
}

export async function choisirFormat(sql: Sql, qui: Auteur, reference: string, format: string): Promise<void> {
  if (!(FORMATS as readonly string[]).includes(format)) throw new ErreurMetier("Format inconnu.");
  await sql.begin(async (tx) => {
    const m = await verrouiller(tx, reference, ["a_valider", "a_revoir", "validee"]);
    await tx`update mission set format = ${format} where id = ${m.id}`;
    await journaliser(tx, trace(qui, m.id, { operation: "format", reference, format }));
  });
}

/** Un point de préparation fait : horodaté, journalisé, définitif. */
export async function cocherPreparation(sql: Sql, qui: Auteur, reference: string, point: string): Promise<void> {
  await sql.begin(async (tx) => {
    const m = await verrouiller(tx, reference, ["a_valider", "a_revoir", "validee"]);
    const f = await ficheMission(tx, reference);
    const prevu = f!.parametre.parametre.preparation.find((x) => x.code === point);
    if (!prevu || point === "format") throw new ErreurMetier("Ce point n'est pas prévu par les réglages de la mission.");
    if (f!.faits.has(point)) throw new ErreurMetier("Ce point est déjà fait.");
    await tx`insert into mission_preparation (mission_id, point, fait_par) values (${m.id}, ${point}, ${qui.compteId})`;
    await journaliser(tx, trace(qui, m.id, { operation: "preparation", reference, point, libelle: prevu.libelle }));
  });
}

/** Résumé de la préparation d'une mission (étiquette « Prête » / « Départ bloqué »). */
export function preparation(f: FicheMission) {
  return etatPreparation(f.parametre.parametre, f.faits, f.format);
}

/** Jours fériés du pays entre deux dates (bornes comprises), avec leur libellé. */
export async function feriesEntre(sql: Executeur, depuis: string, jusqua: string): Promise<Map<string, string>> {
  const l = await sql<{ jour: string; libelle: string }[]>`
    select jour::text as jour, libelle from calendrier_ferie where jour between ${depuis} and ${jusqua} order by jour`;
  return new Map(l.map((x) => [x.jour, x.libelle]));
}

/** Années dont le programme d'inspection est signé. */
export async function anneesSignees(sql: Executeur): Promise<number[]> {
  return (await sql<{ annee: number }[]>`select annee from programme_inspection where statut = 'valide' order by annee`).map((x) => x.annee);
}
