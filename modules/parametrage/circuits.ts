import "server-only";
import type postgres from "postgres";
import { z } from "zod";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import {
  FONCTIONS,
  controlerDefinition,
  schemaEtape,
  schemaTransition,
  type Definition,
  type Etape,
  type Fonction,
  type Transition,
} from "@/modules/circuits/definition";
import { declencheursDe } from "@/modules/circuits/declencheurs";
import { modelesAbsents } from "@/modules/documents/documents";
import { valider, type Auteur } from "@/modules/referentiels/saisie";

// Paramétrage des circuits (droit parametrage.circuits, vérifié par
// l'appelant). On ne touche jamais à la version en vigueur : on travaille sur
// un brouillon (une copie), librement modifiable et contrôlé à chaque
// affichage ; sa publication remplace la version en vigueur, et les dossiers
// en cours gardent la leur. Création, abandon et publication d'un brouillon
// sont journalisés ; la publication porte le détail des changements.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;

/** Un brouillon peut être incomplet : sa forme n'est contrôlée qu'à la publication. */
export type DefinitionBrouillon = {
  initiale: string;
  delai_global?: Definition["delai_global"];
  etapes: Etape[];
  transitions: Transition[];
};

export type LigneCircuit = {
  code: string;
  fonction: Fonction;
  libelle: string;
  en_vigueur: number | null;
  publiee_le: string | null;
  brouillon: number | null;
  en_cours: number;
};

export async function listeCircuits(sql: Sql): Promise<LigneCircuit[]> {
  return sql<LigneCircuit[]>`
    select c.code, c.fonction, c.libelle,
      (select v.numero from circuit_version v where v.circuit_id = c.id and v.statut = 'publiee') as en_vigueur,
      (select v.publiee_le from circuit_version v where v.circuit_id = c.id and v.statut = 'publiee') as publiee_le,
      (select v.numero from circuit_version v where v.circuit_id = c.id and v.statut = 'brouillon') as brouillon,
      (select count(*) from dossier d join circuit_version v on v.id = d.circuit_version_id
        where v.circuit_id = c.id and d.statut = 'en_cours')::int as en_cours
    from circuit c
    order by c.fonction, c.libelle`;
}

export type VersionCircuit = {
  id: string;
  numero: number;
  statut: "brouillon" | "publiee" | "retiree";
  cree_le: string;
  auteur: string | null;
  publiee_le: string | null;
  publie_par: string | null;
  en_cours: number;
  definition: unknown;
};

export type FicheCircuit = {
  id: string;
  code: string;
  fonction: Fonction;
  libelle: string;
  versions: VersionCircuit[];
  enVigueur: VersionCircuit | null;
  brouillon: VersionCircuit | null;
};

export async function ficheCircuit(sql: Sql, code: string): Promise<FicheCircuit | null> {
  const [c] = await sql<{ id: string; code: string; fonction: Fonction; libelle: string }[]>`
    select id, code, fonction, libelle from circuit where code = ${code}`;
  if (!c) return null;
  const versions = await sql<VersionCircuit[]>`
    select v.id, v.numero, v.statut, v.cree_le, v.publiee_le, v.definition,
      nullif(concat_ws(' ', a.prenom, a.nom), '') as auteur,
      nullif(concat_ws(' ', p.prenom, p.nom), '') as publie_par,
      (select count(*) from dossier d where d.circuit_version_id = v.id and d.statut = 'en_cours')::int as en_cours
    from circuit_version v
    left join compte a on a.id = v.cree_par
    left join compte p on p.id = v.publiee_par
    where v.circuit_id = ${c.id}
    order by v.numero desc`;
  return {
    ...c,
    versions,
    enVigueur: versions.find((v) => v.statut === "publiee") ?? null,
    brouillon: versions.find((v) => v.statut === "brouillon") ?? null,
  };
}

/** Lecture tolérante d'une définition de brouillon (rien ne manque à l'affichage). */
export function lireBrouillon(brut: unknown): DefinitionBrouillon {
  const d = (brut ?? {}) as Partial<DefinitionBrouillon>;
  return {
    initiale: typeof d.initiale === "string" ? d.initiale : "",
    delai_global: d.delai_global,
    etapes: Array.isArray(d.etapes) ? d.etapes : [],
    transitions: Array.isArray(d.transitions) ? d.transitions : [],
  };
}

