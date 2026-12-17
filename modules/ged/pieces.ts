import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { Compte, PorteePiece } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import type { Stockage } from "@/lib/stockage";
import { chargerFiche, type Fiche } from "@/modules/dossiers/fiche";
import { cleMorceau, effacerMorceaux } from "@/modules/ged/analyse";
import { FROM_ANALYSE_PIECES, objetAnalyse, SELECT_ANALYSE_PIECES, type LigneAnalysePieces } from "@/modules/demarches/analyse-objet";
import { objetDossier, type ObjetPieces, type TypeObjet } from "@/modules/ged/objets";
import { controlerAnnonce, controlerDebut, DUREE_ENVOI_HEURES, nomDeCle, TAILLE_MORCEAU, TAILLE_PARTIE } from "@/modules/ged/regles";
import { codeDuNumero, objetIndicateur, type LigneIndicateur } from "@/modules/pilotage/gbt-objet";
import { objetRapport, type LigneRapport } from "@/modules/vigilance/psur-objet";

// Pièces d'un dossier, d'un rapport périodique ou d'un indicateur GBT (objets.ts). Le navigateur envoie le fichier par morceaux de 4 Mio à
// SIRI (jamais directement au stockage), chacun avec son empreinte ; un envoi
// coupé se reprend là où il s'est arrêté. À la fin, SIRI relit les morceaux,
// recalcule l'empreinte du fichier entier, l'assemble dans le stockage et crée
// la version, qui attend l'antivirus avant de pouvoir être téléchargée.

export type Contexte = { sql: Sql; stockage: Stockage; compte: Compte; jour: string; adresseIp?: string | null };

const HEX64 = /^[0-9a-f]{64}$/;

type LignePiece = { id: string; objet_id: string; origine: PorteePiece["origine"]; visibilite: PorteePiece["visibilite"]; retiree_le: Date | null };
const porteePiece = (p: LignePiece): PorteePiece => ({ origine: p.origine, visibilite: p.visibilite, retiree: p.retiree_le !== null });

const LIGNE_RAPPORT = "id, numero, etat, organisation_id, produit_id, evaluateur_id";

/** L'objet d'un numéro (dossier, rapport, indicateur, analyse), tel que ce compte le voit ; null s'il n'existe pas. */
export async function objetParNumero(sql: Sql, c: Compte, type: TypeObjet, numero: string): Promise<ObjetPieces | null> {
  if (type === "dossier") {
    const f = await chargerFiche(sql, numero);
    return f ? objetDossier(f) : null;
  }
  if (type === "analyse_laboratoire") {
    const [a] = await sql<LigneAnalysePieces[]>`select ${sql.unsafe(SELECT_ANALYSE_PIECES)} from ${sql.unsafe(FROM_ANALYSE_PIECES)} where d.numero = ${numero}`;
    return a ? objetAnalyse(sql, c, a) : null;
  }
  if (type === "indicateur_gbt") {
    const code = codeDuNumero(numero);
    const [x] = code ? await sql<LigneIndicateur[]>`select id, code from indicateur_gbt where code = ${code}` : [];
    return x ? objetIndicateur(x) : null;
  }
  const [r] = await sql<LigneRapport[]>`select ${sql.unsafe(LIGNE_RAPPORT)} from rapport_periodique where numero = ${numero}`;
  return r ? objetRapport(sql, c, r) : null;
}

async function objetParId(sql: Sql, c: Compte, type: TypeObjet, id: string): Promise<ObjetPieces | null> {
  if (type === "dossier") {
    const [d] = await sql<{ numero: string }[]>`select numero from dossier where id = ${id}`;
    const f = d ? await chargerFiche(sql, d.numero) : null;
    return f ? objetDossier(f) : null;
  }
  if (type === "analyse_laboratoire") {
    const [a] = await sql<LigneAnalysePieces[]>`select ${sql.unsafe(SELECT_ANALYSE_PIECES)} from ${sql.unsafe(FROM_ANALYSE_PIECES)} where a.id = ${id}`;
    return a ? objetAnalyse(sql, c, a) : null;
  }
  if (type === "indicateur_gbt") {
    const [x] = await sql<LigneIndicateur[]>`select id, code from indicateur_gbt where id = ${id}`;
    return x ? objetIndicateur(x) : null;
  }
  const [r] = await sql<LigneRapport[]>`select ${sql.unsafe(LIGNE_RAPPORT)} from rapport_periodique where id = ${id}`;
  return r ? objetRapport(sql, c, r) : null;
}

