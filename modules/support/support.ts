import "server-only";
import type postgres from "postgres";
import { z } from "zod";
import { peutGererSupport, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser } from "@/lib/journal";
import { PAYS } from "@/lib/pays";
import type { Feries } from "@/modules/circuits/jours-ouvres";
import { comptesAyantDroit } from "@/modules/inspection/mesures";
import {
  AFFIRMATIONS_SUS,
  CIBLE_SUS,
  cleEtablissement,
  cleOrga,
  cleProduit,
  doublonsProbables,
  echeances,
  FONCTIONS_ADOPTION,
  LIBELLES_PRIORITE,
  type FonctionAdoption,
  type GroupeDoublons,
  type LigneAdoption,
  moisDe,
  moisPrecedent,
  partDansSiri,
  partSaisieUnique,
  PRIORITES,
  type Priorite,
  REGLAGE_SUPPORT_DEFAUT,
  type ReglageSupport,
  schemaReglageSupport,
  scoreSus,
  SEUIL_ANONYMAT_SUS,
  SEUIL_LENT_MS,
  type Statut,
  suiviDemande,
  type Suivi,
  trancheSus,
  type EspaceAudience,
} from "@/modules/support/regles";

// Support et usages (lot 5, #5d). Demandes de support : tout compte actif en
// écrit, le support (droit administration.support) les traite ; l'auteur ne
// voit que les siennes, tout autre en reçoit 404. Satisfaction : la réponse
// n'est gardée qu'en totaux de campagne. Audience : compteurs sans personne.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;
export type Acteur = { compte: Compte; adresseIp?: string | null };

const fuseauDe = (c: Compte) => PAYS[c.pays].fuseau;
const nomDe = (c: { prenom: string | null; nom: string }) => [c.prenom, c.nom].filter(Boolean).join(" ");
const premierMessage = (e: z.ZodError) => e.issues[0]?.message ?? "Saisie incomplète : vérifiez le formulaire.";

async function feriesDe(sql: Executeur): Promise<Feries> {
  return new Set((await sql<{ jour: string }[]>`select jour::text as jour from calendrier_ferie`).map((x) => x.jour));
}

// ── Engagements de service ───────────────────────────────────────────────

export async function lireReglageSupport(sql: Executeur): Promise<ReglageSupport & { enregistre: boolean }> {
  const [r] = await sql<{ contenu: unknown }[]>`select contenu from reglage_support where id`;
  const ctl = r ? schemaReglageSupport.safeParse(r.contenu) : null;
  return ctl?.success ? { ...ctl.data, enregistre: true } : { ...REGLAGE_SUPPORT_DEFAUT, enregistre: false };
}

export async function enregistrerReglageSupport(sql: Sql, a: Acteur, brut: unknown): Promise<void> {
  if (!peutGererSupport(a.compte)) throw new Introuvable();
  const ctl = schemaReglageSupport.safeParse(brut);
  if (!ctl.success) throw new ErreurMetier(premierMessage(ctl.error));
  await sql.begin(async (tx) => {
    const avant = await lireReglageSupport(tx);
    await tx`
      insert into reglage_support (id, contenu, maj_par) values (true, ${tx.json(ctl.data)}, ${a.compte.id})
      on conflict (id) do update set contenu = excluded.contenu, maj_le = now(), maj_par = excluded.maj_par`;
    const { enregistre: _e, ...ancien } = avant;
    await journaliser(tx, {
      action: "support",
      compteId: a.compte.id,
      entite: "reglage_support",
      adresseIp: a.adresseIp ?? null,
      details: { avant: ancien, apres: ctl.data },
    });
  });
}

// ── Demandes de support ──────────────────────────────────────────────────

export const schemaDemande = z.object({
  titre: z.string().trim().min(3, "Donnez un titre d'au moins trois caractères.").max(200, "Le titre tient en 200 caractères."),
  description: z.string().trim().min(1, "Décrivez ce qui se passe.").max(4000, "La description tient en 4 000 caractères."),
  priorite: z.enum(PRIORITES, { message: "Dites ce que le problème vous empêche de faire." }),
  ecran: z
    .string()
    .regex(/^\/[a-z0-9:/-]{0,119}$/)
    .nullish()
    .transform((x) => x ?? null),
});

export type DemandeVue = {
  id: string;
  numero: string;
  titre: string;
  description: string;
  ecran: string | null;
  priorite: Priorite;
  statut: Statut;
  cree_le: Date;
  pris_le: Date | null;
  resolue_le: Date | null;
  echeance_prise: Date | null;
  echeance_resolution: Date | null;
  auteur: string;
  auteurEspace: "agents" | "usagers";
  prisPar: string | null;
  suivi: Suivi;
};

type LigneDemande = Omit<DemandeVue, "suivi" | "auteur" | "prisPar"> & {
  auteur_prenom: string | null;
  auteur_nom: string;
  pris_prenom: string | null;
  pris_nom: string | null;
  cree_par: string;
  pris_par: string | null;
};