/**
 * Étapes dans l'ordre du parcours : ordre topologique depuis l'étape initiale
 * (les retours en arrière, comme une demande de compléments, sont ignorés),
 * les étapes finales à la fin, puis celles qu'aucune suite n'atteint.
 */
export function ordreParcours(d: DefinitionBrouillon): { etape: Etape; horsParcours: boolean }[] {
  const par = new Map(d.etapes.map((e) => [e.code, e]));
  const vus = new Set<string>();
  const enCours = new Set<string>();
  const postordre: string[] = [];
  const visiter = (c: string) => {
    vus.add(c);
    enCours.add(c);
    // Les suites à l'envers : l'ordre final respecte celui des actions.
    const suites = d.transitions.filter((t) => t.de === c && par.has(t.vers)).map((t) => t.vers).reverse();
    for (const s of suites) if (!vus.has(s) && !enCours.has(s)) visiter(s);
    enCours.delete(c);
    postordre.push(c);
  };
  if (par.has(d.initiale)) visiter(d.initiale);
  const ordre = postordre.reverse().map((c) => par.get(c)!);
  const parcours = [...ordre.filter((e) => !e.finale), ...ordre.filter((e) => e.finale)].map((etape) => ({ etape, horsParcours: false }));
  return [...parcours, ...d.etapes.filter((e) => !vus.has(e.code)).map((etape) => ({ etape, horsParcours: true }))];
}

/** Codes des rôles et des modèles cités par une définition. */
function citations(d: DefinitionBrouillon) {
  const roles = new Set<string>();
  for (const e of d.etapes) {
    if (e.role) roles.add(e.role);
    if (e.escalade?.role) roles.add(e.escalade.role);
  }
  return { roles: [...roles], modeles: [...new Set(d.transitions.flatMap((t) => t.documents ?? []))] };
}

export type EtatBrouillon = { erreurs: string[]; avertissements: string[] };

/** Ce qui empêche la publication (erreurs) et ce qui mérite attention (avertissements). */
export async function etatBrouillon(sql: Sql | Tx, brut: unknown, fonction: string): Promise<EtatBrouillon> {
  const c = controlerDefinition(brut);
  const erreurs = c.ok ? [] : [...c.erreurs];
  const d = lireBrouillon(brut);
  const suivis = new Set(declencheursDe(fonction).map((x) => x.code));
  for (const t of d.transitions) {
    if (t.declencheur && !suivis.has(t.declencheur)) erreurs.push(`Suite « ${t.libelle} » : le déclencheur « ${t.declencheur} » n'existe pas pour cette fonction.`);
  }
  const { roles, modeles } = citations(d);
  const avertissements: string[] = [];
  if (roles.length) {
    const connus = await sql<{ code: string; titulaires: number }[]>`
      select r.code, (select count(*) from affectation a
                      where a.role_id = r.id and a.debut <= current_date and (a.fin is null or a.fin >= current_date))::int as titulaires
      from role r where r.code in ${sql(roles)} and r.actif and r.espace = 'agents'`;
    const parCode = new Map(connus.map((x) => [x.code, x.titulaires]));
    for (const r of roles) {
      if (!parCode.has(r)) erreurs.push(`Rôle « ${r} » inconnu ou inactif : le créer dans Paramétrage → Rôles.`);
      else if (!parCode.get(r)) avertissements.push(`Personne n'a aujourd'hui le rôle « ${r} » : ses tâches n'auraient pas de titulaire.`);
    }
  }
  const absents = await modelesAbsents(sql, modeles);
  for (const m of absents) erreurs.push(`Modèle de document « ${m} » inconnu ou inactif (Paramétrage → Modèles).`);
  return { erreurs, avertissements };
}

// ── Écritures ───────────────────────────────────────────────────────────

const codeCircuit = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9_-]{1,60}$/, "Code : minuscules, chiffres, « _ » ou « - », 2 à 61 caractères.");

