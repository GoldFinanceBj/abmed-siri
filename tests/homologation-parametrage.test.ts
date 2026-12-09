import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "@/lib/base";
import { verifierJournal } from "@/lib/journal";
import { publierCircuit } from "@/modules/circuits/moteur";
import { PARAMETRE_EXEMPLE } from "@/modules/homologation/exemple";
import {
  abandonnerBrouillon,
  controlerBrouillon,
  enregistrerBrouillon,
  etatParametrage,
  ouvrirBrouillon,
  parametreEnVigueur,
  parametreVersion,
  publierBrouillon,
} from "@/modules/homologation/parametrage";
import {
  controlerParametre,
  criteresPrix,
  dureeEnClair,
  montantEnClair,
  penaliteDe,
  rubriquesModifiees,
  sessionDe,
  type Parametre,
} from "@/modules/homologation/regles";
import type { Auteur } from "@/modules/referentiels/saisie";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Réglages de l'homologation : types de demande, pièces, redevances, voies,
// avis, délais, pénalités, prix et sessions se règlent ; rien n'est tranché
// dans le code. La version publiée ne change plus.

const copie = (): Parametre => structuredClone(PARAMETRE_EXEMPLE);

describe("règles de l'homologation", () => {
  it("l'exemple est valide", () => {
    const r = controlerParametre(PARAMETRE_EXEMPLE);
    expect(r.ok ? [] : r.erreurs).toEqual([]);
  });

  it("refuse un réglage incohérent, avec une phrase qui dit quoi corriger", () => {
    const p = copie();
    p.types[1]!.code = "amm";
    p.types[0]!.avis = ["rejete", "inconnu"];
    p.types[2]!.delivre = { libelle: "Autorisation", sigle: "AUT", validite_mois: 12, renouvelable: true };
    p.types[4]!.delivre = null;
    p.types[0]!.pieces.push({ code: "lettre", libelle: "Autre lettre", obligatoire: false, aide: "" });
    p.types[0]!.champs.push({ code: "pays", libelle: "Pays", nature: "liste", liste: null, obligatoire: false, aide: "" });
    p.avis[1]!.reponse = null;
    p.avis[3]!.motif = false;
    p.penalites.plafond = 10;
    p.sessions_depot.push({ libelle: "Session doublon", du: "2027-01-20", au: "2027-02-10" });
    p.alertes_expiration = [90, 90];
    const r = controlerParametre(p);
    expect(r.ok).toBe(false);
    expect(r.ok ? [] : r.erreurs).toEqual([
      "Type de demande « amm » en double.",
      "Avis « Accepté avec réserve » : indiquer le délai de réponse du demandeur.",
      "Avis « Rejeté » : seul un avis favorable peut se passer de motif.",
      "Type « Autorisation de mise sur le marché » : pièce « lettre » en double.",
      "Type « Autorisation de mise sur le marché » : avis « inconnu » inconnu.",
      "Type « Autorisation de mise sur le marché » : au moins un avis favorable possible.",
      "Type « Autorisation de mise sur le marché », champ « Pays » : une liste se choisit pour un choix, et pour lui seul.",
      "Type « Variation d'AMM » : une variation ne délivre pas d'autorisation.",
      "Type « Autorisation d'utilisation d'urgence » : indiquer l'autorisation délivrée et sa validité.",
      "Pénalités : le plafond est inférieur à la pénalité d'un mois.",
      "Alertes d'expiration : 90 jours cité deux fois.",
      "Sessions « Session de janvier 2027 » et « Session doublon » : elles se chevauchent.",
    ]);
    // La forme d'abord : un sigle en minuscules est refusé avec son chemin.
    const q = copie();
    q.types[0]!.delivre!.sigle = "amm";
    const s = controlerParametre(q);
    expect(s.ok ? [] : s.erreurs).toEqual(["types.0.delivre.sigle : Sigle : majuscules, chiffres et tiret (12 caractères au plus)."]);
  });

  it("calcule les pénalités de retard de renouvellement au barème, plafonnées", () => {
    const p = PARAMETRE_EXEMPLE;
    expect(penaliteDe(p, "2026-06-30", "2026-06-30")).toEqual({ mois: 0, montant: 0 });
    expect(penaliteDe(p, "2026-06-30", "2026-07-01")).toEqual({ mois: 1, montant: 50_000 });
    expect(penaliteDe(p, "2026-06-30", "2026-09-15")).toEqual({ mois: 3, montant: 150_000 });
    expect(penaliteDe(p, "2026-01-15", "2027-03-01")).toEqual({ mois: 14, montant: 500_000 });
    const sansPlafond = { penalites: { ...p.penalites, plafond: null } };
    expect(penaliteDe(sansPlafond, "2026-01-15", "2027-03-01").montant).toBe(700_000);
  });

  it("pré-calcule les critères de la règle des prix", () => {
    const p = PARAMETRE_EXEMPLE;
    expect(criteresPrix(p, { actuel: 2380, demande: 2600, enregistre_le: "2019-05-02", jour: "2026-12-09" })).toEqual({
      variation_pct: 9.2,
      baisse: false,
      hausse_dans_le_plafond: true,
      anciennete_ans: 7,
      anciennete_suffisante: true,
    });
    expect(criteresPrix(p, { actuel: 2000, demande: 2400, enregistre_le: "2022-12-10", jour: "2026-12-09" })).toMatchObject({
      variation_pct: 20,
      hausse_dans_le_plafond: false,
      anciennete_ans: 3,
      anciennete_suffisante: false,
    });
    expect(criteresPrix(p, { actuel: 2000, demande: 1800, enregistre_le: "2026-01-01", jour: "2026-12-09" })).toMatchObject({ baisse: true, hausse_dans_le_plafond: true });
  });

  it("dit si une session de dépôt est ouverte, sinon la prochaine", () => {
    const p = PARAMETRE_EXEMPLE;
    expect(sessionDe(p, "2026-12-09")).toEqual({ ouverte: null, prochaine: p.sessions_depot[0] });
    expect(sessionDe(p, "2027-01-29").ouverte?.libelle).toBe("Session de janvier 2027");
    expect(sessionDe(p, "2027-01-30")).toEqual({ ouverte: null, prochaine: p.sessions_depot[1] });
    expect(sessionDe(p, "2027-11-01")).toEqual({ ouverte: null, prochaine: null });
  });

  it("écrit durées et montants en clair", () => {
    expect(dureeEnClair({ valeur: 10, unite: "jours_ouvres" })).toBe("10 jours ouvrés");
    expect(dureeEnClair({ valeur: 1, unite: "jours_ouvres" })).toBe("1 jour ouvré");
    expect(dureeEnClair({ valeur: 1, unite: "mois" })).toBe("1 mois");
    expect(dureeEnClair({ valeur: 72, unite: "heures" })).toBe("72 heures");
    expect(montantEnClair(1_000_000)).toBe("1 000 000 FCFA");
  });

  it("dit ce qui change d'une version à l'autre", () => {
    const a = copie();
    const b = copie();
    expect(rubriquesModifiees(null, a)).toEqual(["Première version"]);
    expect(rubriquesModifiees(a, b)).toEqual([]);
    b.types[0]!.redevance = 1_200_000;
    b.types.splice(3, 1);
    b.voies[0]!.evaluation = { valeur: 10, unite: "jours_ouvres" };
    b.passages_max = 2;
    expect(rubriquesModifiees(a, b)).toEqual([
      "Type « Autorisation de mise sur le marché »",
      "Type « Variation du prix grossiste hors taxe » retiré",
      "Voies d'instruction",
      "Passages",
    ]);
  });
});

