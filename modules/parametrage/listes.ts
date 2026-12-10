import "server-only";
import { z } from "zod";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { estDateIso } from "@/lib/format";
import { journaliser } from "@/lib/journal";
import { valider, type Auteur } from "@/modules/referentiels/saisie";

// Paramétrage des référentiels (droit parametrage.referentiels, vérifié par
// l'appelant) : les listes proposées dans les formulaires et le calendrier des
// jours fériés. Un élément de liste ne s'efface pas : il se retire, et les
// fiches qui l'emploient le gardent. Chaque geste est journalisé (« parametrage »).

export const LISTES = {
  forme: { libelle: "Formes pharmaceutiques", element: "forme", aide: "Proposées à la saisie d'un produit." },
  voie: { libelle: "Voies d'administration", element: "voie", aide: "Proposées à la saisie d'un produit." },
  unite: { libelle: "Unités de dosage", element: "unité", aide: "Proposées pour le dosage de chaque substance." },
  categorie_etablissement: {
    libelle: "Catégories d'établissement",
    element: "catégorie",
    aide: "Proposées à la saisie d'un établissement ; elles servent aussi au programme d'inspection.",
  },
  type_inspection: {
    libelle: "Types d'inspection",
    element: "type",
    aide: "Proposés à la programmation d'une mission ; les délais des rapports peuvent en dépendre (Grilles d'inspection).",
  },
  texte_reference: {
    libelle: "Textes de référence",
    element: "texte",
    aide: "Textes opposables cités par les écarts d'inspection : sans référence opposable, pas d'écart.",
  },
  autorite_reference: {
    libelle: "Autorités de référence",
    element: "autorité",
    aide: "Liste de reconnaissance de l'agence : une décision de ces autorités ouvre la voie de confiance réglementaire (homologation).",
  },
  motif_complement: {
    libelle: "Motifs de complément",
    element: "motif",
    aide: "Réponses types proposées à l'agent qui demande des compléments au demandeur (homologation).",
  },
} as const;
export type Liste = keyof typeof LISTES;
export const estListe = (x: string | undefined): x is Liste => !!x && Object.hasOwn(LISTES, x);

export type ElementListe = { code: string; libelle: string; ordre: number; actif: boolean; usages: number };

/** Les éléments d'une liste, retirés compris, avec le nombre de fiches qui les emploient. */
export async function elementsDe(sql: Sql, liste: Liste): Promise<ElementListe[]> {
  return sql<ElementListe[]>`
    select n.code, n.libelle, n.ordre, n.actif,
      (case n.liste
        when 'forme' then (select count(*) from produit p where p.forme = n.code)
        when 'voie' then (select count(*) from produit p where p.voie = n.code)
        when 'unite' then (select count(distinct s.produit_id) from produit_substance s where s.unite = n.code)
        when 'categorie_etablissement' then (select count(*) from etablissement e where e.categorie = n.code)
        else 0 end)::int as usages
    from nomenclature n
    where n.liste = ${liste}
    order by n.ordre, n.libelle`;
}

/** Nombre d'éléments en service, par liste (pastilles du filtre). */
export async function comptesListes(sql: Sql): Promise<Record<Liste, number>> {
  const l = await sql<{ liste: string; n: number }[]>`
    select liste, count(*)::int as n from nomenclature where actif and liste in ${sql(Object.keys(LISTES))} group by liste`;
  const r = Object.fromEntries(Object.keys(LISTES).map((x) => [x, 0])) as Record<Liste, number>;
  for (const x of l) r[x.liste as Liste] = x.n;
  return r;
}

/** Code tiré d'un libellé : « Comprimé effervescent » → COMPRIME_EFFERVESCENT. */
export function codeDe(libelle: string): string {
  return libelle
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40)
    .replace(/_+$/, "");
}

const libelle = z.string().trim().min(1, "Renseigner le libellé.").max(120, "120 caractères au plus pour le libellé.");
const ordre = z
  .string()
  .trim()
  .transform((x) => (x === "" ? 0 : Number(x)))
  .refine((x) => Number.isInteger(x) && x >= 0 && x <= 9999, "Rang : un nombre entier entre 0 et 9999.");

export const schemaElement = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .refine((x) => x === "" || /^[A-Z0-9_.-]{1,40}$/.test(x), "Code : lettres sans accent, chiffres, « _ », « . » ou « - », 40 au plus."),
  libelle,
  ordre,
  actif: z.boolean(),
});