async function lireDemandes(sql: Executeur, filtre: { numero?: string; auteur?: string; limite?: number }): Promise<LigneDemande[]> {
  return sql<LigneDemande[]>`
    select d.id, d.numero, d.titre, d.description, d.ecran, d.priorite, d.statut, d.cree_le, d.pris_le, d.resolue_le,
           d.echeance_prise, d.echeance_resolution, d.cree_par, d.pris_par,
           a.prenom as auteur_prenom, a.nom as auteur_nom, a.espace as "auteurEspace",
           p.prenom as pris_prenom, p.nom as pris_nom
    from demande_support d
    join compte a on a.id = d.cree_par
    left join compte p on p.id = d.pris_par
    where (${filtre.numero ?? null}::text is null or d.numero = ${filtre.numero ?? null})
      and (${filtre.auteur ?? null}::uuid is null or d.cree_par = ${filtre.auteur ?? null})
    order by case d.statut when 'resolue' then 1 else 0 end,
             case d.priorite when 'bloquant' then 0 when 'majeur' then 1 else 2 end,
             d.cree_le desc
    limit ${filtre.limite ?? 200}`;
}

function enVue(l: LigneDemande, r: ReglageSupport, feries: Feries, fuseau: string, maintenant: Date): DemandeVue {
  const { auteur_prenom, auteur_nom, pris_prenom, pris_nom, cree_par: _c, pris_par: _p, ...d } = l;
  return {
    ...d,
    auteur: nomDe({ prenom: auteur_prenom, nom: auteur_nom }),
    prisPar: pris_nom ? nomDe({ prenom: pris_prenom, nom: pris_nom }) : null,
    suivi: suiviDemande(d, maintenant, r, feries, fuseau),
  };
}

async function contexteDelais(sql: Executeur) {
  const [reglage, feries] = await Promise.all([lireReglageSupport(sql), feriesDe(sql)]);
  return { reglage, feries };
}

/** Lien d'une demande pour qui la lit : l'auteur dans son espace, le support dans l'administration. */
const lienAuteur = (espace: "agents" | "usagers", numero: string) => `${espace === "usagers" ? "/mon-espace/support" : "/support"}/${numero}`;
const lienSupport = (numero: string) => `/administration/support/${numero}`;

async function prevenir(tx: Executeur, comptes: string[], type: string, titre: string, lien: string) {
  for (const c of new Set(comptes)) {
    await tx`insert into notification (compte_id, type, titre, lien) values (${c}, ${type}, ${titre.slice(0, 300)}, ${lien})`;
  }
}

export async function creerDemande(sql: Sql, a: Acteur, jour: string, brut: unknown): Promise<{ id: string; numero: string }> {
  const ctl = schemaDemande.safeParse(brut);
  if (!ctl.success) throw new ErreurMetier(premierMessage(ctl.error));
  const d = ctl.data;
  return sql.begin(async (tx) => {
    const { reglage, feries } = await contexteDelais(tx);
    const [seq] = await tx<{ maintenant: Date; n: string }[]>`select now() as maintenant, nextval('demande_support_numero')::text as n`;
    const { maintenant, n } = seq!;
    const numero = `SUP-${n.padStart(4, "0")}`;
    const e = echeances(maintenant, d.priorite, reglage, feries, fuseauDe(a.compte));
    const [r] = await tx<{ id: string }[]>`
      insert into demande_support (numero, titre, description, ecran, priorite, echeance_prise, echeance_resolution, cree_le, cree_par)
      values (${numero}, ${d.titre}, ${d.description}, ${d.ecran}, ${d.priorite}, ${e.prise}, ${e.resolution}, ${maintenant}, ${a.compte.id})
      returning id`;
    const id = r!.id;
    const support = (await comptesAyantDroit(tx, ["administration.support"], jour)).filter((c) => c !== a.compte.id);
    await prevenir(tx, support, d.priorite === "bloquant" ? "support_bloquant" : "support", `Demande de support ${numero} : ${d.titre}`, lienSupport(numero));
    await journaliser(tx, {
      action: "support",
      compteId: a.compte.id,
      entite: "demande_support",
      entiteId: id,
      adresseIp: a.adresseIp ?? null,
      details: { geste: "creation", numero, priorite: d.priorite, ecran: d.ecran },
    });
    return { id, numero };
  });
}

/** Les demandes de l'auteur. */
export async function mesDemandes(sql: Sql, compte: Compte): Promise<DemandeVue[]> {
  const [{ reglage, feries }, l] = await Promise.all([contexteDelais(sql), lireDemandes(sql, { auteur: compte.id })]);
  const maintenant = new Date();
  return l.map((x) => enVue(x, reglage, feries, fuseauDe(compte), maintenant));
}

/** Toutes les demandes, pour le support. */
export async function demandesSupport(sql: Sql, compte: Compte): Promise<DemandeVue[]> {
  if (!peutGererSupport(compte)) throw new Introuvable();
  const [{ reglage, feries }, l] = await Promise.all([contexteDelais(sql), lireDemandes(sql, {})]);
  const maintenant = new Date();
  return l.map((x) => enVue(x, reglage, feries, fuseauDe(compte), maintenant));
}

