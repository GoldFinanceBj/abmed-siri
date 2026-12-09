import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, peutAgirSurEtape, peutAttribuer, peutEcrireSurDossier, peutLireDossier, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { verifierJournal } from "@/lib/journal";
import { attribuer, franchir, ouvrirDossier, publierCircuit } from "@/modules/circuits/moteur";
import { ecrireMessage } from "@/modules/dossiers/echanges";
import { chargerFiche, ficheLisible, journalDuDossier, messagesDuDossier, porteursDuRole, suitePrevue } from "@/modules/dossiers/fiche";
import { dossiersVisibles } from "@/modules/dossiers/liste";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_ESSAI } from "@/tests/donnees-essai";

// La fiche d'un dossier : qui la voit (et la liste dit la même chose), qui
// attribue l'étape, qui écrit au demandeur ; messages immuables, journal intact.

describe("suite prévue d'un circuit", () => {
  it("suit la première issue jusqu'à une fin, sans boucler", () => {
    expect(suitePrevue(CIRCUIT_ESSAI, "recevabilite").map((e) => e.code)).toEqual(["decision", "accorde"]);
    // Depuis les compléments, la première issue ramène à la recevabilité (non vue), puis à la décision.
    expect(suitePrevue(CIRCUIT_ESSAI, "complements").map((e) => e.code)).toEqual(["recevabilite", "decision", "accorde"]);
  });
});

const d = ESSAI_PG_URL ? describe : describe.skip;
const JOUR = "2027-01-05";