/** Vérifie qu'un dépôt est permis ; lève Introuvable si l'objet ou la pièce n'existent pas pour lui. */
function controlerDepot(c: Compte, o: ObjetPieces, piece: LignePiece | null): void {
  if (piece) {
    if (!o.voit(c, porteePiece(piece))) throw new Introuvable();
    if (!o.ouvert) throw new ErreurMetier(o.clos);
    if (piece.retiree_le) throw new ErreurMetier("Cette pièce a été retirée : déposez-la comme une nouvelle pièce.");
    if (!o.versionne(c, porteePiece(piece))) {
      throw new ErreurMetier(
        piece.origine === "agents"
          ? "Cette pièce vient de l'agence : seule l'agence en dépose une nouvelle version."
          : `Cette pièce vient du ${o.partie.replace(/^le /, "")} : seul ${o.partie} en dépose une nouvelle version.`,
      );
    }
    return;
  }
  if (!o.depose(c)) {
    if (!o.ouvert && o.connu(c)) throw new ErreurMetier(o.clos);
    throw new Introuvable();
  }
}

export type Ouverture = {
  /** Dossier par défaut. */
  objet?: TypeObjet;
  numero: string;
  pieceId?: string;
  libelle?: string;
  visibilite?: "dossier" | "interne";
  nom: string;
  taille: number;
};
export type EtatEnvoi = {
  id: string;
  statut: "en_cours" | "termine" | "abandonne";
  nom: string;
  taille: number;
  tailleMorceau: number;
  nbMorceaux: number;
  recus: number[];
  expireLe: Date;
};

/** Ouvre un envoi : contrôle des droits, du nom et de la taille annoncés. */
export async function ouvrirEnvoi(ctx: Contexte, o: Ouverture): Promise<EtatEnvoi> {
  const type = o.objet ?? "dossier";
  const objet = await objetParNumero(ctx.sql, ctx.compte, type, o.numero);
  if (!objet) throw new Introuvable();
  let piece: LignePiece | null = null;
  if (o.pieceId) {
    const [p] = await ctx.sql<LignePiece[]>`
      select id, objet_id, origine, visibilite, retiree_le from piece
      where id = ${o.pieceId} and objet_type = ${type} and objet_id = ${objet.id}`;
    if (!p) throw new Introuvable();
    piece = p;
  }
  controlerDepot(ctx.compte, objet, piece);
  const a = controlerAnnonce(o.nom, o.taille);
  if (!a.ok) throw new ErreurMetier(a.message);
  let libelle: string | null = null;
  let visibilite: "dossier" | "interne" | null = null;
  if (!piece) {
    libelle = (o.libelle ?? "").trim();
    if (libelle.length < 2 || libelle.length > 300) throw new ErreurMetier("Donnez un intitulé à la pièce (de 2 à 300 caractères).");
    // Le demandeur ne dépose que des pièces qu'il voit ; l'agence choisit, interne par défaut.
    visibilite = ctx.compte.espace === "usagers" ? "dossier" : objet.interne ? "interne" : (o.visibilite ?? "interne");
  }
  const [e] = await ctx.sql<{ id: string; expire_le: Date }[]>`
    insert into envoi (compte_id, objet_type, objet_id, piece_id, libelle, visibilite, nom_fichier, type_mime, taille,
                       taille_morceau, nb_morceaux, expire_le)
    values (${ctx.compte.id}, ${type}, ${objet.id}, ${piece?.id ?? null}, ${libelle}, ${visibilite}, ${a.nom}, ${a.mime}, ${o.taille},
            ${TAILLE_MORCEAU}, ${a.nbMorceaux}, now() + make_interval(hours => ${DUREE_ENVOI_HEURES}))
    returning id, expire_le`;
  return {
    id: e!.id,
    statut: "en_cours",
    nom: a.nom,
    taille: o.taille,
    tailleMorceau: TAILLE_MORCEAU,
    nbMorceaux: a.nbMorceaux,
    recus: [],
    expireLe: e!.expire_le,
  };
}

