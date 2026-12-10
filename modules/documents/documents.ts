import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type postgres from "postgres";
import type { Sql } from "@/lib/base";
import { ErreurMetier } from "@/lib/erreurs";
import { formatDate } from "@/lib/format";
import { journaliser, type Evenement } from "@/lib/journal";
import { PAYS, type CodePays } from "@/lib/pays";
import type { Stockage } from "@/lib/stockage";
import { LIBELLES_FONCTIONS, type Fonction } from "@/modules/circuits/definition";
import {
  CHAMPS,
  codeVerification,
  type Champ,
  controlerGabarit,
  nomFichierDocument,
  pageDocument,
  piedDePage,
  remplir,
} from "@/modules/documents/gabarit";
import type { Convertisseur } from "@/modules/documents/gotenberg";
import { nomDeCle } from "@/modules/ged/regles";

// Documents produits par SIRI : la demande (dans la transaction du geste qui
// la provoque : étape franchie, production à la demande), puis la production
// du PDF, en tâche de fond (après la réponse, et repris par la cron). Pas
// d'import de lib/autorisation : les droits sont vérifiés par l'appelant, et
// les scripts (cron) s'en servent.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export const ESSAIS_MAX = 5;

// ── Modèles ─────────────────────────────────────────────────────────────

export type NouveauModele = {
  code: string;
  libelle: string;
  fonction: Fonction;
  visibilite: "dossier" | "interne";
  gabarit: string;
  compteId: string | null;
};

/** Crée le modèle s'il n'existe pas et en enregistre une nouvelle version ; journalisé. */
export async function publierModele(sql: Sql, m: NouveauModele): Promise<{ modeleId: string; numero: number }> {
  if (!/^[a-z0-9][a-z0-9_]{1,40}$/.test(m.code)) throw new ErreurMetier("Code du modèle : minuscules, chiffres et _ (2 à 41 caractères).");
  const erreurs = controlerGabarit(m.gabarit);
  if (erreurs.length) throw new ErreurMetier(`Modèle refusé : ${erreurs.join(" ")}`);
  return sql.begin(async (tx) => {
    const [modele] = await tx<{ id: string }[]>`
      insert into modele_document (code, libelle, fonction, visibilite, cree_par)
      values (${m.code}, ${m.libelle}, ${m.fonction}, ${m.visibilite}, ${m.compteId})
      on conflict (code) do update set libelle = excluded.libelle, fonction = excluded.fonction, visibilite = excluded.visibilite
      returning id`;
    await tx`select pg_advisory_xact_lock(hashtext(${"modele:" + modele!.id}))`;
    const [v] = await tx<{ numero: number }[]>`
      insert into modele_version (modele_id, numero, gabarit, cree_par)
      select ${modele!.id}, coalesce(max(numero), 0) + 1, ${m.gabarit}, ${m.compteId}
      from modele_version where modele_id = ${modele!.id}
      returning numero`;
    await journaliser(tx, {
      action: "parametrage",
      compteId: m.compteId,
      entite: "modele_document",
      entiteId: modele!.id,
      details: { code: m.code, version: v!.numero },
    });
    return { modeleId: modele!.id, numero: v!.numero };
  });
}

/** Codes de modèles inconnus ou inactifs, parmi ceux demandés (contrôle d'un circuit avant publication). */
export async function modelesAbsents(sql: Executeur, codes: string[]): Promise<string[]> {
  if (!codes.length) return [];
  const presents = await sql<{ code: string }[]>`
    select m.code from modele_document m
    where m.code in ${sql(codes)} and m.actif and exists (select 1 from modele_version v where v.modele_id = m.id)`;
  const p = new Set(presents.map((x) => x.code));
  return [...new Set(codes)].filter((c) => !p.has(c));
}

export type ModeleDisponible = { code: string; libelle: string; visibilite: "dossier" | "interne" };

/** Modèles actifs d'une fonction (et transverses), pour la production à la demande. */
export async function modelesPour(sql: Sql, fonction: string): Promise<ModeleDisponible[]> {
  return sql<ModeleDisponible[]>`
    select code, libelle, visibilite from modele_document m
    where actif and fonction in (${fonction}, 'transverse') and exists (select 1 from modele_version v where v.modele_id = m.id)
    order by libelle`;
}

// ── Demande ─────────────────────────────────────────────────────────────