export const schemaNouveauCircuit = z.object({
  code: codeCircuit,
  fonction: z.enum(FONCTIONS, "Choisir la fonction."),
  libelle: z.string().trim().min(2, "Renseigner le nom du circuit.").max(200, "200 caractères au plus."),
});

/** Code tiré d'un libellé, au format des codes d'étape et d'action : « Déclarer recevable » → declarer_recevable. */
export function codeEtapeDe(libelle: string): string {
  return libelle
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 41)
    .replace(/_+$/, "");
}

/** Crée un circuit et son premier brouillon : une étape d'instruction et une clôture, à compléter. */
export async function creerCircuit(sql: Sql, qui: Auteur, donnees: unknown): Promise<string> {
  const n = valider(schemaNouveauCircuit, donnees);
  const squelette: DefinitionBrouillon = {
    initiale: "instruction",
    etapes: [
      { code: "instruction", libelle: "Instruction", acteur: "agence", relances: [], finale: false },
      { code: "cloture", libelle: "Clôture", acteur: "systeme", relances: [], finale: true, issue: "clos" },
    ],
    transitions: [{ de: "instruction", vers: "cloture", action: "clore", libelle: "Clore le dossier", motif: "facultatif", documents: [] }],
  };
  return sql.begin(async (tx) => {
    const [c] = await tx<{ id: string }[]>`
      insert into circuit (code, fonction, libelle, cree_par) values (${n.code}, ${n.fonction}, ${n.libelle}, ${qui.compteId})
      on conflict (code) do nothing returning id`;
    if (!c) throw new ErreurMetier(`Le code « ${n.code} » est déjà celui d'un circuit : en choisir un autre.`);
    await tx`insert into circuit_version (circuit_id, numero, statut, definition, cree_par)
             values (${c.id}, 1, 'brouillon', ${tx.json(squelette as postgres.JSONValue)}, ${qui.compteId})`;
    await journaliser(tx, {
      action: "parametrage", compteId: qui.compteId, adresseIp: qui.adresseIp, entite: "circuit", entiteId: c.id,
      details: { operation: "creation", code: n.code, fonction: n.fonction, libelle: n.libelle },
    });
    return n.code;
  });
}

async function circuitVerrouille(tx: Tx, code: string): Promise<{ id: string; libelle: string; fonction: Fonction }> {
  const [c] = await tx<{ id: string; libelle: string; fonction: Fonction }[]>`select id, libelle, fonction from circuit where code = ${code}`;
  if (!c) throw new Introuvable();
  await tx`select pg_advisory_xact_lock(hashtext(${"circuit:" + c.id}))`;
  return c;
}

/** Ouvre un brouillon, copie de la version en vigueur ; rend celui qui existe déjà. */
export async function ouvrirBrouillon(sql: Sql, qui: Auteur, code: string): Promise<number> {
  return sql.begin(async (tx) => {
    const c = await circuitVerrouille(tx, code);
    const [b] = await tx<{ numero: number }[]>`select numero from circuit_version where circuit_id = ${c.id} and statut = 'brouillon'`;
    if (b) return b.numero;
    const [v] = await tx<{ numero: number }[]>`
      insert into circuit_version (circuit_id, numero, statut, definition, cree_par)
      select ${c.id}, (select max(numero) + 1 from circuit_version where circuit_id = ${c.id}), 'brouillon', p.definition, ${qui.compteId}
      from circuit_version p where p.circuit_id = ${c.id} and p.statut = 'publiee'
      returning numero`;
    if (!v) throw new ErreurMetier("Ce circuit n'a pas de version en vigueur à copier.");
    await journaliser(tx, {
      action: "parametrage", compteId: qui.compteId, adresseIp: qui.adresseIp, entite: "circuit", entiteId: c.id,
      details: { operation: "brouillon", code, version: v.numero },
    });
    return v.numero;
  });
}

