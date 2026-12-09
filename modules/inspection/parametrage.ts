import "server-only";
import type postgres from "postgres";
import type { Sql } from "@/lib/base";
import { ErreurMetier } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import { PARAMETRE_EXEMPLE } from "@/modules/inspection/exemple";
import { controlerParametre, rubriquesModifiees, schemaParametre, type Parametre } from "@/modules/inspection/regles";
import type { Auteur } from "@/modules/referentiels/saisie";

// Réglages de l'inspection (droit parametrage.inspection, vérifié par
// l'appelant). Comme pour un circuit : on travaille sur un brouillon (copie de
// la version en vigueur, ou de l'exemple s'il n'y en a pas), librement
// modifiable ; sa publication remplace la version en vigueur, les missions déjà
// programmées gardent la leur. Ouverture, abandon et publication sont
// journalisés ; la publication porte les rubriques modifiées.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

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

export type EtatParametrage = {
  enVigueur: (VersionParametre & { parametre: Parametre }) | null;
  brouillon: VersionParametre | null;
  historique: Pick<VersionParametre, "numero" | "statut" | "publiee_le" | "publie_par">[];
};

async function versions(sql: Executeur): Promise<VersionParametre[]> {
  return sql<VersionParametre[]>`
    select p.id, p.numero, p.statut, p.contenu, p.cree_le, c.nom as auteur, p.publiee_le, cp.nom as publie_par
    from parametre_inspection p
    left join compte c on c.id = p.cree_par
    left join compte cp on cp.id = p.publiee_par
    order by p.numero desc`;
}

export async function etatParametrage(sql: Sql): Promise<EtatParametrage> {
  const l = await versions(sql);
  const v = l.find((x) => x.statut === "publiee");
  const ctl = v ? schemaParametre.safeParse(v.contenu) : null;
  return {
    enVigueur: v && ctl?.success ? { ...v, parametre: ctl.data } : null,
    brouillon: l.find((x) => x.statut === "brouillon") ?? null,
    historique: l.filter((x) => x.statut !== "brouillon").map(({ numero, statut, publiee_le, publie_par }) => ({ numero, statut, publiee_le, publie_par })),
  };
}

/** La version en vigueur, celle que prend une mission à sa programmation. */
export async function parametreEnVigueur(sql: Executeur): Promise<{ id: string; numero: number; parametre: Parametre } | null> {
  const [v] = await sql<{ id: string; numero: number; contenu: unknown }[]>`
    select id, numero, contenu from parametre_inspection where statut = 'publiee'`;
  if (!v) return null;
  return { id: v.id, numero: v.numero, parametre: schemaParametre.parse(v.contenu) };
}

async function verrouiller(tx: Tx): Promise<void> {
  await tx`select pg_advisory_xact_lock(hashtext('parametrage:inspection'))`;
}

/** Ouvre un brouillon, copie de la version en vigueur (ou de l'exemple) ; rend celui qui existe déjà. */
export async function ouvrirBrouillon(sql: Sql, qui: Auteur): Promise<number> {
  return sql.begin(async (tx) => {
    await verrouiller(tx);
    const [b] = await tx<{ numero: number }[]>`select numero from parametre_inspection where statut = 'brouillon'`;
    if (b) return b.numero;
    const [v] = await tx<{ numero: number; contenu: unknown }[]>`select numero, contenu from parametre_inspection where statut = 'publiee'`;
    const [n] = await tx<{ numero: number }[]>`select coalesce(max(numero), 0) + 1 as numero from parametre_inspection`;
    const contenu = v ? v.contenu : PARAMETRE_EXEMPLE;
    await tx`insert into parametre_inspection (numero, statut, contenu, cree_par)
             values (${n!.numero}, 'brouillon', ${tx.json(contenu as postgres.JSONValue)}, ${qui.compteId})`;
    await journaliser(tx, {
      action: "parametrage", compteId: qui.compteId, adresseIp: qui.adresseIp, entite: "inspection",
      details: { operation: "brouillon", version: n!.numero, depuis: v ? v.numero : "exemple" },
    });
    return n!.numero;
  });
}

/**
 * Enregistre le brouillon tel que l'écran l'a modifié (numéro revérifié). Sa
 * forme doit être valide ; sa cohérence n'est exigée qu'à la publication.
 */
export async function enregistrerBrouillon(sql: Sql, numeroLu: number, brut: unknown): Promise<void> {
  const r = schemaParametre.safeParse(brut);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new ErreurMetier(`Réglage invalide (${i?.path.join(".") || "réglages"}) : ${i?.message ?? "saisie incomplète"}.`);
  }
  await sql.begin(async (tx) => {
    await verrouiller(tx);
    const [b] = await tx<{ id: string; numero: number }[]>`select id, numero from parametre_inspection where statut = 'brouillon'`;
    if (!b || b.numero !== numeroLu) throw new ErreurMetier("Ce brouillon a été publié ou abandonné entre-temps : rechargez la page.");
    await tx`update parametre_inspection set contenu = ${tx.json(r.data as postgres.JSONValue)} where id = ${b.id}`;
  });
}