/**
 * Ajoute un élément (code absent) ou corrige le libellé, le rang ou le statut
 * d'un élément existant. Le code ne change jamais : les fiches s'y rattachent.
 */
export async function enregistrerElement(
  sql: Sql,
  qui: Auteur,
  liste: Liste,
  code: string | null,
  donnees: unknown,
): Promise<string> {
  const d = valider(schemaElement, donnees);
  return sql.begin(async (tx) => {
    const [homonyme] = await tx<{ code: string; libelle: string }[]>`
      select code, libelle from nomenclature
      where liste = ${liste} and lower(libelle) = lower(${d.libelle}) and code is distinct from ${code}`;
    if (homonyme) throw new ErreurMetier(`La liste contient déjà « ${homonyme.libelle} » (code ${homonyme.code}).`);
    if (!code) {
      const nouveau = d.code || codeDe(d.libelle);
      if (!nouveau) throw new ErreurMetier("Renseigner un code : le libellé ne contient ni lettre ni chiffre.");
      const [r] = await tx<{ code: string }[]>`
        insert into nomenclature (liste, code, libelle, ordre, actif)
        values (${liste}, ${nouveau}, ${d.libelle}, ${d.ordre}, ${d.actif})
        on conflict do nothing returning code`;
      if (!r) throw new ErreurMetier(`Le code ${nouveau} existe déjà dans la liste : en choisir un autre.`);
      await journaliser(tx, {
        action: "parametrage", compteId: qui.compteId, adresseIp: qui.adresseIp,
        entite: "nomenclature", entiteId: `${liste}:${nouveau}`,
        details: { operation: "ajout", liste, valeurs: { code: nouveau, libelle: d.libelle, ordre: d.ordre, actif: d.actif } },
      });
      return nouveau;
    }
    const [avant] = await tx<{ libelle: string; ordre: number; actif: boolean }[]>`
      select libelle, ordre, actif from nomenclature where liste = ${liste} and code = ${code} for update`;
    if (!avant) throw new Introuvable();
    const changements: Record<string, { avant: unknown; apres: unknown }> = {};
    for (const k of ["libelle", "ordre", "actif"] as const) {
      if (avant[k] !== d[k]) changements[k] = { avant: avant[k], apres: d[k] };
    }
    if (!Object.keys(changements).length) throw new ErreurMetier("Rien n'a changé : modifiez un champ ou fermez le panneau.");
    await tx`update nomenclature set libelle = ${d.libelle}, ordre = ${d.ordre}, actif = ${d.actif}
             where liste = ${liste} and code = ${code}`;
    await journaliser(tx, {
      action: "parametrage", compteId: qui.compteId, adresseIp: qui.adresseIp,
      entite: "nomenclature", entiteId: `${liste}:${code}`,
      details: { operation: "modification", liste, code, changements },
    });
    return code;
  });
}

// ── Jours fériés ────────────────────────────────────────────────────────

export type JourFerie = { jour: string; libelle: string };

export const ANNEE_MIN = 2000;
export const ANNEE_MAX = 2100;

export async function joursFeries(sql: Sql, annee: number): Promise<JourFerie[]> {
  return sql<JourFerie[]>`
    select jour::text as jour, libelle from calendrier_ferie
    where jour >= make_date(${annee}::int, 1, 1) and jour < make_date(${annee}::int + 1, 1, 1)
    order by jour`;
}

/** Nombre de jours fériés par année renseignée. */
export async function anneesRenseignees(sql: Sql): Promise<Map<number, number>> {
  const l = await sql<{ a: number; n: number }[]>`
    select extract(year from jour)::int as a, count(*)::int as n from calendrier_ferie group by 1 order by 1`;
  return new Map(l.map((x) => [x.a, x.n]));
}

const jourIso = z
  .string()
  .trim()
  .refine(estDateIso, "Date attendue au format JJ/MM/AAAA.")
  .refine((x) => {
    const a = Number(x.slice(0, 4));
    return a >= ANNEE_MIN && a <= ANNEE_MAX;
  }, `Date attendue entre ${ANNEE_MIN} et ${ANNEE_MAX}.`);

export const schemaFerie = z.object({
  jour: z.string().trim().min(1, "Renseigner la date.").pipe(jourIso),
  libelle: z.string().trim().min(1, "Renseigner le nom du jour férié.").max(120, "120 caractères au plus."),
});

