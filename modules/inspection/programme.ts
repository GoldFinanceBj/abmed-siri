import "server-only";
import type postgres from "postgres";
import type { Sql } from "@/lib/base";
import { ErreurMetier } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import type { StatutProgramme } from "@/modules/inspection/programmation";
import type { Auteur } from "@/modules/referentiels/saisie";

// Programme annuel d'inspection (migration 0013). Une version de travail par
// année : projet (brouillon), soumis au directeur de l'inspection, visé, puis
// signé par le directeur général ; renvoyé au projet avec un motif à chaque
// stade. Signée, une version ne change plus : la modifier, c'est en ouvrir une
// nouvelle, qui remplace la précédente quand elle est signée à son tour. Les
// droits (inspection.programmer, .valider, .signer) sont vérifiés par
// l'appelant ; ici, l'état attendu et le numéro de version lu.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;

export type VersionProgramme = {
  id: string;
  annee: number;
  version: number;
  statut: StatutProgramme;
  objectifs: string;
  equipes: string;
  prevus: number[];
  motif_renvoi: string | null;
  cree_le: Date;
  cree_par: string | null;
  soumis_le: Date | null;
  soumis_par: string | null;
  vise_le: Date | null;
  vise_par: string | null;
  signe_le: Date | null;
  signe_par: string | null;
};

export type Programme = {
  annee: number;
  /** Version signée en vigueur. */
  signe: VersionProgramme | null;
  /** Version de travail : projet, soumise ou visée. */
  enCours: VersionProgramme | null;
  versions: VersionProgramme[];
};

export async function programmeDe(sql: Sql | Tx, annee: number): Promise<Programme> {
  const versions = await sql<VersionProgramme[]>`
    select p.id, p.annee, p.version, p.statut, p.objectifs, p.equipes, p.prevus, p.motif_renvoi,
           p.cree_le, nullif(concat_ws(' ', c0.prenom, c0.nom), '') as cree_par,
           p.soumis_le, nullif(concat_ws(' ', c1.prenom, c1.nom), '') as soumis_par,
           p.vise_le, nullif(concat_ws(' ', c2.prenom, c2.nom), '') as vise_par,
           p.signe_le, nullif(concat_ws(' ', c3.prenom, c3.nom), '') as signe_par
    from programme_inspection p
    left join compte c0 on c0.id = p.cree_par left join compte c1 on c1.id = p.soumis_par
    left join compte c2 on c2.id = p.vise_par left join compte c3 on c3.id = p.signe_par
    where p.annee = ${annee}
    order by p.version desc`;
  return {
    annee,
    signe: versions.find((v) => v.statut === "valide") ?? null,
    enCours: versions.find((v) => v.statut === "brouillon" || v.statut === "soumis" || v.statut === "vise") ?? null,
    versions,
  };
}

const verrou = (tx: Tx, annee: number) => tx`select pg_advisory_xact_lock(hashtext(${`programme:inspection:${annee}`}))`;

async function enCours(tx: Tx, annee: number, versionLue: number, attendu: StatutProgramme[]): Promise<{ id: string; statut: StatutProgramme }> {
  await verrou(tx, annee);
  const [v] = await tx<{ id: string; version: number; statut: StatutProgramme }[]>`
    select id, version, statut from programme_inspection
    where annee = ${annee} and statut in ('brouillon', 'soumis', 'vise')`;
  if (!v || v.version !== versionLue || !attendu.includes(v.statut)) {
    throw new ErreurMetier("Le programme a changé entre-temps : rechargez la page avant d'agir.");
  }
  return v;
}

const trace = (tx: Tx, qui: Auteur, id: string, details: Record<string, unknown>) =>
  journaliser(tx, { action: "inspection", compteId: qui.compteId, adresseIp: qui.adresseIp, entite: "programme_inspection", entiteId: id, details });

/** Ouvre le projet de l'année : copie de la version signée, ou une page blanche. */
export async function ouvrirProgramme(sql: Sql, qui: Auteur, annee: number): Promise<number> {
  if (!Number.isInteger(annee) || annee < 2000 || annee > 2100) throw new ErreurMetier("Année invalide.");
  return sql.begin(async (tx) => {
    await verrou(tx, annee);
    const p = await programmeDe(tx, annee);
    if (p.enCours) throw new ErreurMetier(`La version ${p.enCours.version} du programme ${annee} est déjà en cours.`);
    const version = (p.versions[0]?.version ?? 0) + 1;
    const s = p.signe;
    const [n] = await tx<{ id: string }[]>`
      insert into programme_inspection (annee, version, objectifs, equipes, prevus, cree_par)
      values (${annee}, ${version}, ${s?.objectifs ?? ""}, ${s?.equipes ?? ""}, ${s?.prevus ?? [0, 0, 0, 0]}, ${qui.compteId})
      returning id`;
    await trace(tx, qui, n!.id, { operation: "ouverture", annee, version, depuis: s?.version ?? null });
    return version;
  });
}