type LigneEnvoi = {
  id: string; objet_type: TypeObjet; objet_id: string; piece_id: string | null; libelle: string | null; visibilite: "dossier" | "interne" | null;
  nom_fichier: string; type_mime: string; taille: string; taille_morceau: number; nb_morceaux: number;
  statut: EtatEnvoi["statut"]; expire_le: Date; version_id: string | null;
};

/** Un envoi n'est connu que de celui qui l'a ouvert. */
async function envoiDe(sql: Sql, c: Compte, id: string, verrou = false): Promise<LigneEnvoi> {
  const [e] = verrou
    ? await sql<LigneEnvoi[]>`select * from envoi where id = ${id} and compte_id = ${c.id} for update`
    : await sql<LigneEnvoi[]>`select * from envoi where id = ${id} and compte_id = ${c.id}`;
  if (!e) throw new Introuvable();
  return e;
}

const EXPIRE = "Cet envoi a expiré : déposez le fichier à nouveau.";
const enCours = (e: LigneEnvoi) => e.statut === "en_cours" && e.expire_le.getTime() > Date.now();

function tailleDuMorceau(e: LigneEnvoi, n: number): number {
  const taille = Number(e.taille);
  if (!Number.isInteger(n) || n < 0 || n >= e.nb_morceaux) return 0;
  return n === e.nb_morceaux - 1 ? taille - e.taille_morceau * (e.nb_morceaux - 1) : e.taille_morceau;
}

export async function etatEnvoi(ctx: Contexte, id: string): Promise<EtatEnvoi & { versionId: string | null }> {
  const e = await envoiDe(ctx.sql, ctx.compte, id);
  const recus = await ctx.sql<{ numero: number }[]>`select numero from envoi_morceau where envoi_id = ${e.id} order by numero`;
  return {
    id: e.id,
    statut: e.statut === "en_cours" && !enCours(e) ? "abandonne" : e.statut,
    nom: e.nom_fichier,
    taille: Number(e.taille),
    tailleMorceau: e.taille_morceau,
    nbMorceaux: e.nb_morceaux,
    recus: recus.map((x) => x.numero),
    expireLe: e.expire_le,
    versionId: e.version_id,
  };
}

const empreinte = (o: Uint8Array) => createHash("sha256").update(o).digest("hex");

/** Reçoit le morceau n : taille et empreinte vérifiées, début du fichier conforme à son extension. Rejouable. */
export async function recevoirMorceau(ctx: Contexte, id: string, n: number, corps: Uint8Array, sha256Annonce: string): Promise<void> {
  const e = await envoiDe(ctx.sql, ctx.compte, id);
  if (!enCours(e)) throw new ErreurMetier(e.statut === "termine" ? "Ce fichier est déjà déposé." : EXPIRE);
  const attendue = tailleDuMorceau(e, n);
  if (attendue === 0 || corps.length !== attendue) throw new ErreurMetier("Morceau inattendu : reprenez l'envoi.");
  const sha = sha256Annonce.toLowerCase();
  if (!HEX64.test(sha) || empreinte(corps) !== sha) {
    throw new ErreurMetier("Ce morceau a été altéré pendant l'envoi : il va être renvoyé.");
  }
  if (n === 0 && !controlerDebut(e.nom_fichier, corps)) {
    throw new ErreurMetier("Le contenu de ce fichier ne correspond pas à son extension : vérifiez le fichier, puis déposez-le à nouveau.");
  }
  await ctx.stockage.ecrire(cleMorceau(e.id, n), corps, "application/octet-stream");
  // Reçu seulement s'il est bien dans le stockage : un morceau perdu serait renvoyé à la reprise.
  if ((await ctx.stockage.entete(cleMorceau(e.id, n)))?.taille !== corps.length) {
    throw new Error(`Stockage : morceau ${n} de l'envoi ${e.id} absent après écriture.`);
  }
  await ctx.sql`
    insert into envoi_morceau (envoi_id, numero, taille, sha256) values (${e.id}, ${n}, ${corps.length}, ${sha})
    on conflict (envoi_id, numero) do update set taille = excluded.taille, sha256 = excluded.sha256, recu_le = now()`;
}