export type MessageVue = { id: string; cree_le: Date; auteur: string; duSupport: boolean; geste: string; texte: string; priorite: Priorite | null };
export type FicheDemande = DemandeVue & { messages: MessageVue[]; estAuteur: boolean; estSupport: boolean };

async function demandeAutorisee(tx: Executeur, compte: Compte, numero: string): Promise<{ l: LigneDemande; estAuteur: boolean; estSupport: boolean }> {
  const [l] = await lireDemandes(tx, { numero, limite: 1 });
  const estSupport = peutGererSupport(compte);
  const estAuteur = !!l && l.cree_par === compte.id;
  if (!l || (!estAuteur && !estSupport)) throw new Introuvable();
  return { l, estAuteur, estSupport };
}

export async function ficheDemande(sql: Sql, compte: Compte, numero: string): Promise<FicheDemande> {
  const { l, estAuteur, estSupport } = await demandeAutorisee(sql, compte, numero);
  const { reglage, feries } = await contexteDelais(sql);
  const messages = await sql<(Omit<MessageVue, "auteur" | "duSupport"> & { prenom: string | null; nom: string; auteur_id: string })[]>`
    select m.id, m.cree_le, m.geste, m.texte, m.priorite, m.auteur_id, c.prenom, c.nom
    from message_support m join compte c on c.id = m.auteur_id
    where m.demande_id = ${l.id}
    order by m.cree_le, m.id`;
  return {
    ...enVue(l, reglage, feries, fuseauDe(compte), new Date()),
    messages: messages.map(({ prenom, nom, auteur_id, ...m }) => ({ ...m, auteur: nomDe({ prenom, nom }), duSupport: auteur_id !== l.cree_par })),
    estAuteur,
    estSupport,
  };
}

const texte = (quoi: string, max = 4000) =>
  z
    .string()
    .trim()
    .min(1, `${quoi} : écrivez quelques mots.`)
    .max(max, `${quoi} : ${max.toLocaleString("fr-FR")} caractères au plus.`);

export type GesteSupport =
  | { geste: "message"; texte: string }
  | { geste: "prise_en_charge" }
  | { geste: "requalification"; priorite: Priorite; texte: string }
  | { geste: "resolution"; texte: string }
  | { geste: "reouverture"; texte: string };

const schemaGeste = z.discriminatedUnion("geste", [
  z.object({ geste: z.literal("message"), texte: texte("Le message") }),
  z.object({ geste: z.literal("prise_en_charge") }),
  z.object({ geste: z.literal("requalification"), priorite: z.enum(PRIORITES), texte: texte("Le motif", 1000) }),
  z.object({ geste: z.literal("resolution"), texte: texte("La réponse") }),
  z.object({ geste: z.literal("reouverture"), texte: texte("Le motif", 1000) }),
]);

/**
 * Un geste sur une demande : message (auteur ou support), prise en charge,
 * requalification et résolution (support), réouverture d'une demande
 * résolue (auteur ou support). L'autre partie est prévenue.
 */
