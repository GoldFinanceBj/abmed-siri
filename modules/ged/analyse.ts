import "server-only";
import { createHash } from "node:crypto";
import type { Sql } from "@/lib/base";
import { journaliser } from "@/lib/journal";
import type { Stockage } from "@/lib/stockage";
import { analyserFlux } from "@/modules/ged/antivirus";

// Analyse antivirus des versions déposées, et nettoyage des envois
// abandonnés. Appelé juste après un dépôt (en tâche de fond) et par
// l'échéancier (reprise de ce qui n'a pas abouti). Sans dépendance à Next :
// le script de l'échéancier l'appelle aussi.

export type ReglageAntivirus = {
  /** clamd du pays (tcp://hôte:port) ; absent : rien n'est analysé. */
  adresse?: string;
  /** Sans antivirus, marquer « non analysée » plutôt que laisser en attente. */
  sansAntivirus?: boolean;
  /** Ce que la version retient quand elle est marquée « non analysée ». */
  motif?: string;
};

/**
 * Le réglage du pays. « aucun » (BJ_ANTIVIRUS=aucun) : instance sans
 * antivirus, choisie et visible dans la configuration. SIRI_SANS_ANTIVIRUS,
 * lui, n'a aucun effet en production.
 */
export function reglageAntivirus(adresse: string | undefined, env: Record<string, string | undefined> = process.env): ReglageAntivirus {
  if (adresse?.toLowerCase() === "aucun") return { sansAntivirus: true, motif: "Aucun antivirus sur cette instance." };
  return { adresse, sansAntivirus: env.SIRI_SANS_ANTIVIRUS === "1" && env.NODE_ENV !== "production", motif: "Antivirus absent (développement)." };
}

const ESSAIS_MAX = 10;

type Resultat = "saine" | "infectee" | "non_analysee" | "en_attente";

/** Analyse une version en attente. Rejouable : une version déjà analysée est laissée telle quelle. */
export async function analyserVersion(sql: Sql, stockage: Stockage, reglage: ReglageAntivirus, versionId: string): Promise<Resultat> {
  const [v] = await sql<{ id: string; cle_stockage: string; sha256: string; essais_analyse: number; piece_id: string; numero: number; deposee_par: string; objet_id: string }[]>`
    select v.id, v.cle_stockage, v.sha256, v.essais_analyse, v.piece_id, v.numero, v.deposee_par, p.objet_id
    from piece_version v join piece p on p.id = v.piece_id
    where v.id = ${versionId} and v.etat_analyse = 'en_attente'`;
  if (!v) return "saine";
  const echec = async (detail: string): Promise<Resultat> => {
    const essais = v.essais_analyse + 1;
    await sql.begin(async (tx) => {
      await tx`update piece_version set essais_analyse = ${essais}, analyse_detail = ${detail.slice(0, 300)}
               where id = ${v.id} and etat_analyse = 'en_attente'`;
      if (essais === ESSAIS_MAX) {
        await journaliser(tx, {
          action: "analyse_antivirus",
          entite: "dossier",
          entiteId: v.objet_id,
          details: { version: v.id, resultat: "echec", essais, detail: detail.slice(0, 300) },
        });
      }
    });
    return "en_attente";
  };
  if (!reglage.adresse) {
    if (!reglage.sansAntivirus) return echec("Antivirus non configuré : la pièce reste en attente.");
    await conclure(sql, v, "non_analysee", reglage.motif ?? "Antivirus absent.");
    return "non_analysee";
  }
  let verdict;
  const empreinte = createHash("sha256");
  try {
    const flux = await stockage.lireFlux(v.cle_stockage);
    if (!flux) return echec("Fichier introuvable dans le stockage.");
    const avecEmpreinte = flux.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(morceau, ctrl) {
          empreinte.update(morceau);
          ctrl.enqueue(morceau);
        },
      }),
    );
    verdict = await analyserFlux(reglage.adresse, avecEmpreinte);
  } catch (e) {
    return echec(e instanceof Error ? e.message : String(e));
  }
  if (verdict.saine) {
    // Le fichier relu doit être celui qui a été déposé.
    if (empreinte.digest("hex") !== v.sha256) return echec("Empreinte du fichier relu différente de celle du dépôt.");
    await conclure(sql, v, "saine", null);
    return "saine";
  }
  await conclure(sql, v, "infectee", verdict.signature);
  return "infectee";
}

async function conclure(
  sql: Sql,
  v: { id: string; objet_id: string; deposee_par: string; numero: number },
  analyse: "saine" | "infectee" | "non_analysee",
  detail: string | null,
) {
  await sql.begin(async (tx) => {
    const r = await tx`
      update piece_version set etat_analyse = ${analyse}, analyse_le = now(), analyse_detail = ${detail}
      where id = ${v.id} and etat_analyse = 'en_attente'`;
    if (r.count === 0) return;
    if (analyse === "infectee") {
      const [d] = await tx<{ numero: string }[]>`select numero from dossier where id = ${v.objet_id}`;
      await tx`
        insert into notification (compte_id, dossier_id, type, titre)
        values (${v.deposee_par}, ${v.objet_id}, 'piece_bloquee', ${`Fichier bloqué par l'antivirus · ${d?.numero ?? ""}`})`;
    }
    await journaliser(tx, {
      action: "analyse_antivirus",
      entite: "dossier",
      entiteId: v.objet_id,
      details: { version: v.id, resultat: analyse, ...(detail ? { detail } : {}) },
    });
  });
}

/** Reprend les versions encore en attente (échéancier). */
export async function analyserEnAttente(sql: Sql, stockage: Stockage, reglage: ReglageAntivirus, limite = 25): Promise<Record<Resultat, number>> {
  const l = await sql<{ id: string }[]>`
    select id from piece_version where etat_analyse = 'en_attente' and essais_analyse < ${ESSAIS_MAX}
    order by deposee_le limit ${limite}`;
  const bilan: Record<Resultat, number> = { saine: 0, infectee: 0, non_analysee: 0, en_attente: 0 };
  for (const x of l) bilan[await analyserVersion(sql, stockage, reglage, x.id)]++;
  return bilan;
}

/** Envois expirés : marqués abandonnés, leurs morceaux effacés du stockage. */
export async function nettoyerEnvois(sql: Sql, stockage: Stockage): Promise<number> {
  const l = await sql<{ id: string; nb_morceaux: number }[]>`
    update envoi set statut = 'abandonne' where statut = 'en_cours' and expire_le < now()
    returning id, nb_morceaux`;
  for (const e of l) await effacerMorceaux(stockage, e.id, e.nb_morceaux);
  return l.length;
}

export const cleMorceau = (envoiId: string, n: number) => `envois/${envoiId}/${n}`;

export async function effacerMorceaux(stockage: Stockage, envoiId: string, nb: number): Promise<void> {
  for (let n = 0; n < nb; n++) {
    await stockage.supprimer(cleMorceau(envoiId, n)).catch(() => {});
  }
}
