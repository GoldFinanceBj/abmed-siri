import "server-only";
import { z } from "zod";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import { PAYS, type CodePays } from "@/lib/pays";
import { FONCTIONS, type Fonction } from "@/modules/circuits/definition";
import { champsDuGabarit, controlerGabarit, pageDocument, piedDePage, remplir, valeursSpecimen } from "@/modules/documents/gabarit";
import { valider, type Auteur } from "@/modules/referentiels/saisie";

// Paramétrage des modèles de documents (droit parametrage.modeles, vérifié par
// l'appelant). Une version enregistrée ne change plus (trigger de 0008) : on
// en enregistre une nouvelle, et les documents déjà produits gardent la leur.
// Un modèle ne s'efface pas : il se retire, sauf s'il est produit par un
// circuit en vigueur. Chaque geste est journalisé (« parametrage »).

export type Visibilite = "dossier" | "interne";
export const VISIBILITES: Record<Visibilite, string> = {
  dossier: "Remis au demandeur (visible dans son espace)",
  interne: "Reste à l'agence (rapport, fiche interne)",
};

/** Où un modèle est produit : en franchissant une étape d'un circuit. */
export type Usage = {
  modele: string;
  circuit: string;
  circuit_libelle: string;
  statut: "publiee" | "brouillon";
  version: number;
  etape: string;
  action: string;
};

export type LigneModele = {
  id: string;
  code: string;
  libelle: string;
  fonction: Fonction;
  visibilite: Visibilite;
  actif: boolean;
  version: number | null;
  version_le: Date | null;
  documents: number;
  usages: Usage[];
};

/** Étapes des circuits (en vigueur ou en brouillon) qui produisent des modèles. */
async function usages(sql: Sql, code?: string): Promise<Usage[]> {
  return sql<Usage[]>`
    select d as modele, c.code as circuit, c.libelle as circuit_libelle, cv.statut, cv.numero as version,
      coalesce((select e->>'libelle' from jsonb_array_elements(cv.definition->'etapes') e where e->>'code' = t->>'de'), t->>'de') as etape,
      t->>'libelle' as action
    from circuit_version cv
    join circuit c on c.id = cv.circuit_id
    cross join lateral jsonb_array_elements(cv.definition->'transitions') t
    cross join lateral jsonb_array_elements_text(coalesce(t->'documents', '[]'::jsonb)) d
    where cv.statut in ('publiee', 'brouillon') ${code ? sql`and d = ${code}` : sql``}
    order by c.libelle, cv.statut desc, etape`;
}

/** Tous les modèles, retirés compris, avec leur dernière version et où ils servent. */
export async function listeModeles(sql: Sql): Promise<LigneModele[]> {
  const [lignes, u] = await Promise.all([
    sql<Omit<LigneModele, "usages">[]>`
      select m.id, m.code, m.libelle, m.fonction, m.visibilite, m.actif, v.numero as version, v.cree_le as version_le,
        (select count(*) from document d join modele_version x on x.id = d.modele_version_id where x.modele_id = m.id)::int as documents
      from modele_document m
      left join lateral (select numero, cree_le from modele_version where modele_id = m.id order by numero desc limit 1) v on true
      order by m.libelle`,
    usages(sql),
  ]);
  return lignes.map((l) => ({ ...l, usages: u.filter((x) => x.modele === l.code) }));
}

export type VersionModele = { numero: number; gabarit: string; cree_le: Date; auteur: string | null; documents: number };
export type FicheModele = { modele: Omit<LigneModele, "usages" | "version" | "version_le" | "documents">; versions: VersionModele[]; usages: Usage[] };

/** Un modèle et toutes ses versions (la plus récente d'abord). */
export async function ficheModele(sql: Sql, code: string): Promise<FicheModele | null> {
  const [modele] = await sql<FicheModele["modele"][]>`
    select id, code, libelle, fonction, visibilite, actif from modele_document where code = ${code}`;
  if (!modele) return null;
  const [versions, u] = await Promise.all([
    sql<VersionModele[]>`
      select v.numero, v.gabarit, v.cree_le,
        nullif(trim(concat_ws(' ', c.prenom, c.nom)), '') as auteur,
        (select count(*) from document d where d.modele_version_id = v.id)::int as documents
      from modele_version v left join compte c on c.id = v.cree_par
      where v.modele_id = ${modele.id}
      order by v.numero desc`,
    usages(sql, code),
  ]);
  return { modele, versions, usages: u };
}

// ── Saisie ──────────────────────────────────────────────────────────────

const libelle = z.string().trim().min(2, "Nom du modèle : 2 caractères au moins.").max(200, "Nom du modèle : 200 caractères au plus.");
const fonction = z.enum(FONCTIONS, "Choisir la fonction.");
const visibilite = z.enum(["dossier", "interne"], "Choisir à qui le document est remis.");