/** Applique une modification au brouillon, sous verrou. */
async function modifierBrouillon(sql: Sql, code: string, f: (d: DefinitionBrouillon, fonction: Fonction) => void): Promise<void> {
  await sql.begin(async (tx) => {
    const c = await circuitVerrouille(tx, code);
    const [b] = await tx<{ id: string; definition: unknown }[]>`
      select id, definition from circuit_version where circuit_id = ${c.id} and statut = 'brouillon'`;
    if (!b) throw new ErreurMetier("Ce brouillon a été publié ou abandonné entre-temps : rechargez la page.");
    const d = lireBrouillon(b.definition);
    f(d, c.fonction);
    await tx`update circuit_version set definition = ${tx.json(d as postgres.JSONValue)} where id = ${b.id}`;
  });
}

const entier = (quoi: string, max: number) =>
  z
    .string()
    .trim()
    .transform((x) => (x === "" ? null : Number(x)))
    .refine((x) => x === null || (Number.isInteger(x) && x >= 0 && x <= max), `${quoi} : un nombre entier de jours, ${max} au plus.`);
const roleCode = z
  .string()
  .trim()
  .transform((x) => x || null)
  .refine((x) => x === null || /^[a-z0-9][a-z0-9_-]{1,40}$/.test(x), "Rôle inconnu : rechargez la page.");

export const schemaSaisieEtape = z.object({
  code: z.string().trim().toLowerCase(),
  libelle: z.string().trim().min(2, "Renseigner le nom de l'étape (2 caractères au moins).").max(200, "200 caractères au plus."),
  acteur: z.enum(["agence", "demandeur", "systeme"], "Choisir qui agit."),
  role: roleCode,
  delai: entier("Délai", 3650),
  unite: z.enum(["ouvres", "calendaires"], "Choisir l'unité du délai."),
  relances: z
    .string()
    .trim()
    .transform((x) => (x ? x.split(/[\s,;]+/).filter(Boolean).map(Number) : []))
    .refine((l) => l.every((n) => Number.isInteger(n) && n >= 1 && n <= 365), "Relances : des nombres de jours séparés par des virgules (ex. 3, 1).")
    .refine((l) => l.length <= 5, "Cinq relances au plus."),
  escalade_apres: entier("Escalade", 365),
  escalade_role: roleCode,
  finale: z.boolean(),
  issue: z.enum(["", "clos", "abandonne"]),
});

/** Une étape saisie, contrôlée seule (le graphe l'est à la publication). */
export function etapeSaisie(brut: unknown, ancien: string | null): Etape {
  const s = valider(schemaSaisieEtape, brut);
  const code = ancien ?? (s.code || codeEtapeDe(s.libelle));
  if (!/^[a-z0-9][a-z0-9_]{1,40}$/.test(code)) {
    throw new ErreurMetier("Code de l'étape : minuscules, chiffres et « _ », 2 à 41 caractères.");
  }
  if (s.finale) {
    if (s.delai !== null || s.relances.length || s.escalade_apres !== null || s.escalade_role) {
      throw new ErreurMetier("Une étape finale n'a ni délai, ni relance, ni escalade : videz ces champs.");
    }
  } else if (s.issue) throw new ErreurMetier("Seule une étape finale a une issue : décochez-la ou cochez « Étape finale ».");
  if (s.acteur === "agence" && !s.finale && !s.role) throw new ErreurMetier("Choisir le rôle qui agit à cette étape.");
  if (s.acteur !== "agence" && s.role) throw new ErreurMetier("Un rôle ne s'indique que pour une étape de l'agence.");
  if ((s.relances.length || s.escalade_apres !== null) && s.delai === null) {
    throw new ErreurMetier("Une relance ou une escalade suppose un délai : renseignez-le.");
  }
  if ((s.escalade_apres === null) !== (s.escalade_role === null)) {
    throw new ErreurMetier("Escalade : indiquer à la fois le nombre de jours et le rôle, ou aucun des deux.");
  }
  const e = {
    code,
    libelle: s.libelle,
    acteur: s.acteur,
    ...(s.role ? { role: s.role } : {}),
    ...(s.delai !== null ? { delai: { jours: s.delai, unite: s.unite } } : {}),
    relances: [...new Set(s.relances)].sort((a, b) => b - a),
    ...(s.escalade_apres !== null && s.escalade_role ? { escalade: { apres: s.escalade_apres, role: s.escalade_role } } : {}),
    finale: s.finale,
    ...(s.finale && s.issue ? { issue: s.issue } : {}),
  };
  return schemaEtape.parse(e);
}

