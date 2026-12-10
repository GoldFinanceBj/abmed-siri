import "server-only";
import {
  peutAnnulerDocument,
  peutProduireDocument,
  peutTelechargerDocument,
  peutVoirDocument,
  type Compte,
  type PorteeDocument,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import type { CodePays } from "@/lib/pays";
import type { Stockage } from "@/lib/stockage";
import { chargerFiche, ficheLisible, type Fiche } from "@/modules/dossiers/fiche";
import { demanderDocument, documentsDeLObjet, modelesPour, type DocumentDossier, type ModeleDisponible } from "@/modules/documents/documents";

// Les gestes d'un membre sur les documents d'un dossier, droits compris
// (lib/autorisation.ts) : production à la demande, annulation, téléchargement.
// Hors de ses droits, un document n'existe pas (Introuvable → 404).

export type ContexteDocument = {
  sql: Sql;
  stockage: Stockage;
  compte: Compte;
  jour: string;
  adresseIp?: string | null;
  pays: CodePays;
  /** Adresse publique de SIRI dans le pays (lien de vérification imprimé sur le document). */
  origine: string;
};

const porteeDe = (d: Pick<DocumentDossier, "visibilite" | "etat" | "annuleLe" | "acte">): PorteeDocument => ({
  visibilite: d.visibilite,
  etat: d.etat,
  annule: d.annuleLe !== null,
  acte: d.acte,
});

export type DocumentVisible = DocumentDossier & { telechargeable: boolean; annulable: boolean };

/** Les documents d'un dossier que ce compte peut voir, avec ce qu'il peut en faire. */
export async function documentsVisibles(sql: Sql, c: Compte, f: Fiche): Promise<DocumentVisible[]> {
  return (await documentsDeLObjet(sql, f.id))
    .filter((d) => peutVoirDocument(c, f.portee, porteeDe(d)))
    .map((d) => ({
      ...d,
      telechargeable: peutTelechargerDocument(c, f.portee, porteeDe(d)),
      annulable: peutAnnulerDocument(c, f.portee, porteeDe(d)),
    }));
}

/** Modèles que ce compte peut produire sur ce dossier (vide s'il n'en a pas le droit). */
export async function modelesProductibles(sql: Sql, c: Compte, f: Fiche): Promise<ModeleDisponible[]> {
  if (!peutProduireDocument(c, f.portee)) return [];
  return modelesPour(sql, f.fonction);
}

/** Production à la demande (attestation, lettre) : inscrit le document ; le PDF suit en tâche de fond. */
export async function produireALaDemande(ctx: ContexteDocument, numero: string, modeleCode: string): Promise<{ id: string; numero: string }> {
  const f = await ficheLisible(ctx.sql, ctx.compte, numero);
  if (!f) throw new Introuvable();
  if (!peutProduireDocument(ctx.compte, f.portee)) throw new Introuvable();
  if (!(await modelesPour(ctx.sql, f.fonction)).some((m) => m.code === modeleCode)) {
    throw new ErreurMetier("Ce modèle n'est pas disponible pour ce dossier : rechargez la page.");
  }
  return ctx.sql.begin(async (tx) => {
    await tx`select id from dossier where id = ${f.id} for update`;
    const d = await demanderDocument(tx, {
      pays: ctx.pays,
      origine: ctx.origine,
      dossierId: f.id,
      modeleCode,
      compteId: ctx.compte.id,
      jour: ctx.jour,
    });
    await journaliser(tx, { ...d.evenement, adresseIp: ctx.adresseIp });
    return { id: d.id, numero: d.numero };
  });
}

type LigneDocument = {
  id: string; objet_id: string; numero: string; visibilite: PorteeDocument["visibilite"]; etat: PorteeDocument["etat"];
  annule_le: Date | null; cle_stockage: string | null; nom_fichier: string | null; sha256: string | null;
  acte: "retenu" | "publie" | null;
};

async function chargerDocument(ctx: ContexteDocument, documentId: string): Promise<{ d: LigneDocument; f: Fiche }> {
  const [d] = await ctx.sql<LigneDocument[]>`
    select id, objet_id, numero, visibilite, etat, annule_le, cle_stockage, nom_fichier, sha256,
           (select case when a.statut = 'publie' then 'publie' else 'retenu' end from acte_homologation a where a.document_id = document.id) as acte
    from document where id = ${documentId} and objet_type = 'dossier'`;
  if (!d) throw new Introuvable();
  const [x] = await ctx.sql<{ numero: string }[]>`select numero from dossier where id = ${d.objet_id}`;
  const f = x ? await chargerFiche(ctx.sql, x.numero) : null;
  const portee = { visibilite: d.visibilite, etat: d.etat, annule: d.annule_le !== null, acte: d.acte };
  if (!f || !peutVoirDocument(ctx.compte, f.portee, portee)) throw new Introuvable();
  return { d, f };
}

/** Annule un document émis : il reste consultable, et la vérification publique le dit annulé. */
export async function annulerDocument(ctx: ContexteDocument, documentId: string, motif: string): Promise<void> {
  const { d, f } = await chargerDocument(ctx, documentId);
  const m = motif.trim();
  if (m.length < 3) throw new ErreurMetier("Indiquez le motif de l'annulation : il est conservé et repris au journal.");
  if (d.annule_le) throw new ErreurMetier("Ce document est déjà annulé.");
  if (d.etat !== "pret") throw new ErreurMetier("Ce document n'a pas encore été produit : il ne peut pas être annulé.");
  if (!peutAnnulerDocument(ctx.compte, f.portee, { visibilite: d.visibilite, etat: d.etat, annule: false, acte: d.acte })) throw new Introuvable();
  await ctx.sql.begin(async (tx) => {
    const [r] = await tx`
      update document set annule_le = now(), annule_par = ${ctx.compte.id}, motif_annulation = ${m}
      where id = ${d.id} and etat = 'pret' and annule_le is null
      returning id`;
    if (!r) throw new ErreurMetier("Ce document vient d'être annulé par quelqu'un d'autre : rechargez la page.");
    await journaliser(tx, {
      action: "document_annule",
      compteId: ctx.compte.id,
      entite: "dossier",
      entiteId: f.id,
      adresseIp: ctx.adresseIp,
      details: { numero: f.numero, document: d.numero, motif: m },
    });
  });
}

/** Téléchargement : droits, journal, puis URL signée de 60 s. */
export async function preparerTelechargementDocument(ctx: ContexteDocument, documentId: string): Promise<{ url: string; numero: string }> {
  const { d, f } = await chargerDocument(ctx, documentId);
  if (d.etat === "en_preparation") throw new ErreurMetier("Ce document est en cours de production : réessayez dans une minute.");
  if (d.etat === "echec") throw new ErreurMetier("Ce document n'a pas pu être produit : demandez à l'agence de le produire à nouveau.");
  if (!peutTelechargerDocument(ctx.compte, f.portee, { visibilite: d.visibilite, etat: d.etat, annule: d.annule_le !== null, acte: d.acte })) {
    throw new Introuvable();
  }
  await journaliser(ctx.sql, {
    action: "telechargement",
    compteId: ctx.compte.id,
    entite: "dossier",
    entiteId: f.id,
    adresseIp: ctx.adresseIp,
    details: { numero: f.numero, document: d.numero, nom: d.nom_fichier, sha256: d.sha256 },
  });
  return {
    url: await ctx.stockage.urlLecture(d.cle_stockage!, { nom: d.nom_fichier!, type: "application/pdf", duree: 60 }),
    numero: f.numero,
  };
}