/** Code tiré d'un nom : « Lettre de refus d'AMM » → lettre_de_refus_d_amm. */
export function codeModeleDe(nom: string): string {
  return nom
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 41)
    .replace(/_+$/, "");
}

/** Point de départ d'un nouveau modèle : un titre, un paragraphe, la signature. */
export const MODELE_VIERGE = `<h1>{{document.titre}}</h1>

<p>Dossier n° {{dossier.numero}}, déposé le {{dossier.date_depot}} : {{dossier.objet}}.</p>

<p>…</p>

<p style="margin-top:14mm;text-align:right">Le Directeur général</p>
`;

export type NouveauModele = { libelle: string; code: string; fonction: string; visibilite: string; depuis: string };

/** Crée un modèle et sa version 1 (vierge, ou copie de la dernière version d'un autre modèle). */
export async function creerModele(sql: Sql, qui: Auteur, brut: NouveauModele): Promise<string> {
  const m = valider(z.object({ libelle, fonction, visibilite }), brut);
  const code = brut.code.trim() ? brut.code.trim() : codeModeleDe(m.libelle);
  if (!/^[a-z0-9][a-z0-9_]{1,40}$/.test(code)) {
    throw new ErreurMetier("Code : minuscules, chiffres et _ (2 à 41 caractères), par exemple lettre_refus_amm.");
  }
  return sql.begin(async (tx) => {
    let gabarit = MODELE_VIERGE;
    if (brut.depuis) {
      const [src] = await tx<{ gabarit: string }[]>`
        select v.gabarit from modele_document m join modele_version v on v.modele_id = m.id
        where m.code = ${brut.depuis} order by v.numero desc limit 1`;
      if (!src) throw new ErreurMetier("Le modèle à copier n'existe plus : choisissez-en un autre.");
      gabarit = src.gabarit;
    }
    const [homonyme] = await tx<{ code: string }[]>`select code from modele_document where lower(libelle) = lower(${m.libelle})`;
    if (homonyme) throw new ErreurMetier(`Un modèle porte déjà ce nom (code ${homonyme.code}) : choisissez un autre nom.`);
    const [existe] = await tx<{ libelle: string }[]>`select libelle from modele_document where code = ${code}`;
    if (existe) throw new ErreurMetier(`Le code « ${code} » est déjà pris par « ${existe.libelle} » : choisissez-en un autre.`);
    const [cree] = await tx<{ id: string }[]>`
      insert into modele_document (code, libelle, fonction, visibilite, cree_par)
      values (${code}, ${m.libelle}, ${m.fonction}, ${m.visibilite}, ${qui.compteId}) returning id`;
    await tx`insert into modele_version (modele_id, numero, gabarit, cree_par) values (${cree!.id}, 1, ${gabarit}, ${qui.compteId})`;
    await journaliser(tx, {
      action: "parametrage",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "modele_document",
      entiteId: cree!.id,
      details: { operation: "creation", code, libelle: m.libelle, fonction: m.fonction, visibilite: m.visibilite, version: 1, depuis: brut.depuis || null },
    });
    return code;
  });
}

/**
 * Enregistre une nouvelle version. `numeroLu` est la version sur laquelle
 * l'agent travaillait : si une autre a été enregistrée entre-temps, refus
 * (son travail n'écrase pas celui d'un collègue).
 */
export async function enregistrerVersion(sql: Sql, qui: Auteur, code: string, numeroLu: number, gabarit: string): Promise<number> {
  const texte = gabarit.replace(/\r\n/g, "\n");
  const erreurs = controlerGabarit(texte);
  if (erreurs.length) throw new ErreurMetier(erreurs.join(" "));
  return sql.begin(async (tx) => {
    const [m] = await tx<{ id: string }[]>`select id from modele_document where code = ${code} for update`;
    if (!m) throw new Introuvable();
    const [der] = await tx<{ numero: number; gabarit: string }[]>`
      select numero, gabarit from modele_version where modele_id = ${m.id} order by numero desc limit 1`;
    if (der && der.numero !== numeroLu) {
      throw new ErreurMetier(
        `La version ${der.numero} a été enregistrée entre-temps : copiez votre texte, rechargez la page et reportez vos modifications.`,
      );
    }
    if (der && der.gabarit === texte) throw new ErreurMetier("Le texte n'a pas changé : rien à enregistrer.");
    const numero = (der?.numero ?? 0) + 1;
    await tx`insert into modele_version (modele_id, numero, gabarit, cree_par) values (${m.id}, ${numero}, ${texte}, ${qui.compteId})`;
    const avant = new Set(der ? champsDuGabarit(der.gabarit) : []);
    const apres = new Set(champsDuGabarit(texte));
    await journaliser(tx, {
      action: "parametrage",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "modele_document",
      entiteId: m.id,
      details: {
        operation: "version",
        code,
        version: numero,
        champs_ajoutes: [...apres].filter((c) => !avant.has(c)),
        champs_retires: [...avant].filter((c) => !apres.has(c)),
      },
    });
    return numero;
  });
}