export const PORTEE_CALENDRIER =
  "Les échéances déjà fixées ne changent pas ; les étapes ouvertes ensuite tiennent compte du calendrier.";

export async function ajouterFerie(sql: Sql, qui: Auteur, donnees: unknown): Promise<JourFerie> {
  const f = valider(schemaFerie, donnees);
  return sql.begin(async (tx) => {
    const [r] = await tx<JourFerie[]>`
      insert into calendrier_ferie (jour, libelle) values (${f.jour}, ${f.libelle})
      on conflict do nothing returning jour::text as jour, libelle`;
    if (!r) {
      const [x] = await tx<{ libelle: string }[]>`select libelle from calendrier_ferie where jour = ${f.jour}`;
      throw new ErreurMetier(`Ce jour est déjà férié (« ${x?.libelle ?? "?"} »).`);
    }
    await journaliser(tx, {
      action: "parametrage", compteId: qui.compteId, adresseIp: qui.adresseIp,
      entite: "calendrier_ferie", entiteId: r.jour,
      details: { operation: "ajout", jour: r.jour, libelle: r.libelle },
    });
    return r;
  });
}

/** Retire un jour du calendrier (paramétrage : l'effacement est permis, et journalisé). */
export async function retirerFerie(sql: Sql, qui: Auteur, jour: string): Promise<JourFerie> {
  const j = valider(jourIso, jour);
  return sql.begin(async (tx) => {
    const [r] = await tx<JourFerie[]>`delete from calendrier_ferie where jour = ${j} returning jour::text as jour, libelle`;
    if (!r) throw new Introuvable();
    await journaliser(tx, {
      action: "parametrage", compteId: qui.compteId, adresseIp: qui.adresseIp,
      entite: "calendrier_ferie", entiteId: r.jour,
      details: { operation: "retrait", jour: r.jour, libelle: r.libelle },
    });
    return r;
  });
}

/** Le même jour l'année suivante ; null s'il n'existe pas (29 février). */
export function anneeSuivante(jour: string): string | null {
  const a = Number(jour.slice(0, 4)) + 1;
  const suite = `${a}${jour.slice(4)}`;
  return estDateIso(suite) ? suite : null;
}

/**
 * Reprend dans l'année « depuis + 1 » les jours choisis de l'année « depuis »,
 * à la même date. Les jours déjà fériés et les 29 février sont laissés de côté.
 */
export async function reprendreFeries(
  sql: Sql,
  qui: Auteur,
  depuis: number,
  jours: string[],
): Promise<{ repris: JourFerie[]; ecartes: { jour: string; raison: string }[] }> {
  if (!Number.isInteger(depuis) || depuis < ANNEE_MIN || depuis >= ANNEE_MAX) throw new ErreurMetier("Année inconnue : rechargez la page.");
  const choisis = [...new Set(jours)].filter((j) => estDateIso(j) && j.startsWith(`${depuis}-`));
  if (!choisis.length) throw new ErreurMetier("Cocher au moins un jour à reprendre.");
  return sql.begin(async (tx) => {
    const sources = await tx<JourFerie[]>`
      select jour::text as jour, libelle from calendrier_ferie where jour in ${tx(choisis)} order by jour`;
    if (sources.length !== choisis.length) throw new ErreurMetier("Le calendrier a changé entre-temps : rechargez la page.");
    const repris: JourFerie[] = [];
    const ecartes: { jour: string; raison: string }[] = [];
    for (const s of sources) {
      const cible = anneeSuivante(s.jour);
      if (!cible) {
        ecartes.push({ jour: s.jour, raison: "pas de 29 février l'année suivante" });
        continue;
      }
      const [r] = await tx<JourFerie[]>`
        insert into calendrier_ferie (jour, libelle) values (${cible}, ${s.libelle})
        on conflict do nothing returning jour::text as jour, libelle`;
      if (r) repris.push(r);
      else ecartes.push({ jour: cible, raison: "déjà férié" });
    }
    if (repris.length) {
      await journaliser(tx, {
        action: "parametrage", compteId: qui.compteId, adresseIp: qui.adresseIp,
        entite: "calendrier_ferie", entiteId: String(depuis + 1),
        details: { operation: "reprise", depuis, jours: repris, ecartes },
      });
    }
    return { repris, ecartes };
  });
}