export async function enregistrerEtape(sql: Sql, code: string, ancien: string | null, brut: unknown): Promise<string> {
  const e = etapeSaisie(brut, ancien);
  await modifierBrouillon(sql, code, (d) => {
    const i = d.etapes.findIndex((x) => x.code === e.code);
    if (ancien === null) {
      if (i >= 0) throw new ErreurMetier(`Une étape porte déjà le code « ${e.code} » : en choisir un autre.`);
      d.etapes.push(e);
      if (!d.initiale) d.initiale = e.code;
    } else {
      if (i < 0) throw new Introuvable();
      d.etapes[i] = e;
      if (e.finale) {
        if (d.initiale === e.code) throw new ErreurMetier("L'étape initiale ne peut pas être finale : choisissez d'abord une autre étape initiale (Réglages).");
        if (d.transitions.some((t) => t.de === e.code)) throw new ErreurMetier("Une étape finale n'a pas de suite : retirez d'abord ses suites.");
      }
    }
  });
  return e.code;
}

export async function retirerEtape(sql: Sql, code: string, etape: string): Promise<void> {
  await modifierBrouillon(sql, code, (d) => {
    if (!d.etapes.some((x) => x.code === etape)) throw new Introuvable();
    if (d.initiale === etape) throw new ErreurMetier("C'est l'étape initiale : choisissez d'abord une autre étape initiale (Réglages).");
    d.etapes = d.etapes.filter((x) => x.code !== etape);
    d.transitions = d.transitions.filter((t) => t.de !== etape && t.vers !== etape);
  });
}

export const schemaSaisieTransition = z.object({
  de: z.string().trim().min(1, "Choisir l'étape de départ."),
  vers: z.string().trim().min(1, "Choisir l'étape d'arrivée."),
  action: z.string().trim().toLowerCase(),
  libelle: z.string().trim().min(2, "Renseigner le nom de l'action (2 caractères au moins).").max(120, "120 caractères au plus."),
  motif: z.enum(["interdit", "facultatif", "obligatoire"], "Choisir si un motif est demandé."),
  documents: z.array(z.string()).max(5, "Cinq documents au plus."),
  /** Vide : un agent franchit la suite ; sinon, elle suit le travail (modules/circuits/declencheurs.ts). */
  declencheur: z.string().trim().default(""),
});

/** Ajoute ou corrige une suite ; « ancienne » vaut « de/action ». Rend la clé de la suite. */
export async function enregistrerTransition(sql: Sql, code: string, ancienne: string | null, brut: unknown): Promise<string> {
  const s = valider(schemaSaisieTransition, brut);
  const [aDe, aAction] = ancienne ? ancienne.split("/") : [null, null];
  const action = aAction ?? (s.action || codeEtapeDe(s.libelle));
  const de = aDe ?? s.de;
  if (!/^[a-z0-9][a-z0-9_]{1,40}$/.test(action)) throw new ErreurMetier("Code de l'action : minuscules, chiffres et « _ », 2 à 41 caractères.");
  if (s.declencheur && s.motif === "obligatoire") throw new ErreurMetier("Une suite qui avance d'elle-même ne peut pas exiger de motif : choisissez « facultatif » ou « interdit ».");
  if (s.declencheur && s.documents.length) throw new ErreurMetier("Une suite qui avance d'elle-même ne produit pas de document : retirez les documents ou laissez-la à un agent.");
  const t = schemaTransition.parse({
    de, vers: s.vers, action, libelle: s.libelle, motif: s.motif, documents: [...new Set(s.documents)],
    ...(s.declencheur ? { declencheur: s.declencheur } : {}),
  });
  await modifierBrouillon(sql, code, (d, fonction) => {
    if (t.declencheur && !declencheursDe(fonction).some((x) => x.code === t.declencheur)) throw new ErreurMetier("Déclencheur inconnu pour cette fonction : rechargez la page.");
    if (t.declencheur && d.transitions.some((x) => x.de === t.de && x.action !== t.action && x.declencheur === t.declencheur))
      throw new ErreurMetier("Une autre suite de cette étape suit déjà ce déclencheur.");
    const depart = d.etapes.find((x) => x.code === t.de);
    if (!depart || !d.etapes.some((x) => x.code === t.vers)) throw new ErreurMetier("Étape inconnue : rechargez la page.");
    if (depart.finale) throw new ErreurMetier("Une étape finale n'a pas de suite.");
    const i = d.transitions.findIndex((x) => x.de === t.de && x.action === t.action);
    if (ancienne === null) {
      if (i >= 0) throw new ErreurMetier(`L'étape a déjà une action « ${t.action} » : changez le nom de l'action.`);
      d.transitions.push(t);
    } else {
      if (i < 0) throw new Introuvable();
      d.transitions[i] = t;
    }
  });
  return `${t.de}/${t.action}`;
}