export async function agirSurDemande(sql: Sql, a: Acteur, jour: string, numero: string, brut: unknown): Promise<void> {
  const ctl = schemaGeste.safeParse(brut);
  if (!ctl.success) throw new ErreurMetier(premierMessage(ctl.error));
  const g = ctl.data;
  await sql.begin(async (tx) => {
    await tx`select 1 from demande_support where numero = ${numero} for update`;
    const { l, estAuteur, estSupport } = await demandeAutorisee(tx, a.compte, numero);
    const reserveAuSupport = g.geste === "prise_en_charge" || g.geste === "requalification" || g.geste === "resolution";
    if (reserveAuSupport && !estSupport) throw new Introuvable();
    if (g.geste === "reouverture" && !estAuteur && !estSupport) throw new Introuvable();
    const details: Record<string, unknown> = { geste: g.geste, numero };
    let priorite: Priorite | null = null;
    switch (g.geste) {
      case "message":
        break;
      case "prise_en_charge":
        if (l.statut !== "nouvelle") throw new ErreurMetier("Cette demande est déjà prise en charge.");
        await tx`update demande_support set statut = 'en_cours', pris_le = now(), pris_par = ${a.compte.id} where id = ${l.id}`;
        break;
      case "requalification": {
        if (l.statut === "resolue") throw new ErreurMetier("Une demande résolue ne se requalifie pas : rouvrez-la d'abord.");
        if (g.priorite === l.priorite) throw new ErreurMetier("La demande a déjà cette priorité.");
        const { reglage, feries } = await contexteDelais(tx);
        const e = echeances(l.cree_le, g.priorite, reglage, feries, fuseauDe(a.compte));
        await tx`update demande_support set priorite = ${g.priorite}, echeance_prise = ${e.prise}, echeance_resolution = ${e.resolution} where id = ${l.id}`;
        priorite = g.priorite;
        details.avant = l.priorite;
        details.apres = g.priorite;
        break;
      }
      case "resolution":
        if (l.statut === "resolue") throw new ErreurMetier("Cette demande est déjà résolue.");
        await tx`
          update demande_support
          set statut = 'resolue', resolue_le = now(), resolue_par = ${a.compte.id},
              pris_le = coalesce(pris_le, now()), pris_par = coalesce(pris_par, ${a.compte.id})
          where id = ${l.id}`;
        break;
      case "reouverture":
        if (l.statut !== "resolue") throw new ErreurMetier("Seule une demande résolue se rouvre.");
        await tx`update demande_support set statut = 'en_cours', resolue_le = null, resolue_par = null where id = ${l.id}`;
        break;
    }
    await tx`
      insert into message_support (demande_id, auteur_id, geste, texte, priorite)
      values (${l.id}, ${a.compte.id}, ${g.geste}, ${"texte" in g ? g.texte : ""}, ${priorite})`;
    // Qui prévenir : l'auteur des gestes du support ; le support (celui qui a la demande, sinon tous) des gestes de l'auteur.
    const duSupport = a.compte.id !== l.cree_par;
    const titres: Record<string, string> = {
      message: duSupport ? `Le support vous a répondu (${numero})` : `Nouveau message sur ${numero}`,
      prise_en_charge: `Votre demande ${numero} est prise en charge`,
      requalification: `Votre demande ${numero} passe en priorité « ${g.geste === "requalification" ? LIBELLES_PRIORITE[g.priorite].toLowerCase() : ""} »`,
      resolution: `Votre demande ${numero} est résolue`,
      reouverture: `${numero} est rouverte`,
    };
    if (duSupport) {
      await prevenir(tx, [l.cree_par], "support", titres[g.geste]!, lienAuteur(l.auteurEspace, numero));
    } else {
      const support = l.pris_par ? [l.pris_par] : await comptesAyantDroit(tx, ["administration.support"], jour);
      await prevenir(tx, support.filter((c) => c !== a.compte.id), "support", titres[g.geste]!, lienSupport(numero));
    }
    await journaliser(tx, {
      action: "support",
      compteId: a.compte.id,
      entite: "demande_support",
      entiteId: l.id,
      adresseIp: a.adresseIp ?? null,
      details,
    });
  });
}

// ── Satisfaction ──────────────────────────────────────────────────────────

export type CampagneVue = {
  id: string;
  titre: string;
  ouverte_le: string;
  fermee_le: string;
  reponses: number;
  /** Null sous le seuil d'anonymat. */
  score: number | null;
  repartition: number[] | null;
  moyennes: number[] | null;
  ouverte: boolean;
};

type LigneCampagne = { id: string; titre: string; ouverte_le: string; fermee_le: string; reponses: number; somme_scores: string; sommes_items: number[]; repartition: number[] };

function campagneVue(c: LigneCampagne, jour: string): CampagneVue {
  const visible = c.reponses >= SEUIL_ANONYMAT_SUS;
  return {
    id: c.id,
    titre: c.titre,
    ouverte_le: c.ouverte_le,
    fermee_le: c.fermee_le,
    reponses: c.reponses,
    score: visible ? Math.round((Number(c.somme_scores) / c.reponses) * 10) / 10 : null,
    repartition: visible ? c.repartition : null,
    moyennes: visible ? c.sommes_items.map((s) => Math.round((s / c.reponses) * 10) / 10) : null,
    ouverte: c.ouverte_le <= jour && jour <= c.fermee_le,
  };
}

export const schemaCampagne = z
  .object({
    titre: z.string().trim().min(3, "Donnez un titre à la campagne.").max(200),
    ouverte_le: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date d'ouverture attendue."),
    fermee_le: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date de fermeture attendue."),
  })
  .refine((c) => c.fermee_le >= c.ouverte_le, { message: "La campagne se ferme après son ouverture.", path: ["fermee_le"] });

export async function creerCampagne(sql: Sql, a: Acteur, jour: string, brut: unknown): Promise<string> {
  if (!peutGererSupport(a.compte)) throw new Introuvable();
  const ctl = schemaCampagne.safeParse(brut);
  if (!ctl.success) throw new ErreurMetier(premierMessage(ctl.error));
  const c = ctl.data;
  if (c.fermee_le < jour) throw new ErreurMetier("Cette campagne serait déjà fermée : choisissez une date de fermeture à venir.");
  return sql.begin(async (tx) => {
    const [chevauche] = await tx`
      select 1 from campagne_satisfaction where ouverte_le <= ${c.fermee_le} and fermee_le >= ${c.ouverte_le} limit 1`;
    if (chevauche) throw new ErreurMetier("Une autre campagne couvre déjà ces dates : une seule à la fois.");
    const [r] = await tx<{ id: string }[]>`
      insert into campagne_satisfaction (titre, ouverte_le, fermee_le, cree_par)
      values (${c.titre}, ${c.ouverte_le}, ${c.fermee_le}, ${a.compte.id}) returning id`;
    const id = r!.id;
    await journaliser(tx, {
      action: "support",
      compteId: a.compte.id,
      entite: "campagne_satisfaction",
      entiteId: id,
      adresseIp: a.adresseIp ?? null,
      details: { geste: "ouverture", ...c },
    });
    return id;
  });
}

