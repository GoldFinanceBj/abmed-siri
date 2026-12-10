import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "@/lib/base";
import { journaliser, verifierJournal } from "@/lib/journal";
import { franchir, ouvrirDossier, publierCircuit, traiterEcheancier } from "@/modules/circuits/moteur";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_ESSAI } from "@/tests/donnees-essai";

// Critère de sortie du lot 1 (en partie) : un circuit factice traverse dépôt →
// décision, avec compléments (horloge arrêtée), relance, dépassement et
// escalade ; le journal reste intact. Base réelle, recréée pour ce fichier.

const d = ESSAI_PG_URL ? describe : describe.skip;

d("moteur de circuits (base réelle)", () => {
  let sql: Sql;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_moteur");
    await sql`insert into calendrier_ferie (jour, libelle) values ('2027-01-01', 'Jour de l''an (essai)'), ('2027-01-10', 'Férié fictif')`;
    const [ev, chef, sig] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom) values
        ('agents', 'evaluateur@essai.invalid', 'Évaluateur Essai'),
        ('agents', 'chef@essai.invalid', 'Chef Essai'),
        ('agents', 'signataire@essai.invalid', 'Signataire Essai')
      returning id`;
    const [sup] = await sql<{ id: string }[]>`insert into compte (espace, courriel, nom) values ('agents', 'suppleant@essai.invalid', 'Suppléant Essai') returning id`;
    Object.assign(ids, { ev: ev!.id, chef: chef!.id, sig: sig!.id, sup: sup!.id });
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('evaluateur', 'Évaluateur', 'agent', 'agents'),
        ('chef_service', 'Chef de service', 'agent', 'agents'),
        ('signataire', 'Signataire', 'signataire', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${ids.ev!}, ${r.evaluateur!}, '2026-01-01'), (${ids.chef!}, ${r.chef_service!}, '2026-01-01'), (${ids.sig!}, ${r.signataire!}, '2026-01-01')`;
    await sql`insert into suppleance (titulaire_id, suppleant_id, debut, fin) values (${ids.ev!}, ${ids.sup!}, '2027-01-01', '2027-01-31')`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("publie un circuit, refuse un circuit incohérent", async () => {
    const v1 = await publierCircuit(sql, { code: "essai", fonction: "rs", libelle: "Circuit d'essai", definition: CIRCUIT_ESSAI, compteId: null });
    expect(v1.numero).toBe(1);
    const v2 = await publierCircuit(sql, { code: "essai", fonction: "rs", libelle: "Circuit d'essai", definition: CIRCUIT_ESSAI, compteId: null });
    expect(v2.numero).toBe(2);
    const statuts = await sql`select numero, statut from circuit_version order by numero`;
    expect(statuts.map((x) => x.statut)).toEqual(["retiree", "publiee"]);
    await expect(
      publierCircuit(sql, { code: "essai", fonction: "rs", libelle: "x", definition: { ...CIRCUIT_ESSAI, initiale: "inconnue" }, compteId: null }),
    ).rejects.toThrow(/Circuit refusé/);
    // Une version publiée ne se réécrit pas, même avec la clé du serveur.
    await expect(sql`update circuit_version set definition = '{}' where numero = 2`).rejects.toThrow(/ne se modifie pas/);
  });

  it("ouvre un dossier, le fait circuler, arrête l'horloge pendant les compléments", async () => {
    const { id, numero } = await ouvrirDossier(sql, { circuitCode: "essai", objet: "Produit fictif 500 mg", dateDepot: "2027-01-04", compteId: ids.ev! });
    expect(numero).toBe("RS-2027-00001");
    ids.dossier = id;
    let [dos] = await sql`select etape_code, echeance_globale::text as eg from dossier where id = ${id}`;
    expect(dos).toMatchObject({ etape_code: "recevabilite", eg: "2027-02-01" }); // 20 jours ouvrés après le 04/01

    const autoriserEvaluateur = ({ etape }: { etape: { role?: string } }) => etape.role === "evaluateur";
    await expect(
      franchir(sql, { dossierId: id, action: "demander", compteId: ids.ev!, jour: "2027-01-05", autoriser: autoriserEvaluateur }),
    ).rejects.toThrow(/Indiquer le motif/);
    await expect(
      franchir(sql, { dossierId: id, action: "accorder", compteId: ids.ev!, jour: "2027-01-05", autoriser: autoriserEvaluateur }),
    ).rejects.toThrow(/pas possible à cette étape/);
    // Sans le droit : rien n'existe.
    await expect(
      franchir(sql, { dossierId: id, action: "recevable", compteId: ids.chef!, jour: "2027-01-05", autoriser: () => false }),
    ).rejects.toThrow(/Introuvable/);

    await franchir(sql, { dossierId: id, action: "demander", motif: "Pièce 3.2 manquante", compteId: ids.ev!, jour: "2027-01-05", autoriser: autoriserEvaluateur });
    // Le demandeur répond 6 jours ouvrés plus tard (le 13/01) : le délai global s'allonge de 6.
    await franchir(sql, { dossierId: id, action: "repondre", compteId: null, jour: "2027-01-13", autoriser: ({ etape }) => etape.acteur === "demandeur" });
    [dos] = await sql`select etape_code, jours_arret, echeance_globale::text as eg from dossier where id = ${id}`;
    expect(dos).toMatchObject({ etape_code: "recevabilite", jours_arret: 6, eg: "2027-02-09" });

    // Un écran resté ouvert sur une étape dépassée ne peut plus agir.
    await expect(
      franchir(sql, { dossierId: id, action: "recevable", etapeLue: "complements", compteId: ids.ev!, jour: "2027-01-13", autoriser: autoriserEvaluateur }),
    ).rejects.toThrow(/changé d'étape/);
  });

  it("relance, signale le dépassement puis escalade ; une tâche d'étape franchie est sans objet", async () => {
    // Recevabilité rouverte le 13/01 : échéance 20/01, relance le 18/01, dépassement le 21/01, escalade le 22/01.
    const taches = await sql`
      select type, du_le::text as du, resultat from tache_planifiee t
      join etape_dossier e on e.id = t.etape_dossier_id
      where e.dossier_id = ${ids.dossier!} and e.sortie_le is null order by du_le`;
    expect(taches.map((t) => [t.type, t.du])).toEqual([
      ["relance", "2027-01-18"],
      ["depassement", "2027-01-21"],
      ["escalade", "2027-01-22"],
    ]);
    // Les tâches de la première recevabilité, franchie le 05/01, sont devenues sans objet en la quittant.
    const closes = await sql`
      select t.resultat from tache_planifiee t join etape_dossier e on e.id = t.etape_dossier_id
      where e.dossier_id = ${ids.dossier!} and e.sortie_le is not null`;
    expect(closes.length).toBe(4); // trois de la recevabilité, un des compléments
    expect(closes.every((t) => t.resultat === "sans_objet")).toBe(true);
    const r1 = await traiterEcheancier(sql, "2027-01-18");
    expect(r1).toEqual({ faites: 1, sansObjet: 0 });
    const r2 = await traiterEcheancier(sql, "2027-01-22");
    expect(r2.faites).toBe(2);
    // Rejouer le même jour ne refait rien.
    expect((await traiterEcheancier(sql, "2027-01-22")).faites).toBe(0);
    const notes = await sql`select c.courriel, n.type from notification n join compte c on c.id = n.compte_id order by n.cree_le, c.courriel`;
    // Relance et dépassement : l'évaluateur et son suppléant ; escalade : le chef de service.
    expect(notes.map((n) => `${n.type}:${n.courriel}`).sort()).toEqual([
      "depassement:evaluateur@essai.invalid",
      "depassement:suppleant@essai.invalid",
      "escalade:chef@essai.invalid",
      "relance:evaluateur@essai.invalid",
      "relance:suppleant@essai.invalid",
    ]);
  });

  it("mène le dossier à la décision ; une étape franchie ne se réécrit pas", async () => {
    await franchir(sql, { dossierId: ids.dossier!, action: "recevable", compteId: ids.ev!, jour: "2027-01-25", autoriser: () => true });
    await expect(
      franchir(sql, { dossierId: ids.dossier!, action: "accorder", motif: "inutile", compteId: ids.sig!, jour: "2027-01-26", autoriser: () => true }),
    ).rejects.toThrow(/ne prend pas de motif/);
    const r = await franchir(sql, { dossierId: ids.dossier!, action: "accorder", compteId: ids.sig!, jour: "2027-01-26", autoriser: () => true });
    expect(r).toEqual({ etape: "accorde", statut: "clos", documents: [] });
    await expect(
      franchir(sql, { dossierId: ids.dossier!, action: "accorder", compteId: ids.sig!, jour: "2027-01-26", autoriser: () => true }),
    ).rejects.toThrow(/Introuvable/);
    const etapes = await sql`select etape_code, action from etape_dossier where dossier_id = ${ids.dossier!} order by entree_le, date_entree`;
    expect(etapes.map((e) => `${e.etape_code}:${e.action}`)).toEqual([
      "recevabilite:demander",
      "complements:repondre",
      "recevabilite:recevable",
      "decision:accorder",
      "accorde:fin",
    ]);
    await expect(sql`update etape_dossier set motif = 'réécrit' where dossier_id = ${ids.dossier!}`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`delete from etape_dossier where dossier_id = ${ids.dossier!}`).rejects.toThrow(/ne s'efface pas/);
  });

  it("garde un journal intact, et décèle une retouche", async () => {
    await journaliser(sql, { action: "export", details: { essai: true } });
    expect(await verifierJournal(sql)).toEqual([]);
    const n = await sql`select count(*)::int as n from evenement`;
    expect(n[0]!.n).toBeGreaterThan(8);
    await expect(sql`delete from evenement`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`truncate evenement cascade`).rejects.toThrow(/ne s'efface pas/);
    // Purge des adresses IP : seule retouche permise, hors empreinte.
    await sql`update evenement set adresse_ip = null`;
    expect(await verifierJournal(sql)).toEqual([]);
    // Retouche forcée (déclencheur levé par le propriétaire) : la chaîne la montre.
    await sql.begin(async (tx) => {
      await tx`alter table evenement disable trigger evenement_immuable`;
      await tx`update evenement set details = '{"retouche": true}' where id = 3`;
      await tx`alter table evenement enable trigger evenement_immuable`;
    });
    expect(await verifierJournal(sql)).toEqual([{ evenementId: "3", anomalie: "contenu modifié" }]);
  });
});