export type VersionDeposee = { pieceId: string; versionId: string; numero: number };

/** Un morceau illisible au moment de l'assemblage : il sera renvoyé à la reprise. */
class MorceauPerdu extends Error {
  numero: number;
  constructor(numero: number) {
    super(`Morceau ${numero} perdu.`);
    this.numero = numero;
  }
}

/**
 * Termine un envoi : relit les morceaux (empreinte de chacun), calcule celle du
 * fichier entier, l'assemble dans le stockage, crée la version (en attente
 * d'antivirus) et prévient l'autre partie. Rejouable : un envoi terminé rend
 * sa version.
 */
export async function finaliserEnvoi(ctx: Contexte, id: string): Promise<VersionDeposee> {
  const e0 = await envoiDe(ctx.sql, ctx.compte, id);
  const objet = await objetParId(ctx.sql, ctx.compte, e0.objet_type, e0.objet_id);
  if (!objet) throw new Introuvable();
  let cle: string | null = null;
  let resultat: VersionDeposee;
  try {
    resultat = await ctx.sql.begin(async (tx) => {
      const e = await envoiDe(tx as unknown as Sql, ctx.compte, id, true);
      if (e.statut === "termine") {
        const [v] = await tx<{ piece_id: string; numero: number }[]>`select piece_id, numero from piece_version where id = ${e.version_id}`;
        return { pieceId: v!.piece_id, versionId: e.version_id!, numero: v!.numero };
      }
      if (!enCours(e)) throw new ErreurMetier(EXPIRE);
      const morceaux = await tx<{ numero: number; taille: number; sha256: string }[]>`
        select numero, taille, sha256 from envoi_morceau where envoi_id = ${e.id} order by numero`;
      if (morceaux.length !== e.nb_morceaux || morceaux.some((m, i) => m.numero !== i)) {
        throw new ErreurMetier("Le fichier n'est pas arrivé en entier : reprenez l'envoi.");
      }

      let piece: LignePiece | null = null;
      if (e.piece_id) {
        const [p] = await tx<LignePiece[]>`select id, objet_id, origine, visibilite, retiree_le from piece where id = ${e.piece_id} for update`;
        piece = p ?? null;
      }
      controlerDepot(ctx.compte, objet, piece);
      let pieceId: string;
      let numero = 1;
      if (piece) {
        pieceId = piece.id;
        const [m] = await tx<{ n: number }[]>`select coalesce(max(numero), 0)::int as n from piece_version where piece_id = ${piece.id}`;
        numero = m!.n + 1;
      } else {
        const [p] = await tx<{ id: string }[]>`
          insert into piece (objet_type, objet_id, libelle, origine, visibilite, cree_par)
          values (${e.objet_type}, ${e.objet_id}, ${e.libelle!}, ${ctx.compte.espace}, ${e.visibilite!}, ${ctx.compte.id})
          returning id`;
        pieceId = p!.id;
      }

      const versionId = randomUUID();
      cle = `pieces/${e.objet_type}/${e.objet_id}/${pieceId}/${versionId}/${nomDeCle(e.nom_fichier)}`;
      const sha256 = await assembler(ctx.stockage, e, morceaux, cle);

      await tx`
        insert into piece_version (id, piece_id, numero, nom_fichier, type_mime, taille, sha256, cle_stockage, deposee_par)
        values (${versionId}, ${pieceId}, ${numero}, ${e.nom_fichier}, ${e.type_mime}, ${e.taille}, ${sha256}, ${cle}, ${ctx.compte.id})`;
      await tx`update envoi set statut = 'termine', version_id = ${versionId} where id = ${e.id}`;

      const visible = (piece?.visibilite ?? e.visibilite) === "dossier";
      // Lu dans la transaction : une seconde connexion attendue pendant qu'elle
      // tient la première bloquerait un pool d'une seule connexion.
      const pour = visible ? (await objet.aPrevenir(tx as unknown as Sql, ctx.compte, ctx.jour)).filter((x) => x !== ctx.compte.id) : [];
      const n = objet.notification;
      for (const compte of new Set(pour)) {
        await tx`
          insert into notification (compte_id, dossier_id, type, titre, lien)
          values (${compte}, ${n.dossierId}, 'piece', ${n.titre}, ${n.lien(ctx.compte)})`;
      }
      await journaliser(tx, {
        action: "depot_fichier",
        compteId: ctx.compte.id,
        entite: objet.type,
        entiteId: objet.id,
        adresseIp: ctx.adresseIp,
        details: { numero: objet.numero, piece: pieceId, version: versionId, version_numero: numero, nom: e.nom_fichier, taille: Number(e.taille), sha256 },
      });
      return { pieceId, versionId, numero };
    });
  } catch (err) {
    // Rien n'a été inscrit : l'objet assemblé n'est rattaché à rien, on l'efface.
    if (cle) await ctx.stockage.supprimer(cle).catch(() => {});
    if (err instanceof MorceauPerdu) {
      await ctx.sql`delete from envoi_morceau where envoi_id = ${e0.id} and numero = ${err.numero}`;
      throw new ErreurMetier("Une partie du fichier s'est perdue en route : cliquez sur « Reprendre l'envoi » pour la renvoyer.");
    }
    throw err;
  }
  await effacerMorceaux(ctx.stockage, e0.id, e0.nb_morceaux);
  return resultat;
}

