import "server-only";
import type postgres from "postgres";
import { z } from "zod";
import { peutEnregistrerRepresentants, representationEnCours } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import type { Contexte } from "@/modules/homologation/depot";
import { estUuid } from "@/modules/referentiels/referentiels";

// Représentants des titulaires (lot 3, #53b-3). Un compte du portail agit pour
// un titulaire sous une représentation : enregistrée par l'agence sur la foi
// d'un mandat (premier responsable, mandataire), ou par le responsable du
// titulaire au portail (ses collaborateurs). Une représentation ne se modifie
// pas : on y met fin et on en enregistre une autre.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;

export type Qualite = "responsable" | "collaborateur" | "mandataire";

export const QUALITES: Record<Qualite, string> = {
  responsable: "Responsable (gère les utilisateurs du titulaire)",
  collaborateur: "Collaborateur",
  mandataire: "Mandataire (cabinet, représentant local)",
};

/**
 * Ouvre une représentation dans la transaction en cours : compte du portail
 * créé s'il n'existe pas (rattaché à sa première connexion), contrôle du
 * périmètre (produits dont le titulaire détient l'AMM), notification. Le
 * journal reste à la charge de l'appelant, qui sait d'où vient le geste.
 */
export async function ouvrirRepresentationTx(
  tx: Tx,
  o: {
    organisationId: string;
    organisation: string;
    courriel: string;
    nom: string;
    prenom: string | null;
    qualite: Qualite;
    produits: string[] | null;
    reference: string | null;
    auteurId: string;
  },
): Promise<{ id: string; compteId: string; nouveauCompte: boolean }> {
  if (o.produits) {
    const connus = await tx<{ id: string }[]>`
      select distinct produit_id as id from autorisation where type = 'amm' and organisation_id = ${o.organisationId} and produit_id in ${tx(o.produits)}`;
    if (connus.length !== o.produits.length) throw new ErreurMetier("Choisir des produits du titulaire.");
  }
  const [deja] = await tx<{ id: string; actif: boolean }[]>`select id, actif from compte where espace = 'usagers' and courriel = ${o.courriel} for update`;
  if (deja && !deja.actif) throw new ErreurMetier("Ce compte du portail est désactivé : l'agence doit d'abord le réactiver.");
  let compteId = deja?.id;
  if (compteId) {
    const [encours] = await tx`
      select 1 from representation where organisation_id = ${o.organisationId} and compte_id = ${compteId} and debut <= now() and (fin is null or fin > now())`;
    if (encours) throw new ErreurMetier(`${o.courriel} représente déjà ${o.organisation}.`);
    // Une représentation à venir (début futur) se termine avant d'en ouvrir une autre.
    await tx`update representation set fin = debut, fin_par = ${o.auteurId}
             where organisation_id = ${o.organisationId} and compte_id = ${compteId} and fin is null`;
  } else {
    const [c] = await tx<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom, cree_par) values ('usagers', ${o.courriel}, ${o.nom}, ${o.prenom}, ${o.auteurId}) returning id`;
    compteId = c!.id;
  }
  const [nv] = await tx<{ id: string }[]>`
    insert into representation (organisation_id, compte_id, qualite, produits, reference, cree_par)
    values (${o.organisationId}, ${compteId}, ${o.qualite}, ${o.produits}::uuid[], ${o.reference}, ${o.auteurId})
    returning id`;
  await tx`
    insert into notification (compte_id, type, titre, lien)
    values (${compteId}, 'representation', ${`Vous agissez pour ${o.organisation} sur SIRI`.slice(0, 300)}, '/mon-espace')`;
  return { id: nv!.id, compteId, nouveauCompte: !deja };
}

// ── Côté agence ─────────────────────────────────────────────────────────

export type RepresentantAgence = {
  id: string;
  compte_id: string;
  nom: string;
  prenom: string | null;
  courriel: string;
  qualite: Qualite;
  produits: string[] | null;
  reference: string | null;
  debut: Date;
  fin: Date | null;
  jamais_connecte: boolean;
  par: string | null;
};

export type RepresentantsDuTitulaire = {
  enCours: RepresentantAgence[];
  /** Les vingt dernières représentations terminées. */
  termines: RepresentantAgence[];
  /** Produits dont le titulaire détient une AMM : le périmètre possible d'un représentant. */
  produits: { id: string; nom: string }[];
};

/** Les représentants d'un titulaire, pour l'agence. */
export async function representantsDe(sql: Sql, organisationId: string): Promise<RepresentantsDuTitulaire> {
  const produits = sql<{ id: string; nom: string }[]>`
    select distinct p.id, p.nom from autorisation a join produit p on p.id = a.produit_id
    where a.type = 'amm' and a.organisation_id = ${organisationId} order by p.nom`;
  const lignes = await sql<RepresentantAgence[]>`
    select r.id, r.compte_id, c.nom, c.prenom, c.courriel, r.qualite, r.produits, r.reference, r.debut, r.fin,
           c.derniere_connexion_le is null as jamais_connecte,
           nullif(btrim(coalesce(a.prenom || ' ', '') || a.nom), '') as par
    from representation r join compte c on c.id = r.compte_id left join compte a on a.id = r.cree_par
    where r.organisation_id = ${organisationId}
    order by r.debut desc`;
  const maintenant = new Date();
  const rang = { responsable: 0, mandataire: 1, collaborateur: 2 } as const;
  const enCours = lignes.filter((r) => representationEnCours(r, maintenant)).sort((a, b) => rang[a.qualite] - rang[b.qualite] || a.nom.localeCompare(b.nom, "fr"));
  const termines = lignes.filter((r) => r.fin && r.fin <= maintenant).slice(0, 20);
  return { enCours, termines, produits: await produits };
}

const schemaMandat = z.object({
  courriel: z.string().trim().toLowerCase().regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, "Indiquer une adresse électronique valide."),
  nom: z.string().trim().min(1, "Indiquer le nom.").max(200),
  prenom: z.string().trim().max(200).transform((x) => x || null),
  qualite: z.enum(["responsable", "collaborateur", "mandataire"], { message: "Choisir la qualité du représentant." }),
  produits: z.array(z.string().uuid()).max(200),
  reference: z
    .string()
    .trim()
    .min(2, "Indiquer le mandat ou la lettre qui fonde la représentation (référence, date).")
    .max(300),
});

/**
 * L'agence enregistre un représentant sur la foi d'un mandat (premier
 * responsable du titulaire, mandataire). Le mandat est cité ; le titulaire
 * doit être actif.
 */
export async function enregistrerRepresentation(
  ctx: Contexte,
  organisationId: string,
  brut: { courriel: string; nom: string; prenom: string; qualite: string; produits: string[]; reference: string },
): Promise<void> {
  if (!peutEnregistrerRepresentants(ctx.compte) || !estUuid(organisationId)) throw new Introuvable();
  const p = schemaMandat.safeParse(brut);
  if (!p.success) throw new ErreurMetier(p.error.issues[0]!.message);
  const n = p.data;
  await ctx.sql.begin(async (tx) => {
    const [org] = await tx<{ id: string; nom: string; actif: boolean }[]>`
      select id, coalesce(sigle, raison_sociale) as nom, actif from organisation where id = ${organisationId}`;
    if (!org) throw new Introuvable();
    if (!org.actif) throw new ErreurMetier("Cette organisation est désactivée : la réactiver avant d'y rattacher un représentant.");
    const produits = n.produits.length ? [...new Set(n.produits)] : null;
    const r = await ouvrirRepresentationTx(tx, {
      organisationId: org.id,
      organisation: org.nom,
      courriel: n.courriel,
      nom: n.nom,
      prenom: n.prenom,
      qualite: n.qualite,
      produits,
      reference: n.reference,
      auteurId: ctx.compte.id,
    });
    await journaliser(tx, {
      action: "representation",
      compteId: ctx.compte.id,
      entite: "representation",
      entiteId: r.id,
      adresseIp: ctx.adresseIp,
      details: { operation: "mandat", titulaire: org.id, compte: r.compteId, nouveau_compte: r.nouveauCompte, qualite: n.qualite, produits, reference: n.reference },
    });
  });
}

/** L'agence met fin à une représentation (mandat révoqué, départ), y compris celle d'un responsable. */
export async function finirRepresentationParAgent(ctx: Contexte, representationId: string, motif: string): Promise<{ organisationId: string }> {
  if (!peutEnregistrerRepresentants(ctx.compte) || !estUuid(representationId)) throw new Introuvable();
  const m = motif.trim();
  if (m.length < 3 || m.length > 500) throw new ErreurMetier("Indiquer le motif : révocation du mandat, départ de la personne…");
  return ctx.sql.begin(async (tx) => {
    const [r] = await tx<{ id: string; organisation_id: string; compte_id: string; debut: Date; fin: Date | null }[]>`
      select id, organisation_id, compte_id, debut, fin from representation where id = ${representationId} for update`;
    if (!r || !representationEnCours(r, new Date())) throw new Introuvable();
    await tx`update representation set fin = now(), fin_par = ${ctx.compte.id} where id = ${r.id}`;
    await journaliser(tx, {
      action: "representation",
      compteId: ctx.compte.id,
      entite: "representation",
      entiteId: r.id,
      adresseIp: ctx.adresseIp,
      details: { operation: "fin", titulaire: r.organisation_id, compte: r.compte_id, par: "agence", motif: m },
    });
    return { organisationId: r.organisation_id };
  });
}