d("fiche dossier (base réelle)", () => {
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  let dossierId = "";
  let numero = "";

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_dossiers");
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'ev1@essai.invalid', 'Un', 'Évaluateur'),
        ('agents', 'ev2@essai.invalid', 'Deux', 'Évaluateur'),
        ('agents', 'chef@essai.invalid', 'Chef', 'Service'),
        ('agents', 'sig@essai.invalid', 'Signataire', 'Essai'),
        ('agents', 'pilote@essai.invalid', 'Pilote', 'Essai'),
        ('agents', 'inspecteur@essai.invalid', 'Inspecteur', 'Essai'),
        ('usagers', 'demandeur@essai.invalid', 'Demandeur', 'Essai'),
        ('usagers', 'autre@essai.invalid', 'Autre', 'Usager')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('evaluateur', 'Évaluateur', 'agent', 'agents'),
        ('chef_service', 'Chef de service', 'agent', 'agents'),
        ('signataire', 'Signataire', 'signataire', 'agents'),
        ('pilotage', 'Pilotage', 'agent', 'agents'),
        ('inspecteur', 'Inspecteur', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values (${r.chef_service!}, 'dossiers.attribuer'), (${r.pilotage!}, 'dossiers.lire_tous')`;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.ev1!}, ${r.evaluateur!}, '2026-01-01'), (${id.ev2!}, ${r.evaluateur!}, '2026-01-01'),
      (${id.chef!}, ${r.chef_service!}, '2026-01-01'), (${id.sig!}, ${r.signataire!}, '2026-01-01'),
      (${id.pilote!}, ${r.pilotage!}, '2026-01-01'), (${id.inspecteur!}, ${r.inspecteur!}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;
    await publierCircuit(sql, { code: "essai", fonction: "rs", libelle: "Circuit d'essai", definition: CIRCUIT_ESSAI, compteId: null });
    const o = await ouvrirDossier(sql, { circuitCode: "essai", objet: "Produit fictif", demandeurId: id.demandeur!, dateDepot: "2027-01-04", compteId: id.ev1! });
    dossierId = o.id;
    numero = o.numero;
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("montre le dossier aux seuls intervenants, et la liste dit la même chose", async () => {
    const f = (await chargerFiche(sql, numero))!;
    expect(f.ouverte?.etape.code).toBe("recevabilite");
    expect(f.suite.map((e) => e.code)).toEqual(["decision", "accorde"]);
    expect([...f.portee.rolesCircuit].sort()).toEqual(["chef_service", "evaluateur", "signataire"]);
    const attendu: Record<string, boolean> = {
      ev1: true, ev2: true, chef: true, sig: true, pilote: true, inspecteur: false, demandeur: true, autre: false,
    };
    for (const [k, voit] of Object.entries(attendu)) {
      expect(peutLireDossier(c[k]!, f.portee), k).toBe(voit);
      expect(!!(await ficheLisible(sql, c[k]!, numero)), k).toBe(voit);
      if (c[k]!.espace === "agents") {
        const l = await dossiersVisibles(sql, c[k]!, "en_cours");
        expect(l.some((x) => x.numero === numero), `liste ${k}`).toBe(voit);
      }
    }
    // Le pilote lit, mais n'écrit pas au demandeur ; l'autre usager n'écrit pas.
    expect(peutEcrireSurDossier(c.pilote!, f.portee)).toBe(false);
    expect(peutEcrireSurDossier(c.ev2!, f.portee)).toBe(true);
    expect(peutEcrireSurDossier(c.demandeur!, f.portee)).toBe(true);
    expect(peutEcrireSurDossier(c.autre!, f.portee)).toBe(false);
  });

  it("attribue l'étape : le chef à un agent du rôle, un agent la prend ou la rend", async () => {
    const auto = (k: string, a: string | null) => ({ etape, ouverte }: Parameters<Parameters<typeof attribuer>[1]["autoriser"]>[0]) =>
      peutAttribuer(c[k]!, etape, ouverte, a);
    // Le chef n'attribue pas à qui ne tient pas le rôle.
    await expect(
      attribuer(sql, { dossierId, a: id.sig!, compteId: id.chef!, jour: JOUR, autoriser: auto("chef", id.sig!) }),
    ).rejects.toThrow(/ne tient pas le rôle/);
    await attribuer(sql, { dossierId, a: id.ev2!, compteId: id.chef!, jour: JOUR, etapeLue: "recevabilite", autoriser: auto("chef", id.ev2!) });
    let f = (await chargerFiche(sql, numero))!;
    expect(f.ouverte?.ligne.attribueA).toBe(id.ev2);
    expect(f.portee.intervenants.has(id.ev2!)).toBe(true);
    // ev1 ne peut ni prendre une étape attribuée à un autre, ni agir dessus.
    await expect(attribuer(sql, { dossierId, a: id.ev1!, compteId: id.ev1!, jour: JOUR, autoriser: auto("ev1", id.ev1!) })).rejects.toThrow(/Introuvable/);
    expect(peutAgirSurEtape(c.ev1!, { demandeur_id: f.demandeurId }, f.ouverte!.etape, {
      id: f.ouverte!.ligne.id, etape_code: "recevabilite", role_code: "evaluateur", acteur: "agence", attribue_a: id.ev2!, date_entree: "2027-01-04",
    })).toBe(false);
    // ev2 rend l'étape ; ev1 la prend.
    await attribuer(sql, { dossierId, a: null, compteId: id.ev2!, jour: JOUR, autoriser: auto("ev2", null) });
    await attribuer(sql, { dossierId, a: id.ev1!, compteId: id.ev1!, jour: JOUR, autoriser: auto("ev1", id.ev1!) });
    f = (await chargerFiche(sql, numero))!;
    expect(f.ouverte?.ligne.attribueNom).toBe("Évaluateur Un");
    const notifs = await sql`select compte_id, type from notification where dossier_id = ${dossierId} order by cree_le`;
    expect(notifs.map((x) => x.compte_id)).toEqual([id.ev2]); // seul l'agent désigné par un autre est prévenu
    expect((await porteursDuRole(sql, "evaluateur", JOUR)).map((x) => x.nom)).toEqual(["Évaluateur Deux", "Évaluateur Un"]);
    // Une étape d'un dossier franchi ne s'attribue plus avec un écran périmé.
    await franchir(sql, {
      dossierId, action: "demander", motif: "Pièce 3.2 manquante", compteId: id.ev1!, jour: JOUR, etapeLue: "recevabilite",
      autoriser: ({ dossier, etape, ouverte }) => peutAgirSurEtape(c.ev1!, dossier, etape, ouverte),
    });
    await expect(
      attribuer(sql, { dossierId, a: id.ev2!, compteId: id.chef!, jour: JOUR, etapeLue: "recevabilite", autoriser: auto("chef", id.ev2!) }),
    ).rejects.toThrow(/Introuvable|changé d'étape/);
  });

  it("échange avec le demandeur : prévient l'autre partie sans le texte, garde le message", async () => {
    const f = (await chargerFiche(sql, numero))!;
    expect(f.ouverte?.etape.acteur).toBe("demandeur");
    await ecrireMessage(sql, { fiche: f, compte: c.ev1!, texte: "Merci de déposer la pièce 3.2.", jour: JOUR });
    await ecrireMessage(sql, { fiche: f, compte: c.demandeur!, texte: "Pièce déposée ce jour.", jour: JOUR });
    await expect(ecrireMessage(sql, { fiche: f, compte: c.pilote!, texte: "Bonjour", jour: JOUR })).rejects.toThrow(/Introuvable/);
    await expect(ecrireMessage(sql, { fiche: f, compte: c.ev1!, texte: "   ", jour: JOUR })).rejects.toThrow(/Écrire le message/);
    const m = await messagesDuDossier(sql, dossierId);
    expect(m.map((x) => [x.auteur, x.texte])).toEqual([
      ["Évaluateur Un", "Merci de déposer la pièce 3.2."],
      ["Essai Demandeur", "Pièce déposée ce jour."],
    ]);
    const notifs = await sql<{ compte_id: string; titre: string }[]>`
      select compte_id, titre from notification where dossier_id = ${dossierId} and type = 'message' order by cree_le`;
    // Le demandeur est prévenu du message de l'agence ; l'étape (du demandeur) n'est attribuée à personne,
    // le dernier agent intervenu (ev1) est prévenu du message du demandeur.
    expect(notifs.map((x) => x.compte_id)).toEqual([id.demandeur, id.ev1]);
    expect(notifs.every((x) => !x.titre.includes("3.2"))).toBe(true);
    await expect(sql`update message_dossier set texte = 'retouché'`).rejects.toThrow(/ne se modifie/);
    await expect(sql`delete from message_dossier`).rejects.toThrow(/ne se modifie/);
    const j = await journalDuDossier(sql, dossierId);
    expect(j.map((x) => x.action).slice(0, 2)).toEqual(["message", "message"]);
    expect(JSON.stringify(j)).not.toContain("3.2.");
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