/** Relit les morceaux, vérifie l'empreinte de chacun, écrit le fichier entier ; rend son empreinte. */
async function assembler(
  stockage: Stockage,
  e: LigneEnvoi,
  morceaux: { numero: number; taille: number; sha256: string }[],
  cle: string,
): Promise<string> {
  const total = createHash("sha256");
  const lireMorceau = async (m: (typeof morceaux)[number]) => {
    const o = await stockage.lire(cleMorceau(e.id, m.numero));
    if (!o || o.length !== m.taille || empreinte(o) !== m.sha256) throw new MorceauPerdu(m.numero);
    total.update(o);
    return o;
  };
  if (morceaux.length === 1) {
    await stockage.ecrire(cle, await lireMorceau(morceaux[0]!), e.type_mime, e.nom_fichier);
    return total.digest("hex");
  }
  const ecriture = await stockage.ecrireEnParties(cle, e.type_mime, e.nom_fichier);
  try {
    let tampon: Uint8Array[] = [];
    let taille = 0;
    let partie = 1;
    const vider = async () => {
      const corps = new Uint8Array(taille);
      let i = 0;
      for (const o of tampon) {
        corps.set(o, i);
        i += o.length;
      }
      await ecriture.partie(partie++, corps);
      tampon = [];
      taille = 0;
    };
    for (const m of morceaux) {
      const o = await lireMorceau(m);
      tampon.push(o);
      taille += o.length;
      if (taille >= TAILLE_PARTIE) await vider();
    }
    if (taille > 0) await vider();
    await ecriture.terminer();
  } catch (err) {
    await ecriture.abandonner().catch(() => {});
    throw err;
  }
  return total.digest("hex");
}

export type VersionPiece = {
  id: string;
  numero: number;
  nom: string;
  taille: number;
  sha256: string;
  deposeeLe: Date;
  deposeePar: string;
  deposeeParEspace: "agents" | "usagers";
  analyse: "en_attente" | "saine" | "infectee" | "non_analysee";
  telechargeable: boolean;
};
export type Piece = {
  id: string;
  libelle: string;
  origine: "agents" | "usagers";
  visibilite: "dossier" | "interne";
  creeLe: Date;
  versionnable: boolean;
  versions: VersionPiece[];
};

/** Les pièces d'un dossier que ce compte voit, versions les plus récentes d'abord. */
export function piecesDuDossier(sql: Sql, c: Compte, f: Fiche): Promise<Piece[]> {
  return piecesDe(sql, c, objetDossier(f));
}