export type DemandeDocument = {
  pays: CodePays;
  dossierId: string;
  modeleCode: string;
  compteId: string | null;
  /** Jour de la demande (AAAA-MM-JJ), dans le fuseau du pays : date du document. */
  jour: string;
  /** Adresse publique de SIRI dans le pays (page de vérification). */
  origine: string;
  etapeDossierId?: string | null;
  decision?: string | null;
  motif?: string | null;
  /**
   * Valeurs propres au geste (inspection, rapport, plan d'actions ; établissement
   * d'une mission qui en compte plusieurs) : elles s'ajoutent à celles du
   * dossier, ou les remplacent. Seuls les champs connus (CHAMPS) sont repris.
   */
  complements?: Partial<Record<Champ, string>>;
};

/**
 * Inscrit un document à produire, avec les valeurs du dossier à cet instant.
 * Rend l'évènement à journaliser : l'appelant l'écrit en dernier, dans sa
 * transaction (le journal tient le verrou de sa chaîne jusqu'à la validation).
 */
export async function demanderDocument(tx: Tx, p: DemandeDocument): Promise<{ id: string; numero: string; evenement: Evenement }> {
  const [m] = await tx<{ id: string; code: string; libelle: string; visibilite: "dossier" | "interne"; version_id: string }[]>`
    select m.id, m.code, m.libelle, m.visibilite, v.id as version_id
    from modele_document m
    join lateral (select id from modele_version where modele_id = m.id order by numero desc limit 1) v on true
    where m.code = ${p.modeleCode} and m.actif`;
  if (!m) throw new ErreurMetier(`Le modèle de document « ${p.modeleCode} » n'existe pas ou n'est plus actif : voir Paramétrage → Modèles.`);
  const annee = Number(p.jour.slice(0, 4));
  const [cpt] = await tx<{ dernier: number }[]>`
    insert into compteur_document (annee, dernier) values (${annee}, 1)
    on conflict (annee) do update set dernier = compteur_document.dernier + 1
    returning dernier`;
  const numero = `DOC-${annee}-${String(cpt!.dernier).padStart(5, "0")}`;
  const code = codeVerification();
  const valeurs = await valeursDuDossier(tx, p, { numero, titre: m.libelle, code });
  for (const [k, x] of Object.entries(p.complements ?? {})) if (Object.hasOwn(CHAMPS, k) && typeof x === "string") valeurs[k] = x;
  const [d] = await tx<{ id: string; dossier: string }[]>`
    insert into document (numero, modele_version_id, objet_type, objet_id, etape_dossier_id, titre, visibilite,
                          code_verification, donnees, cree_par)
    values (${numero}, ${m.version_id}, 'dossier', ${p.dossierId}, ${p.etapeDossierId ?? null}, ${m.libelle}, ${m.visibilite},
            ${code}, ${tx.json({ valeurs, verification: `${p.origine}/verifier/${code}` })}, ${p.compteId})
    returning id, (select numero from dossier where id = ${p.dossierId}) as dossier`;
  return {
    id: d!.id,
    numero,
    evenement: {
      action: "document_genere",
      compteId: p.compteId,
      entite: "dossier",
      entiteId: p.dossierId,
      details: { numero: d!.dossier, document: numero, modele: m.code, titre: m.libelle },
    },
  };
}

const texte = (x: unknown): string => (x === null || x === undefined ? "" : String(x));