describe.skipIf(!ESSAI_PG_URL)("réglages de l'homologation en base", () => {
  let sql: Sql;
  let qui: Auteur;

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_homologation_param");
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('agents', 'homologation@essai.invalid', 'Paramétreur', 'Une') returning id`;
    qui = { compteId: c!.id, adresseIp: "192.0.2.10" };
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("part de l'exemple, contrôle les circuits cités, puis publie", async () => {
    expect(await parametreEnVigueur(sql)).toBeNull();
    expect(await ouvrirBrouillon(sql, qui)).toBe(1);
    expect(await ouvrirBrouillon(sql, qui)).toBe(1);
    const e = await etatParametrage(sql);
    expect(e.enVigueur).toBeNull();

    // L'exemple n'a aucun circuit : publiable, mais aucun dépôt possible, et on le dit.
    const c1 = await controlerBrouillon(sql, e.brouillon!.contenu);
    expect(c1.erreurs).toEqual([]);
    expect(c1.avertissements).toContain("Type « Autorisation de mise sur le marché » : aucun circuit ; ces demandes ne pourront pas être déposées.");

    // Un circuit inconnu, ou d'une autre fonction, est refusé.
    await publierCircuit(sql, {
      code: "essai-ri",
      fonction: "ri",
      libelle: "Circuit d'inspection",
      compteId: qui.compteId,
      definition: { initiale: "visite", etapes: [{ code: "visite", libelle: "Étape", role: "agent" }, { code: "fin", libelle: "Fin", finale: true, acteur: "systeme" }], transitions: [{ de: "visite", vers: "fin", action: "finir", libelle: "Finir" }] },
    });
    const p = copie();
    p.types[0]!.circuit = "inconnu";
    p.types[1]!.circuit = "essai-ri";
    p.types[2]!.champs.push({ code: "pays", libelle: "Pays", nature: "liste", liste: "liste_absente", obligatoire: false, aide: "" });
    await enregistrerBrouillon(sql, 1, p);
    const c2 = await controlerBrouillon(sql, p);
    expect(c2.erreurs).toEqual([
      "Type « Autorisation de mise sur le marché » : circuit « inconnu » inconnu (Paramétrage → Circuits).",
      "Type « Renouvellement d'AMM » : le circuit « essai-ri » n'est pas un circuit de l'homologation.",
      "Type « Variation d'AMM », champ « Pays » : liste « liste_absente » vide ou inconnue (Paramétrage → Nomenclatures).",
    ]);
    await expect(publierBrouillon(sql, qui, 1)).rejects.toThrow("Publication refusée : 3 point(s) à corriger");

    await publierCircuit(sql, {
      code: "homologation-amm",
      fonction: "rs",
      libelle: "Homologation : AMM",
      compteId: qui.compteId,
      definition: { initiale: "completude", etapes: [{ code: "completude", libelle: "Examen de complétude", role: "collaborateur" }, { code: "fin", libelle: "Fin", finale: true, acteur: "systeme" }], transitions: [{ de: "completude", vers: "fin", action: "finir", libelle: "Finir" }] },
    });
    p.types[0]!.circuit = "homologation-amm";
    p.types[1]!.circuit = null;
    p.types[2]!.champs.pop();
    await enregistrerBrouillon(sql, 1, p);
    expect(await publierBrouillon(sql, qui, 1)).toBe(1);
    const v = await parametreEnVigueur(sql);
    expect(v?.numero).toBe(1);
    expect(v?.parametre.types[0]).toMatchObject({ code: "amm", circuit: "homologation-amm", redevance: 1_000_000 });
    expect((await parametreVersion(sql, v!.id))?.numero).toBe(1);
  });

  it("une version publiée ne se modifie ni ne s'efface ; un nouveau brouillon la remplace", async () => {
    await expect(sql`update parametre_homologation set contenu = '{}'::jsonb where numero = 1`).rejects.toThrow("ne se modifie pas");
    await expect(sql`delete from parametre_homologation where numero = 1`).rejects.toThrow("ne s'efface pas");
    // Refusé : par le trigger, ou d'abord par Postgres, les demandes s'y rapportant (0025).
    await expect(sql`truncate parametre_homologation`).rejects.toThrow(/ne s'effacent pas|cannot truncate a table referenced in a foreign key/);

    expect(await ouvrirBrouillon(sql, qui)).toBe(2);
    const p = (await etatParametrage(sql)).brouillon!.contenu as Parametre;
    p.types[0]!.redevance = 1_200_000;
    p.sessions_depot = [];
    await enregistrerBrouillon(sql, 2, p);
    await abandonnerBrouillon(sql, qui, 2);
    expect((await parametreEnVigueur(sql))?.numero).toBe(1);

    expect(await ouvrirBrouillon(sql, qui)).toBe(2);
    await enregistrerBrouillon(sql, 2, p);
    expect(await publierBrouillon(sql, qui, 2)).toBe(2);
    const f = await etatParametrage(sql);
    expect(f.historique.map((x) => [x.numero, x.statut])).toEqual([
      [2, "publiee"],
      [1, "retiree"],
    ]);
    // La version 1 reste lisible : les demandes déposées sous elle la gardent.
    const [v1] = await sql<{ id: string }[]>`select id from parametre_homologation where numero = 1`;
    expect((await parametreVersion(sql, v1!.id))?.parametre.types[0]!.redevance).toBe(1_000_000);

    const j = await sql<{ details: Record<string, unknown> }[]>`
      select details from evenement where action = 'parametrage' and entite = 'homologation' order by id`;
    expect(j.map((x) => x.details.operation)).toEqual(["brouillon", "publication", "brouillon", "abandon_brouillon", "brouillon", "publication"]);
    expect(j.at(-1)!.details).toMatchObject({ version: 2, remplace: 1, rubriques: ["Type « Autorisation de mise sur le marché »", "Sessions de dépôt"] });
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