export async function fermerCampagne(sql: Sql, a: Acteur, jour: string, id: string): Promise<void> {
  if (!peutGererSupport(a.compte)) throw new Introuvable();
  await sql.begin(async (tx) => {
    const [c] = await tx<{ ouverte_le: string; fermee_le: string; reponses: number }[]>`
      select ouverte_le::text, fermee_le::text, reponses from campagne_satisfaction where id = ${id} for update`;
    if (!c) throw new Introuvable();
    if (c.fermee_le < jour) throw new ErreurMetier("Cette campagne est déjà fermée.");
    // Fermée la veille : plus personne n'y répond aujourd'hui. Une campagne
    // qui a reçu des réponses garde son ouverture : ouverte aujourd'hui, elle
    // se ferme ce soir.
    const d = new Date(`${jour}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    const veille = d.toISOString().slice(0, 10);
    const ouverte = c.reponses === 0 && c.ouverte_le > veille ? veille : c.ouverte_le;
    const fin = ouverte > veille ? ouverte : veille;
    await tx`update campagne_satisfaction set ouverte_le = ${ouverte}, fermee_le = ${fin} where id = ${id}`;
    await journaliser(tx, {
      action: "support",
      compteId: a.compte.id,
      entite: "campagne_satisfaction",
      entiteId: id,
      adresseIp: a.adresseIp ?? null,
      details: { geste: "fermeture", fermee_le: fin },
    });
  });
}

/** La campagne ouverte à laquelle ce compte n'a pas encore répondu (agents seulement). */
export async function questionnaireEnAttente(sql: Sql, compte: Compte, jour: string): Promise<{ id: string; titre: string; fermee_le: string } | null> {
  if (compte.espace !== "agents") return null;
  const [c] = await sql<{ id: string; titre: string; fermee_le: string }[]>`
    select c.id, c.titre, c.fermee_le::text from campagne_satisfaction c
    where c.ouverte_le <= ${jour} and c.fermee_le >= ${jour}
      and not exists (select 1 from participation_satisfaction p where p.campagne_id = c.id and p.compte_id = ${compte.id})
    limit 1`;
  return c ?? null;
}

const schemaReponse = z.object({
  campagne: z.string().uuid(),
  notes: z.array(z.number().int().min(1).max(5)).length(AFFIRMATIONS_SUS.length, "Répondez aux dix affirmations."),
});

/**
 * Une réponse au questionnaire : la participation est notée (une seule par
 * campagne), les notes ne s'ajoutent qu'aux totaux de la campagne. Le
 * journal dit qui a répondu, jamais quoi.
 */
export async function repondreQuestionnaire(sql: Sql, a: Acteur, jour: string, brut: unknown): Promise<void> {
  if (a.compte.espace !== "agents") throw new Introuvable();
  const ctl = schemaReponse.safeParse(brut);
  if (!ctl.success) throw new ErreurMetier(premierMessage(ctl.error));
  const { campagne, notes } = ctl.data;
  const score = scoreSus(notes);
  await sql.begin(async (tx) => {
    const [c] = await tx<{ sommes_items: number[]; repartition: number[] }[]>`
      select sommes_items, repartition from campagne_satisfaction
      where id = ${campagne} and ouverte_le <= ${jour} and fermee_le >= ${jour} for update`;
    if (!c) throw new ErreurMetier("Ce questionnaire est fermé : merci quand même.");
    const [deja] = await tx`select 1 from participation_satisfaction where campagne_id = ${campagne} and compte_id = ${a.compte.id}`;
    if (deja) throw new ErreurMetier("Vous avez déjà répondu à ce questionnaire : merci.");
    await tx`insert into participation_satisfaction (campagne_id, compte_id) values (${campagne}, ${a.compte.id})`;
    const sommes = c.sommes_items.map((s, i) => s + notes[i]!);
    const repartition = c.repartition.map((n, i) => (i === trancheSus(score) ? n + 1 : n));
    await tx`
      update campagne_satisfaction set
        reponses = reponses + 1, somme_scores = somme_scores + ${score},
        sommes_items = ${sommes}::int[], repartition = ${repartition}::int[]
      where id = ${campagne}`;
    await journaliser(tx, {
      action: "support",
      compteId: a.compte.id,
      entite: "campagne_satisfaction",
      entiteId: campagne,
      adresseIp: null,
      details: { geste: "participation" },
    });
  });
}

// ── Mesure d'audience ─────────────────────────────────────────────────────

/** Une vue d'écran : un compteur de plus pour le jour, l'espace et le gabarit ; rien d'autre n'est gardé. */
export async function compterVue(sql: Sql, jour: string, espace: EspaceAudience, gabarit: string, duree: number | null): Promise<void> {
  const chrono = duree === null ? 0 : 1;
  const lent = duree !== null && duree > SEUIL_LENT_MS ? 1 : 0;
  await sql`
    insert into mesure_audience (jour, espace, gabarit, vues, chargements, lents)
    values (${jour}, ${espace}, ${gabarit}, 1, ${chrono}, ${lent})
    on conflict (jour, espace, gabarit) do update set
      vues = mesure_audience.vues + 1,
      chargements = mesure_audience.chargements + excluded.chargements,
      lents = mesure_audience.lents + excluded.lents`;
}

export type LigneAudience = { espace: EspaceAudience; gabarit: string; vues: number; chargements: number; lents: number };

// ── Adoption ─────────────────────────────────────────────────────────────

export type AdoptionFonction = { fonction: FonctionAdoption; finPapier: string | null; note: string; mois: (LigneAdoption & { part: number | null })[] };

async function volumesSiri(sql: Executeur, debut: string, fin: string, fuseau: string): Promise<Map<string, number>> {
  const l = await sql<{ fonction: string; mois: string; n: number }[]>`
    select 'rs' as fonction, to_char(d.date_depot, 'YYYY-MM-01') as mois, count(*)::int as n
    from demande_homologation h join dossier d on d.id = h.dossier_id
    where d.date_depot >= ${debut} and d.date_depot < ${fin}
    group by 2
    union all
    select 'ri', to_char(m.debut, 'YYYY-MM-01'), count(*)::int
    from mission_etablissement me join mission m on m.id = me.mission_id
    where m.statut <> 'annulee' and m.debut >= ${debut} and m.debut < ${fin}
    group by 2
    union all
    select 'vl', to_char(c.recu_le at time zone ${fuseau}, 'YYYY-MM-01'), count(*)::int
    from cas_vigilance c
    where (c.recu_le at time zone ${fuseau})::date >= ${debut} and (c.recu_le at time zone ${fuseau})::date < ${fin}
    group by 2`;
  return new Map(l.map((x) => [`${x.fonction}|${x.mois}`, x.n]));
}

/** Les six derniers mois (le mois en cours compris), par fonction en service. */
export async function adoption(sql: Executeur, jour: string, fuseau: string, nbMois = 6): Promise<AdoptionFonction[]> {
  const courant = moisDe(jour);
  const debut = moisPrecedent(courant, nbMois - 1);
  const fin = moisPrecedent(courant, -1);
  const [siri, hors, transitions] = await Promise.all([
    volumesSiri(sql, debut, fin, fuseau),
    sql<{ fonction: string; mois: string; nombre: number }[]>`
      select fonction, mois::text, nombre from volume_hors_siri where mois >= ${debut} and mois < ${fin}`,
    sql<{ fonction: string; fin_papier_le: string | null; note: string }[]>`select fonction, fin_papier_le::text, note from transition_fonction`,
  ]);
  const h = new Map(hors.map((x) => [`${x.fonction}|${x.mois}`, x.nombre]));
  const t = new Map(transitions.map((x) => [x.fonction, x]));
  return FONCTIONS_ADOPTION.map((f) => {
    const finPapier = t.get(f)?.fin_papier_le ?? null;
    const mois = Array.from({ length: nbMois }, (_, i) => moisPrecedent(courant, nbMois - 1 - i)).map((m) => {
      const l: LigneAdoption = { mois: m, siri: siri.get(`${f}|${m}`) ?? 0, horsSiri: h.get(`${f}|${m}`) ?? null };
      return { ...l, part: partDansSiri(l, finPapier) };
    });
    return { fonction: f, finPapier, note: t.get(f)?.note ?? "", mois };
  });
}

const schemaVolume = z.object({
  fonction: z.enum(FONCTIONS_ADOPTION),
  mois: z.string().regex(/^\d{4}-\d{2}$/, "Mois attendu (AAAA-MM)."),
  nombre: z.coerce.number().int("Un nombre entier.").min(0, "Un nombre positif ou nul.").max(100000),
  note: z.string().trim().max(500).default(""),
});

/** Déclare (ou corrige) le volume traité hors SIRI d'un mois écoulé ou en cours. */
export async function declarerVolume(sql: Sql, a: Acteur, jour: string, brut: unknown): Promise<void> {
  if (!peutGererSupport(a.compte)) throw new Introuvable();
  const ctl = schemaVolume.safeParse(brut);
  if (!ctl.success) throw new ErreurMetier(premierMessage(ctl.error));
  const v = { ...ctl.data, mois: `${ctl.data.mois}-01` };
  if (v.mois > moisDe(jour)) throw new ErreurMetier("Ce mois n'a pas commencé : déclarez un mois écoulé ou en cours.");
  await sql.begin(async (tx) => {
    const [avant] = await tx<{ nombre: number }[]>`select nombre from volume_hors_siri where fonction = ${v.fonction} and mois = ${v.mois}`;
    await tx`
      insert into volume_hors_siri (fonction, mois, nombre, note, declare_par) values (${v.fonction}, ${v.mois}, ${v.nombre}, ${v.note}, ${a.compte.id})
      on conflict (fonction, mois) do update set nombre = excluded.nombre, note = excluded.note, declare_le = now(), declare_par = excluded.declare_par`;
    await journaliser(tx, {
      action: "adoption",
      compteId: a.compte.id,
      entite: "volume_hors_siri",
      adresseIp: a.adresseIp ?? null,
      details: { fonction: v.fonction, mois: v.mois, avant: avant?.nombre ?? null, apres: v.nombre },
    });
  });
}

const schemaTransition = z.object({
  fonction: z.enum(FONCTIONS_ADOPTION),
  fin_papier_le: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Date attendue.")
    .nullish()
    .or(z.literal("").transform(() => null))
    .transform((x) => x ?? null),
  note: z.string().trim().max(500).default(""),
});

/** STR-04 : la date à laquelle le papier s'arrête pour une fonction. */
export async function fixerFinPapier(sql: Sql, a: Acteur, brut: unknown): Promise<void> {
  if (!peutGererSupport(a.compte)) throw new Introuvable();
  const ctl = schemaTransition.safeParse(brut);
  if (!ctl.success) throw new ErreurMetier(premierMessage(ctl.error));
  const t = ctl.data;
  await sql.begin(async (tx) => {
    const [avant] = await tx<{ fin_papier_le: string | null }[]>`select fin_papier_le::text from transition_fonction where fonction = ${t.fonction}`;
    await tx`
      insert into transition_fonction (fonction, fin_papier_le, note, maj_par) values (${t.fonction}, ${t.fin_papier_le}, ${t.note}, ${a.compte.id})
      on conflict (fonction) do update set fin_papier_le = excluded.fin_papier_le, note = excluded.note, maj_le = now(), maj_par = excluded.maj_par`;
    await journaliser(tx, {
      action: "adoption",
      compteId: a.compte.id,
      entite: "transition_fonction",
      adresseIp: a.adresseIp ?? null,
      details: { fonction: t.fonction, avant: avant?.fin_papier_le ?? null, apres: t.fin_papier_le },
    });
  });
}

// ── Saisie unique ───────────────────────────────────────────────────────

export type SaisieUnique = {
  part: number | null;
  total: number;
  groupes: (GroupeDoublons & { nature: "organisations" | "etablissements" | "produits" })[];
};

export async function saisieUnique(sql: Executeur): Promise<SaisieUnique> {
  const [orgs, etabs, produits] = await Promise.all([
    sql<{ id: string; raison_sociale: string }[]>`select id, raison_sociale from organisation`,
    sql<{ id: string; nom: string; commune: string | null }[]>`select id, nom, commune from etablissement`,
    sql<{ id: string; nom: string; titulaire_id: string | null; forme: string | null }[]>`select id, nom, titulaire_id, forme from produit`,
  ]);
  const g = [
    ...doublonsProbables(orgs.map((o) => ({ id: o.id, libelle: o.raison_sociale, cle: cleOrga(o.raison_sociale) }))).map((x) => ({ ...x, nature: "organisations" as const })),
    ...doublonsProbables(etabs.map((e) => ({ id: e.id, libelle: e.commune ? `${e.nom} (${e.commune})` : e.nom, cle: cleEtablissement(e.nom, e.commune) }))).map((x) => ({
      ...x,
      nature: "etablissements" as const,
    })),
    ...doublonsProbables(produits.map((p) => ({ id: p.id, libelle: p.forme ? `${p.nom}, ${p.forme}` : p.nom, cle: cleProduit(p.nom, p.titulaire_id, p.forme) }))).map((x) => ({
      ...x,
      nature: "produits" as const,
    })),
  ];
  const total = orgs.length + etabs.length + produits.length;
  return { part: partSaisieUnique(total, g), total, groupes: g };
}

// ── Registre des traitements ─────────────────────────────────────────────

export type Traitement = {
  code: string;
  ordre: number;
  libelle: string;
  finalite: string;
  personnes: string;
  donnees: string;
  base_legale: string;
  destinataires: string;
  conservation: string;
  securite: string;
  analyse_impact: "a_faire" | "en_cours" | "faite" | "sans_objet";
  analyse_le: string | null;
  maj_le: Date;
  maj_par: string | null;
};

export async function registre(sql: Executeur): Promise<Traitement[]> {
  return sql<Traitement[]>`
    select t.code, t.ordre, t.libelle, t.finalite, t.personnes, t.donnees, t.base_legale, t.destinataires, t.conservation, t.securite,
           t.analyse_impact, t.analyse_le::text, t.maj_le, nullif(btrim(coalesce(c.prenom, '') || ' ' || coalesce(c.nom, '')), '') as maj_par
    from traitement_donnees t left join compte c on c.id = t.maj_par
    order by t.ordre, t.code`;
}

const champ = (max: number) => z.string().trim().max(max, `${max} caractères au plus.`);
const schemaTraitement = z
  .object({
    code: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
    finalite: champ(1000).min(2, "Dites à quoi sert le traitement."),
    personnes: champ(1000),
    donnees: champ(2000),
    base_legale: champ(1000),
    destinataires: champ(1000),
    conservation: champ(500),
    securite: champ(1000),
    analyse_impact: z.enum(["a_faire", "en_cours", "faite", "sans_objet"]),
    analyse_le: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullish()
      .or(z.literal("").transform(() => null))
      .transform((x) => x ?? null),
  })
  .refine((t) => (t.analyse_impact === "faite") === (t.analyse_le !== null), {
    message: "Une analyse d'impact faite porte sa date ; les autres n'en ont pas.",
    path: ["analyse_le"],
  });

/** DON-02 : met à jour une ligne du registre ; avant et après au journal. */
export async function majTraitement(sql: Sql, a: Acteur, jour: string, brut: unknown): Promise<void> {
  if (!peutGererSupport(a.compte)) throw new Introuvable();
  const ctl = schemaTraitement.safeParse(brut);
  if (!ctl.success) throw new ErreurMetier(premierMessage(ctl.error));
  const t = ctl.data;
  if (t.analyse_le && t.analyse_le > jour) throw new ErreurMetier("La date de l'analyse d'impact ne peut pas être à venir.");
  await sql.begin(async (tx) => {
    const [avant] = await tx<Traitement[]>`select * from traitement_donnees where code = ${t.code} for update`;
    if (!avant) throw new Introuvable();
    await tx`
      update traitement_donnees set finalite = ${t.finalite}, personnes = ${t.personnes}, donnees = ${t.donnees},
        base_legale = ${t.base_legale}, destinataires = ${t.destinataires}, conservation = ${t.conservation}, securite = ${t.securite},
        analyse_impact = ${t.analyse_impact}, analyse_le = ${t.analyse_le}, maj_le = now(), maj_par = ${a.compte.id}
      where code = ${t.code}`;
    const champs = ["finalite", "personnes", "donnees", "base_legale", "destinataires", "conservation", "securite", "analyse_impact", "analyse_le"] as const;
    const modifies = champs.filter((k) => String(avant[k] ?? "") !== String(t[k] ?? ""));
    await journaliser(tx, {
      action: "registre",
      compteId: a.compte.id,
      entite: "traitement_donnees",
      adresseIp: a.adresseIp ?? null,
      details: { code: t.code, champs: modifies, avant: Object.fromEntries(modifies.map((k) => [k, avant[k]])), apres: Object.fromEntries(modifies.map((k) => [k, t[k]])) },
    });
  });
}

// ── L'écran Support et usages ────────────────────────────────────────────

export type EtatSupport = {
  adoption: AdoptionFonction[];
  agents: { actifs: number; total: number };
  saisie: SaisieUnique;
  campagnes: CampagneVue[];
  cibleSus: number;
  audience: { lignes: LigneAudience[]; parEspace: Record<EspaceAudience, number>; chargements: number; lents: number };
  demandes: DemandeVue[];
  registre: Traitement[];
  reglage: ReglageSupport & { enregistre: boolean };
};

export async function etatSupport(sql: Sql, compte: Compte, jour: string): Promise<EtatSupport> {
  if (!peutGererSupport(compte)) throw new Introuvable();
  const fuseau = fuseauDe(compte);
  const depuis = new Date(`${jour}T00:00:00Z`);
  depuis.setUTCDate(depuis.getUTCDate() - 29);
  const debut30 = depuis.toISOString().slice(0, 10);
  const [ad, [agents], saisie, campagnes, audience, demandes, reg, reglage] = await Promise.all([
    adoption(sql, jour, fuseau),
    sql<{ actifs: number; total: number }[]>`
      select count(*) filter (where derniere_connexion_le >= now() - interval '30 days')::int as actifs, count(*)::int as total
      from compte where espace = 'agents' and actif`,
    saisieUnique(sql),
    sql<LigneCampagne[]>`
      select id, titre, ouverte_le::text, fermee_le::text, reponses, somme_scores::text, sommes_items, repartition
      from campagne_satisfaction order by ouverte_le desc limit 12`,
    sql<LigneAudience[]>`
      select espace, gabarit, sum(vues)::int as vues, sum(chargements)::int as chargements, sum(lents)::int as lents
      from mesure_audience where jour >= ${debut30} and jour <= ${jour}
      group by espace, gabarit order by vues desc, gabarit`,
    demandesSupport(sql, compte),
    registre(sql),
    lireReglageSupport(sql),
  ]);
  const parEspace: Record<EspaceAudience, number> = { agents: 0, usagers: 0, public: 0 };
  let chargements = 0;
  let lents = 0;
  for (const l of audience) {
    parEspace[l.espace] += l.vues;
    chargements += l.chargements;
    lents += l.lents;
  }
  return {
    adoption: ad,
    agents: agents ?? { actifs: 0, total: 0 },
    saisie,
    campagnes: campagnes.map((c) => campagneVue(c, jour)),
    cibleSus: CIBLE_SUS,
    audience: { lignes: audience, parEspace, chargements, lents },
    demandes,
    registre: reg,
    reglage,
  };
}
