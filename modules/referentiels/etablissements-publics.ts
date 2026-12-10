import "server-only";
import type { Sql } from "@/lib/base";
import { motif } from "@/modules/referentiels/referentiels";

// Établissements agréés en consultation publique (REF-03, GBT-SR03.02,
// ERG-04) : sans compte, lus dans la seule vue etablissements_publics
// (migration 0037) — un établissement actif et sa licence ou son agrément
// valide, sans responsable ni coordonnées. Une autorisation échue au jour du
// pays ne s'affiche plus.

export type EtablissementPublic = {
  id: string;
  nom: string;
  type: string;
  adresse: string | null;
  commune: string | null;
  departement: string | null;
  numero: string;
  autorisation: "licence" | "agrement";
  delivree_le: string | null;
  expire_le: string | null;
};

const enVigueur = (sql: Sql, jour: string) => sql`(expire_le is null or expire_le >= ${jour})`;

/** Les départements où un établissement est agréé, pour le filtre. */
export async function departementsPublics(sql: Sql, jour: string): Promise<string[]> {
  const l = await sql<{ departement: string }[]>`
    select distinct departement from etablissements_publics
    where departement is not null and ${enVigueur(sql, jour)} order by departement`;
  return l.map((x) => x.departement);
}

/** Recherche par nom, commune ou numéro d'autorisation, sans accents ni casse ; un département au choix. */
export async function chercherEtablissements(
  sql: Sql,
  o: { q?: string; departement?: string; jour: string; limite?: number },
): Promise<EtablissementPublic[]> {
  const m = motif(o.q);
  return sql<EtablissementPublic[]>`
    select id, nom, type, adresse, commune, departement, numero, autorisation,
           delivree_le::text as delivree_le, expire_le::text as expire_le
    from etablissements_publics
    where ${enVigueur(sql, o.jour)}
      ${o.departement ? sql`and departement = ${o.departement}` : sql``}
      ${m ? sql`and (contient(nom, ${m}) or contient(commune, ${m}) or contient(numero, ${m}) or contient(type, ${m}))` : sql``}
    order by departement nulls last, commune nulls last, nom, id
    limit ${o.limite ?? 300}`;
}

/** Combien d'établissements sont agréés à ce jour (preuve SR03.02). */
export async function nombreEtablissementsPublics(sql: Sql, jour: string): Promise<number> {
  const [x] = await sql<{ n: number }[]>`select count(*)::int as n from etablissements_publics where ${enVigueur(sql, jour)}`;
  return x!.n;
}