/** Les pièces d'un objet que ce compte voit, versions les plus récentes d'abord. */
export async function piecesDe(sql: Sql, c: Compte, o: ObjetPieces): Promise<Piece[]> {
  const pieces = await sql<(LignePiece & { libelle: string; cree_le: Date })[]>`
    select id, objet_id, origine, visibilite, retiree_le, libelle, cree_le from piece
    where objet_type = ${o.type} and objet_id = ${o.id} and retiree_le is null
    order by cree_le, id`;
  const visibles = pieces.filter((p) => o.voit(c, porteePiece(p)));
  if (!visibles.length) return [];
  const versions = await sql<{
    id: string; piece_id: string; numero: number; nom_fichier: string; taille: string; sha256: string; deposee_le: Date;
    nom: string; prenom: string | null; espace: "agents" | "usagers"; analyse: VersionPiece["analyse"];
  }[]>`
    select v.id, v.piece_id, v.numero, v.nom_fichier, v.taille, v.sha256, v.deposee_le, c.nom, c.prenom, c.espace, v.etat_analyse as analyse
    from piece_version v join compte c on c.id = v.deposee_par
    where v.piece_id in ${sql(visibles.map((p) => p.id))}
    order by v.numero desc`;
  return visibles
    .map((p) => ({
      id: p.id,
      libelle: p.libelle,
      origine: p.origine,
      visibilite: p.visibilite,
      creeLe: p.cree_le,
      versionnable: o.versionne(c, porteePiece(p)),
      versions: versions
        .filter((v) => v.piece_id === p.id)
        .map((v) => ({
          id: v.id,
          numero: v.numero,
          nom: v.nom_fichier,
          taille: Number(v.taille),
          sha256: v.sha256,
          deposeeLe: v.deposee_le,
          deposeePar: [v.prenom, v.nom].filter(Boolean).join(" "),
          deposeeParEspace: v.espace,
          analyse: v.analyse,
          telechargeable: o.telecharge(c, porteePiece(p), v.analyse),
        })),
    }))
    .filter((p) => p.versions.length > 0);
}

/** Téléchargement : droits, verdict de l'antivirus, journal, puis URL signée de 60 s. */
export async function preparerTelechargement(ctx: Contexte, versionId: string): Promise<{ url: string; numero: string }> {
  const [v] = await ctx.sql<(LignePiece & { objet_type: TypeObjet; version_id: string; nom_fichier: string; type_mime: string; cle_stockage: string; analyse: VersionPiece["analyse"]; numero: number })[]>`
    select p.id, p.objet_type, p.objet_id, p.origine, p.visibilite, p.retiree_le,
           v.id as version_id, v.nom_fichier, v.type_mime, v.cle_stockage, v.etat_analyse as analyse, v.numero
    from piece_version v join piece p on p.id = v.piece_id
    where v.id = ${versionId}`;
  if (!v) throw new Introuvable();
  const o = await objetParId(ctx.sql, ctx.compte, v.objet_type, v.objet_id);
  if (!o || !o.voit(ctx.compte, porteePiece(v))) throw new Introuvable();
  if (v.analyse === "en_attente") throw new ErreurMetier("Ce fichier est en cours d'analyse antivirus : réessayez dans une minute.");
  if (v.analyse === "infectee") {
    throw new ErreurMetier("L'antivirus a bloqué ce fichier : il ne peut pas être téléchargé. Demandez à son auteur d'en déposer une version saine.");
  }
  if (!o.telecharge(ctx.compte, porteePiece(v), v.analyse)) throw new Introuvable();
  await journaliser(ctx.sql, {
    action: "telechargement",
    compteId: ctx.compte.id,
    entite: o.type,
    entiteId: o.id,
    adresseIp: ctx.adresseIp,
    details: { numero: o.numero, piece: v.id, version: v.version_id, version_numero: v.numero, nom: v.nom_fichier },
  });
  return { url: await ctx.stockage.urlLecture(v.cle_stockage, { nom: v.nom_fichier, type: v.type_mime, duree: 60 }), numero: o.numero };
}
