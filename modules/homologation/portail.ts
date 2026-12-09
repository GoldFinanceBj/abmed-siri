import "server-only";
import { z } from "zod";
import { peutGererCollaborateurs, representationEnCours, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import { dossiersDuDemandeur } from "@/modules/circuits/corbeille";
import { autorisationsDuTitulaire, representationsDuCompte, type AutorisationTitulaire, type Contexte, type Representation } from "@/modules/homologation/depot";

// Portail du titulaire (lot 3, #53b) : ce que voit au portail un compte qui
// agit pour un ou plusieurs titulaires — leurs produits et AMM, les paiements
// de leurs demandes, les utilisateurs qui les représentent — et ce que le
// responsable du titulaire y règle lui-même (inviter un collaborateur, mettre
// fin à sa représentation). La même règle que pour les dossiers : on ne voit
// d'un titulaire que ce que couvre sa représentation en cours.

// ── Menu ────────────────────────────────────────────────────────────────

/** Ce que le menu du portail affiche : demandes qui attendent le compte, et s'il agit pour un titulaire. */
export async function resumePortail(sql: Sql, compte: Compte): Promise<{ aFaire: number; titulaire: boolean }> {
  const [dossiers, reps] = await Promise.all([dossiersDuDemandeur(sql, compte), representationsDuCompte(sql, compte.id)]);
  return { aFaire: dossiers.filter((d) => d.statut === "en_cours" && (d.chezMoi || d.aDeposer)).length, titulaire: reps.length > 0 };
}

// ── Produits et AMM ─────────────────────────────────────────────────────

export type ProduitsDuTitulaire = {
  representation: Representation;
  autorisations: (AutorisationTitulaire & { renouvellement: string | null })[];
  /** Premières demandes en cours (pas encore d'AMM) que le compte suit. */
  demandes: { numero: string; objet: string; etape: string; depose_le: string | null }[];
};

export async function produitsDuCompte(sql: Sql, compteId: string): Promise<ProduitsDuTitulaire[]> {
  const reps = await representationsDuCompte(sql, compteId);
  return Promise.all(
    reps.map(async (r) => {
      const autorisations = await autorisationsDuTitulaire(sql, r);
      const enCours = autorisations.length
        ? await sql<{ autorisation_id: string; numero: string }[]>`
            select h.autorisation_id, d.numero from demande_homologation h join dossier d on d.id = h.dossier_id
            where h.famille = 'renouvellement' and d.statut = 'en_cours' and h.autorisation_id in ${sql(autorisations.map((a) => a.id))}`
        : [];
      const demandes = await sql<{ numero: string; objet: string; etape: string; depose_le: string | null }[]>`
        select d.numero, d.objet, coalesce((select x->>'libelle' from jsonb_array_elements(cv.definition->'etapes') x where x->>'code' = d.etape_code), d.etape_code) as etape,
               h.depose_le
        from demande_homologation h
        join dossier d on d.id = h.dossier_id
        join circuit_version cv on cv.id = d.circuit_version_id
        where d.organisation_id = ${r.organisation_id} and d.statut = 'en_cours' and h.famille in ('initiale', 'temporaire')
          and (${r.produits}::uuid[] is null or d.demandeur_id = ${compteId})
        order by d.ouvert_le desc`;
      return {
        representation: r,
        autorisations: autorisations.map((a) => ({ ...a, renouvellement: enCours.find((x) => x.autorisation_id === a.id)?.numero ?? null })),
        demandes,
      };
    }),
  );
}

// ── Paiements ───────────────────────────────────────────────────────────

export type PaiementVu = {
  id: string; numero: string; objet_dossier: string; objet: "redevance" | "penalite"; montant: number; reference: string;
  canal: "pnsp" | "hors_plateforme" | "simulation"; statut: "attendu" | "paye" | "echec" | "annule"; cree_le: Date; paye_le: Date | null;
  titulaire: string;
};

/** Paiements des demandes que le compte suit (représentation en cours, périmètre compris). */
export async function paiementsDuCompte(sql: Sql, compteId: string): Promise<PaiementVu[]> {
  return sql<PaiementVu[]>`
    select p.id, d.numero, d.objet as objet_dossier, p.objet, p.montant, p.reference, p.canal, p.statut, p.cree_le, p.paye_le,
           coalesce(o.sigle, o.raison_sociale) as titulaire
    from paiement p
    join dossier d on d.id = p.dossier_id
    join organisation o on o.id = d.organisation_id
    where exists (
      select 1 from representation r
      where r.compte_id = ${compteId} and r.organisation_id = d.organisation_id
        and r.debut <= now() and (r.fin is null or r.fin > now())
        and (r.produits is null or d.produit_id = any (r.produits) or d.demandeur_id = ${compteId}))
    order by coalesce(p.paye_le, p.cree_le) desc
    limit 500`;
}

// ── Utilisateurs et mandats ─────────────────────────────────────────────

export type Representant = {
  id: string; compte_id: string; nom: string; prenom: string | null; courriel: string; qualite: Representation["qualite"];
  produits: string[] | null; reference: string | null; debut: Date; jamais_connecte: boolean;
};

export type MandatsDuTitulaire = {
  representation: Representation;
  /** Le compte peut-il inviter, ou mettre fin à une représentation (responsable) ? */
  gere: boolean;
  representants: Representant[];
  /** Produits du titulaire (AMM), pour choisir un périmètre. */
  produits: { id: string; nom: string }[];
};

export async function mandatsDuCompte(sql: Sql, compte: Compte): Promise<MandatsDuTitulaire[]> {
  const reps = await representationsDuCompte(sql, compte.id);
  const maintenant = new Date();
  return Promise.all(
    reps.map(async (r) => {
      const [representants, produits] = await Promise.all([
        sql<Representant[]>`
          select r.id, r.compte_id, c.nom, c.prenom, c.courriel, r.qualite, r.produits, r.reference, r.debut,
                 c.derniere_connexion_le is null as jamais_connecte
          from representation r join compte c on c.id = r.compte_id
          where r.organisation_id = ${r.organisation_id} and c.actif and r.debut <= now() and (r.fin is null or r.fin > now())
          order by case r.qualite when 'responsable' then 0 when 'collaborateur' then 1 else 2 end, c.nom`,
        sql<{ id: string; nom: string }[]>`
          select distinct p.id, p.nom from autorisation a join produit p on p.id = a.produit_id
          where a.type = 'amm' and a.organisation_id = ${r.organisation_id} order by p.nom`,
      ]);
      return { representation: r, gere: peutGererCollaborateurs(compte, r, maintenant), representants, produits };
    }),
  );
}

const schemaInvitation = z.object({
  courriel: z.string().trim().toLowerCase().regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, "Indiquer une adresse électronique valide."),
  nom: z.string().trim().min(1, "Indiquer le nom.").max(200),
  prenom: z.string().trim().max(200).transform((x) => x || null),
  qualite: z.enum(["collaborateur", "responsable"], { message: "Choisir la qualité : collaborateur ou responsable." }),
  produits: z.array(z.string().uuid()).max(200),
});

