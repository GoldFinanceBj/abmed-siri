import "server-only";
import type postgres from "postgres";
import type { Sql } from "@/lib/base";
import { ErreurMetier } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import type { Auteur } from "@/modules/referentiels/saisie";

// Réglages versionnés d'une fonction (inspection, homologation…), rangés dans
// une table parametre_<fonction> au même patron (migrations 0012, 0024) : un
// brouillon à la fois, librement modifiable, copie de la version en vigueur ou
// de l'exemple ; sa publication remplace la version en vigueur, qui ne change
// plus. Les dossiers déjà ouverts gardent leur version. Ouverture, abandon et
// publication sont journalisés ; la publication porte les rubriques modifiées.
// Le droit de l'écran est vérifié par l'appelant.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
export type Executeur = Sql | Tx;

export type EtatBrouillon = { erreurs: string[]; avertissements: string[] };

export type Reglages<P> = {
  table: "parametre_inspection" | "parametre_homologation" | "parametre_vigilance" | "parametre_demarches";
  /** Entité du journal et clé du verrou. */
  entite: string;
  schema: { safeParse(x: unknown): { success: true; data: P } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } };
  exemple: P;
  /** Contrôle complet d'un brouillon : règles internes, puis renvois vers la base. */
  controler: (sql: Executeur, brut: unknown) => Promise<EtatBrouillon & { parametre: P | null }>;
  rubriques: (avant: P | null, apres: P) => string[];
};

export type VersionParametre = {
  id: string;
  numero: number;
  statut: "brouillon" | "publiee" | "retiree";
  contenu: unknown;
  cree_le: Date;
  auteur: string | null;
  publiee_le: Date | null;
  publie_par: string | null;
};

export type EtatParametrage<P> = {
  enVigueur: (VersionParametre & { parametre: P }) | null;
  brouillon: VersionParametre | null;
  historique: Pick<VersionParametre, "numero" | "statut" | "publiee_le" | "publie_par">[];
};

export async function etatParametrage<P>(sql: Sql, r: Reglages<P>): Promise<EtatParametrage<P>> {
  const l = await sql<VersionParametre[]>`
    select p.id, p.numero, p.statut, p.contenu, p.cree_le, c.nom as auteur, p.publiee_le, cp.nom as publie_par
    from ${sql(r.table)} p
    left join compte c on c.id = p.cree_par
    left join compte cp on cp.id = p.publiee_par
    order by p.numero desc`;
  const v = l.find((x) => x.statut === "publiee");
  const ctl = v ? r.schema.safeParse(v.contenu) : null;
  return {
    enVigueur: v && ctl?.success ? { ...v, parametre: ctl.data } : null,
    brouillon: l.find((x) => x.statut === "brouillon") ?? null,
    historique: l.filter((x) => x.statut !== "brouillon").map(({ numero, statut, publiee_le, publie_par }) => ({ numero, statut, publiee_le, publie_par })),
  };
}

/** La version en vigueur, celle que prend un dossier à son ouverture. */
export async function parametreEnVigueur<P>(sql: Executeur, r: Reglages<P>): Promise<{ id: string; numero: number; parametre: P } | null> {
  const [v] = await sql<{ id: string; numero: number; contenu: unknown }[]>`
    select id, numero, contenu from ${sql(r.table)} where statut = 'publiee'`;
  if (!v) return null;
  const ctl = r.schema.safeParse(v.contenu);
  if (!ctl.success) throw new Error(`${r.table} : la version en vigueur ne se lit pas.`);
  return { id: v.id, numero: v.numero, parametre: ctl.data };
}

/** Une version donnée (celle d'un dossier), publiée ou retirée. */
export async function parametreVersion<P>(sql: Executeur, r: Reglages<P>, id: string): Promise<{ id: string; numero: number; parametre: P } | null> {
  const [v] = await sql<{ id: string; numero: number; contenu: unknown }[]>`
    select id, numero, contenu from ${sql(r.table)} where id = ${id} and statut <> 'brouillon'`;
  if (!v) return null;
  const ctl = r.schema.safeParse(v.contenu);
  if (!ctl.success) throw new Error(`${r.table} : la version ${v.numero} ne se lit pas.`);
  return { id: v.id, numero: v.numero, parametre: ctl.data };
}

export async function verrouiller(tx: Tx, r: Pick<Reglages<unknown>, "entite">): Promise<void> {
  await tx`select pg_advisory_xact_lock(hashtext(${"parametrage:" + r.entite}))`;
}