/** Nom, fonction et destinataire d'un modèle ; les documents déjà produits gardent leur titre. */
export async function reglerModele(sql: Sql, qui: Auteur, code: string, brut: { libelle: string; fonction: string; visibilite: string }) {
  const r = valider(z.object({ libelle, fonction, visibilite }), brut);
  await sql.begin(async (tx) => {
    const [m] = await tx<{ id: string; libelle: string; fonction: string; visibilite: string }[]>`
      select id, libelle, fonction, visibilite from modele_document where code = ${code} for update`;
    if (!m) throw new Introuvable();
    const [homonyme] = await tx<{ code: string }[]>`
      select code from modele_document where lower(libelle) = lower(${r.libelle}) and id <> ${m.id}`;
    if (homonyme) throw new ErreurMetier(`Un modèle porte déjà ce nom (code ${homonyme.code}) : choisissez un autre nom.`);
    const changes: Record<string, { avant: string; apres: string }> = {};
    for (const k of ["libelle", "fonction", "visibilite"] as const) if (m[k] !== r[k]) changes[k] = { avant: m[k], apres: r[k] };
    if (!Object.keys(changes).length) throw new ErreurMetier("Rien n'a changé.");
    await tx`update modele_document set libelle = ${r.libelle}, fonction = ${r.fonction}, visibilite = ${r.visibilite} where id = ${m.id}`;
    await journaliser(tx, {
      action: "parametrage",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "modele_document",
      entiteId: m.id,
      details: { operation: "reglages", code, changements: changes },
    });
  });
}

/**
 * Retire un modèle (plus proposé, plus produit) ou le reprend. Refusé tant
 * qu'un circuit en vigueur le produit : il faut d'abord l'en retirer.
 */
export async function basculerModele(sql: Sql, qui: Auteur, code: string, actif: boolean): Promise<void> {
  if (!actif) {
    const u = (await usages(sql, code)).filter((x) => x.statut === "publiee");
    if (u.length) {
      const ou = u.map((x) => `« ${x.circuit_libelle} » (étape « ${x.etape} »)`).join(", ");
      throw new ErreurMetier(`Ce modèle est produit par le circuit ${ou} : retirez-le d'abord de ce circuit, puis publiez-le.`);
    }
  }
  await sql.begin(async (tx) => {
    const [m] = await tx<{ id: string; actif: boolean }[]>`select id, actif from modele_document where code = ${code} for update`;
    if (!m) throw new Introuvable();
    if (m.actif === actif) throw new ErreurMetier(actif ? "Ce modèle est déjà en service." : "Ce modèle est déjà retiré.");
    await tx`update modele_document set actif = ${actif} where id = ${m.id}`;
    await journaliser(tx, {
      action: "parametrage",
      compteId: qui.compteId,
      adresseIp: qui.adresseIp,
      entite: "modele_document",
      entiteId: m.id,
      details: { operation: actif ? "reprise" : "retrait", code },
    });
  });
}

// ── Aperçu ──────────────────────────────────────────────────────────────

export type Apercu = { html: string | null; erreurs: string[]; manquants: string[] };

/**
 * Page A4 remplie avec le dossier fictif, filigrane « SPÉCIMEN ». Rien n'est
 * rendu tant que le texte contient une erreur : l'écran la montre à la place.
 */
export function apercuModele(pays: CodePays, titre: string, gabarit: string, date: string): Apercu {
  const erreurs = controlerGabarit(gabarit);
  if (erreurs.length) return { html: null, erreurs, manquants: [] };
  const a = PAYS[pays];
  const agence = { nom: a.nomAgence, sigle: a.agence, pays: a.nom };
  const valeurs = valeursSpecimen(agence, titre, date, champsDuGabarit(gabarit));
  const { html: corps, manquants } = remplir(gabarit, valeurs);
  return {
    html: pageDocument({
      agence,
      titre,
      numero: valeurs["document.numero"]!,
      date,
      code: valeurs["document.code"]!,
      urlVerification: "https://exemple.invalid/verifier/XXXX-XXXX-XXXX",
      corps,
      filigrane: "SPÉCIMEN",
    }),
    erreurs: [],
    manquants,
  };
}

/** Une version précise d'un modèle (PDF d'essai). */
export async function versionDuModele(sql: Sql, code: string, numero: number): Promise<{ libelle: string; gabarit: string } | null> {
  const [v] = await sql<{ libelle: string; gabarit: string }[]>`
    select m.libelle, v.gabarit from modele_document m join modele_version v on v.modele_id = m.id
    where m.code = ${code} and v.numero = ${numero}`;
  return v ?? null;
}

/** Pied de page du spécimen (PDF d'essai). */
export function piedSpecimen(pays: CodePays): string {
  const a = PAYS[pays];
  return piedDePage({ agence: { nom: a.nomAgence, sigle: a.agence, pays: a.nom }, numero: "SPÉCIMEN", code: "XXXX-XXXX-XXXX" });
}