/** La représentation du responsable qui agit, pour ce titulaire ; sinon Introuvable. */
async function representationGeree(sql: Sql, c: Compte, representationId: string): Promise<Representation> {
  const r = (await representationsDuCompte(sql, c.id)).find((x) => x.id === representationId);
  if (!r || !peutGererCollaborateurs(c, r, new Date())) throw new Introuvable();
  return r;
}

/**
 * Le responsable d'un titulaire invite un utilisateur à agir pour lui : compte
 * du portail créé s'il n'existe pas (rattaché à sa première connexion),
 * représentation, notification. Le périmètre de l'invité tient dans le sien.
 */
export async function inviterRepresentant(
  ctx: Contexte,
  representationId: string,
  brut: { courriel: string; nom: string; prenom: string; qualite: string; produits: string[] },
): Promise<void> {
  const r = await representationGeree(ctx.sql, ctx.compte, representationId);
  const p = schemaInvitation.safeParse(brut);
  if (!p.success) throw new ErreurMetier(p.error.issues[0]!.message);
  const n = p.data;
  let produits: string[] | null = n.produits.length ? [...new Set(n.produits)] : null;
  if (n.qualite === "responsable") produits = r.produits;
  if (r.produits && (!produits || produits.some((x) => !r.produits!.includes(x)))) {
    throw new ErreurMetier("Vous ne pouvez confier que les produits que vous représentez vous-même.");
  }
  await ctx.sql.begin(async (tx) => {
    if (produits) {
      const connus = await tx<{ id: string }[]>`
        select distinct produit_id as id from autorisation where type = 'amm' and organisation_id = ${r.organisation_id} and produit_id in ${tx(produits)}`;
      if (connus.length !== produits.length) throw new ErreurMetier("Choisir des produits du titulaire.");
    }
    const [deja] = await tx<{ id: string; actif: boolean }[]>`select id, actif from compte where espace = 'usagers' and courriel = ${n.courriel} for update`;
    if (deja && !deja.actif) throw new ErreurMetier("Ce compte est désactivé : adressez-vous à l'agence.");
    let compteId = deja?.id;
    if (compteId) {
      const [encours] = await tx`
        select 1 from representation where organisation_id = ${r.organisation_id} and compte_id = ${compteId} and debut <= now() and (fin is null or fin > now())`;
      if (encours) throw new ErreurMetier(`${n.courriel} représente déjà ${r.organisation}.`);
      // Une représentation à venir (début futur) se termine avant d'en ouvrir une autre.
      await tx`update representation set fin = debut, fin_par = ${ctx.compte.id}
               where organisation_id = ${r.organisation_id} and compte_id = ${compteId} and fin is null`;
    } else {
      const [c] = await tx<{ id: string }[]>`
        insert into compte (espace, courriel, nom, prenom, cree_par) values ('usagers', ${n.courriel}, ${n.nom}, ${n.prenom}, ${ctx.compte.id}) returning id`;
      compteId = c!.id;
    }
    const [nv] = await tx<{ id: string }[]>`
      insert into representation (organisation_id, compte_id, qualite, produits, reference, cree_par)
      values (${r.organisation_id}, ${compteId}, ${n.qualite}, ${produits}::uuid[], null, ${ctx.compte.id})
      returning id`;
    await tx`
      insert into notification (compte_id, type, titre, lien)
      values (${compteId}, 'representation', ${`Vous agissez pour ${r.organisation} sur SIRI`.slice(0, 300)}, '/mon-espace')`;
    await journaliser(tx, {
      action: "representation",
      compteId: ctx.compte.id,
      entite: "representation",
      entiteId: nv!.id,
      adresseIp: ctx.adresseIp,
      details: { operation: "invitation", titulaire: r.organisation_id, compte: compteId, nouveau_compte: !deja, qualite: n.qualite, produits },
    });
  });
}

/** Le responsable met fin à la représentation d'un autre utilisateur du titulaire (jamais à la sienne : l'agence s'en charge). */
export async function finirRepresentation(ctx: Contexte, representationId: string, cibleId: string): Promise<void> {
  const r = await representationGeree(ctx.sql, ctx.compte, representationId);
  await ctx.sql.begin(async (tx) => {
    const [cible] = await tx<{ id: string; compte_id: string; debut: Date; fin: Date | null }[]>`
      select id, compte_id, debut, fin from representation where id = ${cibleId} and organisation_id = ${r.organisation_id} for update`;
    if (!cible || !representationEnCours(cible, new Date())) throw new Introuvable();
    if (cible.compte_id === ctx.compte.id) throw new ErreurMetier("Vous ne pouvez pas mettre fin à votre propre représentation : adressez-vous à l'agence.");
    await tx`update representation set fin = now(), fin_par = ${ctx.compte.id} where id = ${cible.id}`;
    await journaliser(tx, {
      action: "representation",
      compteId: ctx.compte.id,
      entite: "representation",
      entiteId: cible.id,
      adresseIp: ctx.adresseIp,
      details: { operation: "fin", titulaire: r.organisation_id, compte: cible.compte_id },
    });
  });
}