/** Ouvre un brouillon, copie de la version en vigueur (ou de l'exemple) ; rend celui qui existe déjà. */
export async function ouvrirBrouillon<P>(sql: Sql, r: Reglages<P>, qui: Auteur): Promise<number> {
  return sql.begin(async (tx) => {
    await verrouiller(tx, r);
    const [b] = await tx<{ numero: number }[]>`select numero from ${tx(r.table)} where statut = 'brouillon'`;
    if (b) return b.numero;
    const [v] = await tx<{ numero: number; contenu: unknown }[]>`select numero, contenu from ${tx(r.table)} where statut = 'publiee'`;
    const [n] = await tx<{ numero: number }[]>`select coalesce(max(numero), 0) + 1 as numero from ${tx(r.table)}`;
    const contenu = v ? v.contenu : r.exemple;
    await tx`insert into ${tx(r.table)} (numero, statut, contenu, cree_par)
             values (${n!.numero}, 'brouillon', ${tx.json(contenu as postgres.JSONValue)}, ${qui.compteId})`;
    await journaliser(tx, {
      action: "parametrage", compteId: qui.compteId, adresseIp: qui.adresseIp, entite: r.entite,
      details: { operation: "brouillon", version: n!.numero, depuis: v ? v.numero : "exemple" },
    });
    return n!.numero;
  });
}

/**
 * Enregistre le brouillon tel que l'écran l'a modifié (numéro revérifié). Sa
 * forme doit être valide ; sa cohérence n'est exigée qu'à la publication.
 */
export async function enregistrerBrouillon<P>(sql: Sql, r: Reglages<P>, numeroLu: number, brut: unknown): Promise<void> {
  const ctl = r.schema.safeParse(brut);
  if (!ctl.success) {
    const i = ctl.error.issues[0];
    throw new ErreurMetier(`Réglage invalide (${i?.path.join(".") || "réglages"}) : ${i?.message ?? "saisie incomplète"}.`);
  }
  await sql.begin(async (tx) => {
    await verrouiller(tx, r);
    const [b] = await tx<{ id: string; numero: number }[]>`select id, numero from ${tx(r.table)} where statut = 'brouillon'`;
    if (!b || b.numero !== numeroLu) throw new ErreurMetier("Ce brouillon a été publié ou abandonné entre-temps : rechargez la page.");
    await tx`update ${tx(r.table)} set contenu = ${tx.json(ctl.data as postgres.JSONValue)} where id = ${b.id}`;
  });
}

export async function abandonnerBrouillon<P>(sql: Sql, r: Reglages<P>, qui: Auteur, numeroLu: number): Promise<void> {
  await sql.begin(async (tx) => {
    await verrouiller(tx, r);
    const [b] = await tx<{ numero: number }[]>`delete from ${tx(r.table)} where statut = 'brouillon' and numero = ${numeroLu} returning numero`;
    if (!b) throw new ErreurMetier("Il n'y a plus de brouillon : rechargez la page.");
    await journaliser(tx, {
      action: "parametrage", compteId: qui.compteId, adresseIp: qui.adresseIp, entite: r.entite,
      details: { operation: "abandon_brouillon", version: b.numero },
    });
  });
}

/** Publie le brouillon lu (numéro revérifié) ; il remplace la version en vigueur. */
export async function publierBrouillon<P>(sql: Sql, r: Reglages<P>, qui: Auteur, numeroLu: number): Promise<number> {
  return sql.begin(async (tx) => {
    await verrouiller(tx, r);
    const [b] = await tx<{ id: string; numero: number; contenu: unknown }[]>`
      select id, numero, contenu from ${tx(r.table)} where statut = 'brouillon'`;
    if (!b || b.numero !== numeroLu) throw new ErreurMetier("Le brouillon a changé entre-temps : rechargez la page.");
    const etat = await r.controler(tx, b.contenu);
    if (etat.erreurs.length || !etat.parametre) {
      throw new ErreurMetier(`Publication refusée : ${etat.erreurs.length} point(s) à corriger, listés sur la page.`);
    }
    const [avant] = await tx<{ numero: number; contenu: unknown }[]>`
      update ${tx(r.table)} set statut = 'retiree' where statut = 'publiee' returning numero, contenu`;
    const ancien = avant ? r.schema.safeParse(avant.contenu) : null;
    const rubriques = r.rubriques(ancien?.success ? ancien.data : null, etat.parametre);
    await tx`update ${tx(r.table)}
             set statut = 'publiee', contenu = ${tx.json(etat.parametre as postgres.JSONValue)}, publiee_le = now(), publiee_par = ${qui.compteId}
             where id = ${b.id}`;
    await journaliser(tx, {
      action: "parametrage", compteId: qui.compteId, adresseIp: qui.adresseIp, entite: r.entite, entiteId: b.id,
      details: { operation: "publication", version: b.numero, remplace: avant?.numero ?? null, rubriques, avertissements: etat.avertissements },
    });
    return b.numero;
  });
}
