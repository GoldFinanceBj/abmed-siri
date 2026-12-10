import "server-only";
import { peutEcrireSurDossier, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import { comptesDuRole } from "@/modules/circuits/moteur";
import type { Fiche } from "@/modules/dossiers/fiche";

// Échanges entre l'agence et le demandeur sur un dossier. L'autre partie est
// prévenue (cloche, puis courriel) sans le texte du message ; le journal
// note qu'un message a été écrit, pas ce qu'il dit.

export const LONGUEUR_MAX_MESSAGE = 4000;

/**
 * Qui prévenir d'un message (ou d'une pièce déposée) : le demandeur (pour un
 * titulaire, ses représentants), si c'est l'agence qui écrit ; sinon
 * l'agent à qui l'étape ouverte est attribuée, à défaut les agents de son rôle,
 * à défaut le dernier agent intervenu.
 */
export async function destinataires(sql: Sql, f: Fiche, auteur: Compte, jour: string): Promise<string[]> {
  if (auteur.espace === "agents") return f.portee.representants ? [...f.portee.representants] : f.demandeurId ? [f.demandeurId] : [];
  const o = f.ouverte?.ligne;
  if (o?.attribueA) return [o.attribueA];
  if (o?.acteur === "agence" && o.roleCode) {
    const l = await comptesDuRole(sql, o.roleCode, jour);
    if (l.length) return l;
  }
  const [dernier] = await sql<{ par_compte_id: string }[]>`
    select e.par_compte_id from etape_dossier e join compte c on c.id = e.par_compte_id
    where e.dossier_id = ${f.id} and c.espace = 'agents' and c.actif
    order by e.sortie_le desc limit 1`;
  return dernier ? [dernier.par_compte_id] : [];
}

export async function ecrireMessage(
  sql: Sql,
  p: { fiche: Fiche; compte: Compte; texte: string; jour: string; adresseIp?: string | null },
): Promise<void> {
  if (!peutEcrireSurDossier(p.compte, p.fiche.portee)) throw new Introuvable();
  const texte = p.texte.trim();
  if (!texte) throw new ErreurMetier("Écrire le message avant de l'envoyer.");
  if (texte.length > LONGUEUR_MAX_MESSAGE) {
    throw new ErreurMetier(`Message trop long : ${LONGUEUR_MAX_MESSAGE} caractères au plus ; joindre un document pour un texte plus long.`);
  }
  const pour = (await destinataires(sql, p.fiche, p.compte, p.jour)).filter((x) => x !== p.compte.id);
  await sql.begin(async (tx) => {
    await tx`insert into message_dossier (dossier_id, compte_id, texte) values (${p.fiche.id}, ${p.compte.id}, ${texte})`;
    for (const compte of pour) {
      await tx`
        insert into notification (compte_id, dossier_id, type, titre)
        values (${compte}, ${p.fiche.id}, 'message', ${`Nouveau message · ${p.fiche.numero}`})`;
    }
    await journaliser(tx, {
      action: "message",
      compteId: p.compte.id,
      entite: "dossier",
      entiteId: p.fiche.id,
      adresseIp: p.adresseIp,
      details: { numero: p.fiche.numero, destinataires: pour.length },
    });
  });
}