/** Valeurs que les modèles peuvent employer (modules/documents/gabarit.ts, CHAMPS), lues dans le dossier. */
async function valeursDuDossier(
  tx: Tx,
  p: DemandeDocument,
  doc: { numero: string; titre: string; code: string },
): Promise<Record<string, string>> {
  const [d] = await tx<{
    numero: string; objet: string; fonction: string; date_depot: string; etape_code: string; donnees: Record<string, unknown>;
    demandeur_id: string | null; organisation_id: string | null; produit_id: string | null; etablissement_id: string | null;
    etape_libelle: string | null;
  }[]>`
    select d.numero, d.objet, d.fonction, d.date_depot, d.etape_code, d.donnees, d.demandeur_id, d.organisation_id,
           d.produit_id, d.etablissement_id,
           (select e->>'libelle' from jsonb_array_elements(cv.definition->'etapes') e where e->>'code' = d.etape_code) as etape_libelle
    from dossier d join circuit_version cv on cv.id = d.circuit_version_id
    where d.id = ${p.dossierId}`;
  if (!d) throw new ErreurMetier("Dossier introuvable.");
  const agence = PAYS[p.pays];
  const v: Record<string, string> = {
    "agence.nom": agence.nomAgence,
    "agence.sigle": agence.agence,
    "agence.pays": agence.nom,
    "document.numero": doc.numero,
    "document.date": formatDate(p.jour),
    "document.titre": doc.titre,
    "document.code": doc.code,
    "dossier.numero": d.numero,
    "dossier.objet": d.objet,
    "dossier.fonction": LIBELLES_FONCTIONS[d.fonction as Fonction] ?? d.fonction,
    "dossier.date_depot": formatDate(d.date_depot),
    "dossier.etape": texte(d.etape_libelle ?? d.etape_code),
    "dossier.decision": texte(p.decision),
    "dossier.motif": texte(p.motif),
  };
  for (const [k, x] of Object.entries(d.donnees ?? {})) {
    if (/^[a-z0-9_]{1,40}$/.test(k) && (typeof x === "string" || typeof x === "number" || typeof x === "boolean")) {
      v[`dossier.donnees.${k}`] = String(x);
    }
  }
  const nomDe = (c: { prenom: string | null; nom: string } | undefined) => (c ? [c.prenom, c.nom].filter(Boolean).join(" ") : "");
  if (d.demandeur_id) {
    const [c] = await tx<{ prenom: string | null; nom: string }[]>`select prenom, nom from compte where id = ${d.demandeur_id}`;
    v["demandeur.nom"] = nomDe(c);
  }
  if (p.compteId) {
    const [c] = await tx<{ prenom: string | null; nom: string }[]>`select prenom, nom from compte where id = ${p.compteId}`;
    v["agent.nom"] = nomDe(c);
  }
  if (d.organisation_id) {
    const [o] = await tx<{ raison_sociale: string; sigle: string | null; adresse: string | null; ville: string | null; pays: string }[]>`
      select raison_sociale, sigle, adresse, ville, pays from organisation where id = ${d.organisation_id}`;
    if (o) {
      Object.assign(v, {
        "organisation.raison_sociale": o.raison_sociale,
        "organisation.sigle": texte(o.sigle),
        "organisation.adresse": texte(o.adresse),
        "organisation.ville": texte(o.ville),
        "organisation.pays": o.pays,
      });
    }
  }
  if (d.produit_id) {
    const [pr] = await tx<{ nom: string; forme: string | null; voie: string | null; code_atc: string | null }[]>`
      select nom, code_atc,
        coalesce((select libelle from nomenclature where liste = 'forme' and code = p.forme), p.forme) as forme,
        coalesce((select libelle from nomenclature where liste = 'voie' and code = p.voie), p.voie) as voie
      from produit p where id = ${d.produit_id}`;
    const subs = await tx<{ dci: string; dosage: string | null; unite: string | null }[]>`
      select dci, dosage::text as dosage,
        coalesce((select libelle from nomenclature where liste = 'unite' and code = s.unite), s.unite) as unite
      from produit_substance s where produit_id = ${d.produit_id} order by rang`;
    if (pr) {
      Object.assign(v, {
        "produit.nom": pr.nom,
        "produit.forme": texte(pr.forme),
        "produit.voie": texte(pr.voie),
        "produit.code_atc": texte(pr.code_atc),
        "produit.substances": subs.map((s) => [s.dci, s.dosage?.replace(".", ","), s.unite].filter(Boolean).join(" ")).join(" ; "),
      });
    }
  }
  if (d.etablissement_id) Object.assign(v, await valeursEtablissement(tx, d.etablissement_id));
  return v;
}

/** Champs etablissement.* d'un établissement (aussi pour les lettres d'une mission qui en compte plusieurs). */
export async function valeursEtablissement(tx: Executeur, etablissementId: string): Promise<Partial<Record<Champ, string>>> {
  const [e] = await tx<{
    nom: string; categorie: string; adresse: string | null; commune: string | null; departement: string | null;
    responsable_nom: string | null; responsable_qualite: string | null;
  }[]>`
    select nom, adresse, commune, departement, responsable_nom, responsable_qualite,
      coalesce((select libelle from nomenclature where liste = 'categorie_etablissement' and code = e.categorie), e.categorie) as categorie
    from etablissement e where id = ${etablissementId}`;
  if (!e) return {};
  return {
    "etablissement.nom": e.nom,
    "etablissement.categorie": e.categorie,
    "etablissement.adresse": texte(e.adresse),
    "etablissement.commune": texte(e.commune),
    "etablissement.departement": texte(e.departement),
    "etablissement.responsable": [e.responsable_nom, e.responsable_qualite && `(${e.responsable_qualite})`].filter(Boolean).join(" "),
  };
}

// ── Production ──────────────────────────────────────────────────────────