export async function retirerTransition(sql: Sql, code: string, cle: string): Promise<void> {
  await modifierBrouillon(sql, code, (d) => {
    const n = d.transitions.length;
    d.transitions = d.transitions.filter((t) => `${t.de}/${t.action}` !== cle);
    if (d.transitions.length === n) throw new Introuvable();
  });
}

export const schemaReglages = z.object({
  libelle: z.string().trim().min(2, "Renseigner le nom du circuit.").max(200, "200 caractères au plus."),
  initiale: z.string().trim().min(1, "Choisir l'étape initiale."),
  delai_global: entier("Délai global", 3650),
  unite: z.enum(["ouvres", "calendaires"], "Choisir l'unité du délai."),
});

/** Nom du circuit (pris en compte à la publication), étape initiale et délai global du brouillon. */
export async function reglerBrouillon(sql: Sql, code: string, brut: unknown): Promise<void> {
  const r = valider(schemaReglages, brut);
  await modifierBrouillon(sql, code, (d) => {
    const e = d.etapes.find((x) => x.code === r.initiale);
    if (!e) throw new ErreurMetier("Étape initiale inconnue : rechargez la page.");
    if (e.finale) throw new ErreurMetier("L'étape initiale ne peut pas être finale.");
    d.initiale = r.initiale;
    if (r.delai_global === null || r.delai_global === 0) delete d.delai_global;
    else d.delai_global = { jours: r.delai_global, unite: r.unite };
    (d as DefinitionBrouillon & { libelle?: string }).libelle = r.libelle;
  });
}

/** Nom proposé par le brouillon (réglages), sinon celui du circuit. */
export function libelleBrouillon(brut: unknown, defaut: string): string {
  const l = (brut as { libelle?: unknown } | null)?.libelle;
  return typeof l === "string" && l ? l : defaut;
}

export async function abandonnerBrouillon(sql: Sql, qui: Auteur, code: string): Promise<void> {
  await sql.begin(async (tx) => {
    const c = await circuitVerrouille(tx, code);
    const [b] = await tx<{ numero: number }[]>`
      delete from circuit_version where circuit_id = ${c.id} and statut = 'brouillon' returning numero`;
    if (!b) throw new ErreurMetier("Il n'y a plus de brouillon : rechargez la page.");
    await journaliser(tx, {
      action: "parametrage", compteId: qui.compteId, adresseIp: qui.adresseIp, entite: "circuit", entiteId: c.id,
      details: { operation: "abandon_brouillon", code, version: b.numero },
    });
  });
}

type Ecarts = { ajoutees: string[]; retirees: string[]; modifiees: string[] };