export async function abandonnerBrouillon(sql: Sql, qui: Auteur, numeroLu: number): Promise<void> {
  await sql.begin(async (tx) => {
    await verrouiller(tx);
    const [b] = await tx<{ numero: number }[]>`delete from parametre_inspection where statut = 'brouillon' and numero = ${numeroLu} returning numero`;
    if (!b) throw new ErreurMetier("Il n'y a plus de brouillon : rechargez la page.");
    await journaliser(tx, {
      action: "parametrage", compteId: qui.compteId, adresseIp: qui.adresseIp, entite: "inspection",
      details: { operation: "abandon_brouillon", version: b.numero },
    });
  });
}

export type EtatBrouillon = { erreurs: string[]; avertissements: string[] };

/** Contrôle complet d'un brouillon : règles internes, puis renvois vers la base (catégories, types, circuit). */
export async function controlerBrouillon(sql: Executeur, brut: unknown): Promise<EtatBrouillon & { parametre: Parametre | null }> {
  const ctl = controlerParametre(brut);
  if (!ctl.ok) return { erreurs: ctl.erreurs, avertissements: [], parametre: null };
  const p = ctl.parametre;
  const erreurs: string[] = [];
  const avertissements: string[] = [];
  const listes = await sql<{ liste: string; code: string; actif: boolean }[]>`
    select liste, code, actif from nomenclature where liste in ('categorie_etablissement', 'type_inspection')`;
  const de = (liste: string) => new Map(listes.filter((x) => x.liste === liste).map((x) => [x.code, x.actif]));
  const categories = de("categorie_etablissement");
  const types = de("type_inspection");
  for (const c of Object.keys(p.grilles)) {
    if (!categories.has(c)) erreurs.push(`Grille « ${c} » : catégorie d'établissement inconnue (Paramétrage → Nomenclatures).`);
    else if (!categories.get(c)) avertissements.push(`Grille « ${c} » : la catégorie est retirée des nomenclatures.`);
  }
  for (const [c, actif] of categories) {
    if (actif && !p.grilles[c]) avertissements.push(`Catégorie « ${c} » sans grille : ses établissements ne pourront pas être inspectés sur grille.`);
  }
  for (const d of p.delais) {
    if (d.type !== null && !types.has(d.type)) erreurs.push(`Délais : type d'inspection « ${d.type} » inconnu (Paramétrage → Nomenclatures).`);
  }
  for (const t of p.types_sans_validation) {
    if (!types.has(t)) erreurs.push(`Validation des missions : type d'inspection « ${t} » inconnu (Paramétrage → Nomenclatures).`);
  }
  if (p.circuit === null) {
    avertissements.push("Aucun circuit des missions : les missions ne pourront pas être programmées.");
  } else {
    const [c] = await sql<{ fonction: string; publie: boolean }[]>`
      select c.fonction, exists (select 1 from circuit_version v where v.circuit_id = c.id and v.statut = 'publiee') as publie
      from circuit c where c.code = ${p.circuit}`;
    if (!c) erreurs.push(`Circuit des missions « ${p.circuit} » inconnu (Paramétrage → Circuits).`);
    else if (c.fonction !== "ri") erreurs.push(`Circuit « ${p.circuit} » : ce n'est pas un circuit de l'inspection.`);
    else if (!c.publie) avertissements.push(`Circuit « ${p.circuit} » : pas encore publié ; les missions attendront sa publication.`);
  }
  return { erreurs, avertissements, parametre: p };
}

/** Publie le brouillon lu (numéro revérifié) ; il remplace la version en vigueur. */
export async function publierBrouillon(sql: Sql, qui: Auteur, numeroLu: number): Promise<number> {
  return sql.begin(async (tx) => {
    await verrouiller(tx);
    const [b] = await tx<{ id: string; numero: number; contenu: unknown }[]>`
      select id, numero, contenu from parametre_inspection where statut = 'brouillon'`;
    if (!b || b.numero !== numeroLu) throw new ErreurMetier("Le brouillon a changé entre-temps : rechargez la page.");
    const etat = await controlerBrouillon(tx, b.contenu);
    if (etat.erreurs.length || !etat.parametre) {
      throw new ErreurMetier(`Publication refusée : ${etat.erreurs.length} point(s) à corriger, listés sur la page.`);
    }
    const [avant] = await tx<{ numero: number; contenu: unknown }[]>`
      update parametre_inspection set statut = 'retiree' where statut = 'publiee' returning numero, contenu`;
    const ancien = avant ? schemaParametre.safeParse(avant.contenu) : null;
    const rubriques = rubriquesModifiees(ancien?.success ? ancien.data : null, etat.parametre);
    await tx`update parametre_inspection
             set statut = 'publiee', contenu = ${tx.json(etat.parametre as postgres.JSONValue)}, publiee_le = now(), publiee_par = ${qui.compteId}
             where id = ${b.id}`;
    await journaliser(tx, {
      action: "parametrage", compteId: qui.compteId, adresseIp: qui.adresseIp, entite: "inspection", entiteId: b.id,
      details: { operation: "publication", version: b.numero, remplace: avant?.numero ?? null, rubriques, avertissements: etat.avertissements },
    });
    return b.numero;
  });
}