type LigneAProduire = {
  id: string; numero: string; titre: string; code_verification: string; objet_id: string; essais: number;
  donnees: { valeurs: Record<string, string>; verification: string }; gabarit: string; cree_par: string | null;
};

/** HTML complet d'un document (aussi pour l'aperçu d'un modèle). */
export function rendreDocument(pays: CodePays, l: Pick<LigneAProduire, "numero" | "titre" | "code_verification" | "donnees" | "gabarit">) {
  const agence = PAYS[pays];
  const m = { agence: { nom: agence.nomAgence, sigle: agence.agence, pays: agence.nom }, numero: l.numero, code: l.code_verification };
  const corps = remplir(l.gabarit, l.donnees.valeurs).html;
  return {
    html: pageDocument({ ...m, titre: l.titre, date: l.donnees.valeurs["document.date"] ?? "", urlVerification: l.donnees.verification, corps }),
    pied: piedDePage(m),
  };
}

/**
 * Produit le PDF d'un document en préparation, l'enregistre et le fige.
 * Rend l'état atteint ; sans effet si le document n'est plus en préparation.
 */
export async function produireDocument(
  sql: Sql,
  stockage: Stockage,
  convertir: Convertisseur,
  pays: CodePays,
  documentId: string,
): Promise<"pret" | "echec" | "en_preparation" | "deja"> {
  const [l] = await sql<LigneAProduire[]>`
    select d.id, d.numero, d.titre, d.code_verification, d.objet_id, d.essais, d.donnees, v.gabarit, d.cree_par
    from document d join modele_version v on v.id = d.modele_version_id
    where d.id = ${documentId} and d.etat = 'en_preparation'`;
  if (!l) return "deja";
  const nom = nomFichierDocument(l.titre, l.numero);
  // Clé propre à cet essai : deux productions simultanées n'écrivent jamais le même objet.
  const cle = `documents/dossier/${l.objet_id}/${l.id}/${randomBytes(4).toString("hex")}-${nomDeCle(nom)}`;
  let pdf: Uint8Array;
  try {
    const { html, pied } = rendreDocument(pays, l);
    pdf = await convertir({ html, pied, titre: `${l.titre} ${l.numero}`, auteur: PAYS[pays].nomAgence });
    await stockage.ecrire(cle, pdf, "application/pdf", nom);
  } catch (e) {
    const erreur = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    return sql.begin(async (tx) => {
      const [r] = await tx<{ essais: number; dossier: string }[]>`
        update document set essais = essais + 1, erreur = ${erreur},
          etat = case when essais + 1 >= ${ESSAIS_MAX} then 'echec' else 'en_preparation' end
        where id = ${l.id} and etat = 'en_preparation'
        returning essais, (select numero from dossier where id = ${l.objet_id}) as dossier`;
      if (r && r.essais >= ESSAIS_MAX) {
        if (l.cree_par) {
          await tx`
            insert into notification (compte_id, dossier_id, type, titre)
            values (${l.cree_par}, ${l.objet_id}, 'document_echec', ${`Document non produit · ${r.dossier}`})`;
        }
        await journaliser(tx, {
          action: "document_echec",
          entite: "dossier",
          entiteId: l.objet_id,
          details: { numero: r.dossier, document: l.numero, erreur },
        });
        return "echec" as const;
      }
      return "en_preparation" as const;
    });
  }
  const sha256 = createHash("sha256").update(pdf).digest("hex");
  const fait = await sql.begin(async (tx) => {
    const [f] = await tx<{ visibilite: string }[]>`
      update document set etat = 'pret', cle_stockage = ${cle}, nom_fichier = ${nom}, taille = ${pdf.length}, sha256 = ${sha256},
        produit_le = now(), erreur = null
      where id = ${l.id} and etat = 'en_preparation'
      returning visibilite`;
    // Un document adressé au demandeur le lui signale, une fois prêt (un
    // acte de l'homologation, à sa publication : modules/homologation/actes.ts).
    if (f?.visibilite === "dossier") {
      await tx`
        insert into notification (compte_id, dossier_id, type, titre)
        select d.demandeur_id, d.id, 'document', 'Nouveau document · ' || d.numero
        from dossier d where d.id = ${l.objet_id} and d.demandeur_id is not null
          and not exists (select 1 from acte_homologation a where a.document_id = ${l.id})`;
    }
    return f;
  });
  if (!fait) {
    await stockage.supprimer(cle).catch(() => undefined);
    return "deja";
  }
  return "pret";
}