/** Forme canonique d'une valeur JSON (clés triées) : la base réordonne les clés d'un jsonb. */
export function canonique(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonique).join(",")}]`;
  if (x && typeof x === "object") {
    const o = x as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonique(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(x ?? null);
}

function comparer<T>(avant: T[], apres: T[], cle: (x: T) => string): Ecarts {
  const a = new Map(avant.map((x) => [cle(x), canonique(x)]));
  const b = new Map(apres.map((x) => [cle(x), canonique(x)]));
  return {
    ajoutees: [...b.keys()].filter((k) => !a.has(k)),
    retirees: [...a.keys()].filter((k) => !b.has(k)),
    modifiees: [...b.keys()].filter((k) => a.has(k) && a.get(k) !== b.get(k)),
  };
}

/** Ce qui change d'une version à l'autre (journal de publication, écran). */
export function ecartsDefinition(avant: DefinitionBrouillon | null, apres: DefinitionBrouillon) {
  const vide: DefinitionBrouillon = { initiale: "", etapes: [], transitions: [] };
  const a = avant ?? vide;
  return {
    etapes: comparer(a.etapes, apres.etapes, (e) => e.code),
    transitions: comparer(a.transitions, apres.transitions, (t) => `${t.de}/${t.action}`),
    ...(a.initiale !== apres.initiale ? { initiale: { avant: a.initiale || null, apres: apres.initiale } } : {}),
    ...(canonique(a.delai_global) !== canonique(apres.delai_global)
      ? { delai_global: { avant: a.delai_global ?? null, apres: apres.delai_global ?? null } }
      : {}),
  };
}

/**
 * Publie le brouillon lu (numéro revérifié) : contrôle complet, puis il
 * remplace la version en vigueur. Les dossiers en cours ne changent pas de version.
 */
export async function publierBrouillon(sql: Sql, qui: Auteur, code: string, numeroLu: number): Promise<number> {
  return sql.begin(async (tx) => {
    const c = await circuitVerrouille(tx, code);
    const [b] = await tx<{ id: string; numero: number; definition: unknown }[]>`
      select id, numero, definition from circuit_version where circuit_id = ${c.id} and statut = 'brouillon'`;
    if (!b || b.numero !== numeroLu) throw new ErreurMetier("Le brouillon a changé entre-temps : rechargez la page.");
    const etat = await etatBrouillon(tx, b.definition, c.fonction);
    if (etat.erreurs.length) throw new ErreurMetier(`Publication refusée : ${etat.erreurs.length} point(s) à corriger, listés sur la page.`);
    const ctl = controlerDefinition(b.definition);
    if (!ctl.ok) throw new ErreurMetier("Publication refusée : rechargez la page.");
    const libelle = libelleBrouillon(b.definition, c.libelle);
    const [avant] = await tx<{ numero: number; definition: unknown }[]>`
      update circuit_version set statut = 'retiree' where circuit_id = ${c.id} and statut = 'publiee' returning numero, definition`;
    // La version publiée garde la seule définition contrôlée (sans le nom proposé).
    await tx`update circuit_version set statut = 'publiee', definition = ${tx.json(ctl.definition as postgres.JSONValue)},
               publiee_le = now(), publiee_par = ${qui.compteId}
             where id = ${b.id}`;
    if (libelle !== c.libelle) await tx`update circuit set libelle = ${libelle} where id = ${c.id}`;
    await journaliser(tx, {
      action: "parametrage", compteId: qui.compteId, adresseIp: qui.adresseIp, entite: "circuit", entiteId: c.id,
      details: {
        operation: "publication",
        code,
        version: b.numero,
        remplace: avant?.numero ?? null,
        ...(libelle !== c.libelle ? { libelle: { avant: c.libelle, apres: libelle } } : {}),
        changements: ecartsDefinition(avant ? lireBrouillon(avant.definition) : null, lireBrouillon(ctl.definition)),
        avertissements: etat.avertissements,
      },
    });
    return b.numero;
  });
}

/** Rôles des agents (choix des étapes et des escalades). */
export async function rolesAgents(sql: Sql): Promise<{ code: string; libelle: string; actif: boolean }[]> {
  return sql<{ code: string; libelle: string; actif: boolean }[]>`select code, libelle, actif from role where espace = 'agents' order by libelle`;
}

/** Modèles de documents d'une fonction (et transverses) qui peuvent être produits. */
export async function modelesActifs(sql: Sql, fonction: string): Promise<{ code: string; libelle: string }[]> {
  return sql<{ code: string; libelle: string }[]>`
    select m.code, m.libelle from modele_document m
    where m.actif and m.fonction in (${fonction}, 'transverse') and exists (select 1 from modele_version v where v.modele_id = m.id)
    order by m.libelle`;
}