export type ContenuProgramme = { objectifs: string; equipes: string; prevus: number[] };

export async function enregistrerProgramme(sql: Sql, qui: Auteur, annee: number, versionLue: number, c: ContenuProgramme): Promise<void> {
  const objectifs = c.objectifs.trim();
  const equipes = c.equipes.trim();
  if (objectifs.length > 4000 || equipes.length > 4000) throw new ErreurMetier("4 000 caractères au plus par rubrique.");
  if (c.prevus.length !== 4 || c.prevus.some((x) => !Number.isInteger(x) || x < 0 || x > 5000)) {
    throw new ErreurMetier("Inspections prévues : un nombre entier par trimestre, entre 0 et 5 000.");
  }
  await sql.begin(async (tx) => {
    const v = await enCours(tx, annee, versionLue, ["brouillon"]);
    await tx`update programme_inspection set objectifs = ${objectifs}, equipes = ${equipes}, prevus = ${c.prevus} where id = ${v.id}`;
    await trace(tx, qui, v.id, { operation: "modification", annee, version: versionLue, prevus: c.prevus });
  });
}

export async function soumettreProgramme(sql: Sql, qui: Auteur, annee: number, versionLue: number): Promise<void> {
  await sql.begin(async (tx) => {
    const v = await enCours(tx, annee, versionLue, ["brouillon"]);
    const [x] = await tx<{ total: number }[]>`select (select sum(n) from unnest(prevus) n)::int as total from programme_inspection where id = ${v.id}`;
    if (!x!.total) throw new ErreurMetier("Indiquez les inspections prévues par trimestre avant de soumettre le programme.");
    await tx`update programme_inspection set statut = 'soumis', soumis_le = now(), soumis_par = ${qui.compteId}, motif_renvoi = null where id = ${v.id}`;
    await trace(tx, qui, v.id, { operation: "soumission", annee, version: versionLue });
  });
}

export async function viserProgramme(sql: Sql, qui: Auteur, annee: number, versionLue: number): Promise<void> {
  await sql.begin(async (tx) => {
    const v = await enCours(tx, annee, versionLue, ["soumis"]);
    await tx`update programme_inspection set statut = 'vise', vise_le = now(), vise_par = ${qui.compteId} where id = ${v.id}`;
    await trace(tx, qui, v.id, { operation: "visa", annee, version: versionLue });
  });
}

/** Signature du directeur général : la version entre en vigueur, la précédente est remplacée. */
export async function signerProgramme(sql: Sql, qui: Auteur, annee: number, versionLue: number): Promise<void> {
  await sql.begin(async (tx) => {
    const v = await enCours(tx, annee, versionLue, ["vise"]);
    const [ancienne] = await tx<{ version: number }[]>`
      update programme_inspection set statut = 'remplace' where annee = ${annee} and statut = 'valide' returning version`;
    await tx`update programme_inspection set statut = 'valide', signe_le = now(), signe_par = ${qui.compteId} where id = ${v.id}`;
    await trace(tx, qui, v.id, { operation: "signature", annee, version: versionLue, remplace: ancienne?.version ?? null });
  });
}

/** Renvoi au projet, avec un motif : par le directeur de l'inspection (soumis) ou le directeur général (visé). */
export async function renvoyerProgramme(sql: Sql, qui: Auteur, annee: number, versionLue: number, depuis: "soumis" | "vise", motif: string): Promise<void> {
  const m = motif.trim();
  if (m.length < 3) throw new ErreurMetier("Indiquez le motif du renvoi.");
  if (m.length > 2000) throw new ErreurMetier("Motif : 2 000 caractères au plus.");
  await sql.begin(async (tx) => {
    const v = await enCours(tx, annee, versionLue, [depuis]);
    await tx`
      update programme_inspection set statut = 'brouillon', motif_renvoi = ${m},
        soumis_le = null, soumis_par = null, vise_le = null, vise_par = null
      where id = ${v.id}`;
    await trace(tx, qui, v.id, { operation: "renvoi", annee, version: versionLue, depuis, motif: m });
  });
}

/** Abandon d'une nouvelle version encore en projet : la version signée reste en vigueur. */
export async function abandonnerProgramme(sql: Sql, qui: Auteur, annee: number, versionLue: number): Promise<void> {
  await sql.begin(async (tx) => {
    const v = await enCours(tx, annee, versionLue, ["brouillon"]);
    if (versionLue === 1) throw new ErreurMetier("La première version du programme ne s'abandonne pas : modifiez-la.");
    await tx`delete from programme_inspection where id = ${v.id}`;
    await trace(tx, qui, v.id, { operation: "abandon", annee, version: versionLue });
  });
}