/** Documents en préparation, les plus anciens d'abord (cron). */
export async function produireEnAttente(
  sql: Sql,
  stockage: Stockage,
  convertir: Convertisseur | null,
  pays: CodePays,
  limite = 20,
): Promise<{ prets: number; echecs: number; restants: number }> {
  const bilan = { prets: 0, echecs: 0, restants: 0 };
  if (!convertir) return bilan;
  const l = await sql<{ id: string }[]>`
    select id from document where etat = 'en_preparation' order by cree_le limit ${limite}`;
  for (const { id } of l) {
    const r = await produireDocument(sql, stockage, convertir, pays, id);
    if (r === "pret") bilan.prets++;
    else if (r === "echec") bilan.echecs++;
    else if (r === "en_preparation") bilan.restants++;
  }
  return bilan;
}

// ── Lecture ─────────────────────────────────────────────────────────────

export type DocumentDossier = {
  id: string;
  numero: string;
  titre: string;
  visibilite: "dossier" | "interne";
  etat: "en_preparation" | "pret" | "echec";
  code: string;
  nomFichier: string | null;
  taille: number | null;
  sha256: string | null;
  creeLe: Date;
  produitLe: Date | null;
  annuleLe: Date | null;
  motifAnnulation: string | null;
  parNom: string | null;
  /** Document d'un acte de l'homologation : retenu jusqu'à sa publication. */
  acte: "retenu" | "publie" | null;
};

export async function documentsDeLObjet(sql: Sql, dossierId: string): Promise<DocumentDossier[]> {
  const l = await sql<{
    id: string; numero: string; titre: string; visibilite: DocumentDossier["visibilite"]; etat: DocumentDossier["etat"];
    code_verification: string; nom_fichier: string | null; taille: string | null; sha256: string | null; cree_le: Date;
    produit_le: Date | null; annule_le: Date | null; motif_annulation: string | null; prenom: string | null; nom: string | null;
    acte: "retenu" | "publie" | null;
  }[]>`
    select d.id, d.numero, d.titre, d.visibilite, d.etat, d.code_verification, d.nom_fichier, d.taille, d.sha256, d.cree_le,
           d.produit_le, d.annule_le, d.motif_annulation, c.prenom, c.nom,
           (select case when a.statut = 'publie' then 'publie' else 'retenu' end from acte_homologation a where a.document_id = d.id) as acte
    from document d left join compte c on c.id = d.cree_par
    where d.objet_type = 'dossier' and d.objet_id = ${dossierId}
    order by d.cree_le desc, d.numero desc`;
  return l.map((x) => ({
    id: x.id,
    numero: x.numero,
    titre: x.titre,
    visibilite: x.visibilite,
    etat: x.etat,
    code: x.code_verification,
    nomFichier: x.nom_fichier,
    taille: x.taille === null ? null : Number(x.taille),
    sha256: x.sha256,
    creeLe: x.cree_le,
    produitLe: x.produit_le,
    annuleLe: x.annule_le,
    motifAnnulation: x.motif_annulation,
    parNom: x.nom ? [x.prenom, x.nom].filter(Boolean).join(" ") : null,
    acte: x.acte,
  }));
}

/** Ce que la page publique dit d'un document, d'après son code : rien de plus que ce qu'il porte lui-même. */
export type Verification = {
  numero: string;
  titre: string;
  date: string;
  etat: "valable" | "annule" | "en_preparation";
  annuleLe: Date | null;
  sha256: string | null;
};

export async function verifierDocument(sql: Sql, code: string): Promise<Verification | null> {
  const [d] = await sql<{
    numero: string; titre: string; etat: string; annule_le: Date | null; sha256: string | null; date: string | null;
  }[]>`
    select numero, titre, etat, annule_le, sha256, donnees->'valeurs'->>'document.date' as date
    from document where code_verification = ${code} and etat <> 'echec'`;
  if (!d) return null;
  return {
    numero: d.numero,
    titre: d.titre,
    date: d.date ?? "",
    etat: d.annule_le ? "annule" : d.etat === "pret" ? "valable" : "en_preparation",
    annuleLe: d.annule_le,
    sha256: d.sha256,
  };
}

/** Libellés des modèles, par code (annonce des documents qu'une issue produira). */
export async function libellesModeles(sql: Sql, codes: string[]): Promise<Map<string, string>> {
  if (!codes.length) return new Map();
  const l = await sql<{ code: string; libelle: string }[]>`select code, libelle from modele_document where code in ${sql([...new Set(codes)])}`;
  return new Map(l.map((x) => [x.code, x.libelle]));
}
