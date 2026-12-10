import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, peutSignerOrdreMission, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { aujourdhui } from "@/lib/format";
import { verifierJournal } from "@/lib/journal";
import { ajouterJours } from "@/modules/circuits/jours-ouvres";
import { publierCircuit } from "@/modules/circuits/moteur";
import { publierModele } from "@/modules/documents/documents";
import { PARAMETRE_EXEMPLE } from "@/modules/inspection/exemple";
import { ficheMission, preparation, programmerMission, validerMission } from "@/modules/inspection/missions";
import { genererOrdreMission, MODELE_ORDRE, ordreCourant, ordresDeMission, retirerOrdreMission, signerOrdreMission, type ContexteOrdre } from "@/modules/inspection/ordre-mission";
import { aSignerParapheur, parapheur } from "@/modules/inspection/parapheur";
import type { Parametre } from "@/modules/inspection/regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_MISSION_ESSAI } from "@/tests/donnees-essai";

// Ordre de mission (migration 0019) sur une base réelle : généré par
// l'équipe une fois la mission validée, au parapheur du directeur général,
// retiré avant signature (PDF annulé) puis généré de nouveau, signé ; le
// point de préparation est fait, l'équipe avisée ; immuabilité et journal.

describe.skipIf(!ESSAI_PG_URL)("ordre de mission (base réelle)", () => {
  const JOUR_PROG = "2026-12-09";
  const FUSEAU = "Africa/Porto-Novo";
  // La signature se date entre la génération (horloge réelle) et aujourd'hui.
  const AUJ = aujourdhui(new Date(), FUSEAU);
  const P: Parametre = structuredClone(PARAMETRE_EXEMPLE);
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  const etabs: string[] = [];
  let ref = "";
  let missionId = "";
  const ctx = (k: string, jour = AUJ): ContexteOrdre => ({ sql, compte: c[k]!, jour, fuseau: FUSEAU, adresseIp: "192.0.2.61", pays: "bj", origine: "https://siri.essai.invalid" });

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_inspection_ordre");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('inspecteur', 'Inspecteur', 'agent', 'agents'), ('directeur_inspection', 'Directeur de l''inspection', 'agent', 'agents'),
        ('directeur_general', 'Directeur général', 'signataire', 'agents'), ('comptable', 'Comptable', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.inspecteur!}, 'inspection.programmer'), (${r.inspecteur!}, 'inspection.inspecter'),
      (${r.directeur_inspection!}, 'inspection.valider'), (${r.directeur_general!}, 'inspection.signer'), (${r.comptable!}, 'dossiers.lire')`;
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'koffi@essai.invalid', 'Dossou', 'Koffi'), ('agents', 'awa@essai.invalid', 'Tossou', 'Awa'),
        ('agents', 'herve@essai.invalid', 'Agossou', 'Hervé'), ('agents', 'dg@essai.invalid', 'Houngbo', 'Marie'),
        ('agents', 'paul@essai.invalid', 'Zinsou', 'Paul')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.koffi!}, ${r.inspecteur!}, '2026-01-01'), (${id.awa!}, ${r.inspecteur!}, '2026-01-01'),
      (${id.herve!}, ${r.directeur_inspection!}, '2026-01-01'), (${id.dg!}, ${r.directeur_general!}, '2026-01-01'),
      (${id.paul!}, ${r.comptable!}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, AUJ))!;
    const e = await sql<{ id: string }[]>`
      insert into etablissement (nom, categorie, adresse, commune) values
        ('Dépôt Fictif de Kandi', 'OFFICINE', 'Quartier fictif', 'Kandi'), ('Pharmacie Fictive du Marché', 'OFFICINE', null, 'Malanville')
      returning id`;
    etabs.push(...e.map((x) => x.id));
    await publierCircuit(sql, { code: "inspection", fonction: "ri", libelle: "Mission d'inspection", definition: CIRCUIT_MISSION_ESSAI, compteId: null });
    await sql`insert into parametre_inspection (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(P)}, now())`;
    const m = await programmerMission(
      sql,
      { compteId: id.koffi!, adresseIp: null },
      { etablissements: etabs, type: "ROUTINE", equipe: [id.koffi!, id.awa!], debut: "2027-01-11", fin: "2027-01-12", soumettre: true },
      JOUR_PROG,
    );
    ref = m.reference;
    missionId = (await sql<{ id: string }[]>`select id from mission where reference = ${ref}`)[0]!.id;
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("se génère par l'équipe, une fois la mission validée et le modèle publié", async () => {
    expect([peutSignerOrdreMission(c.dg!), peutSignerOrdreMission(c.herve!), peutSignerOrdreMission(c.koffi!)]).toEqual([true, false, false]);
    await expect(genererOrdreMission(ctx("koffi"), ref)).rejects.toThrow(/une fois la mission validée/);
    await validerMission(sql, { compteId: id.herve!, adresseIp: null }, ref, JOUR_PROG);
    await expect(genererOrdreMission(ctx("paul"), ref)).rejects.toBeInstanceOf(Introuvable);
    await expect(genererOrdreMission(ctx("dg"), ref)).rejects.toBeInstanceOf(Introuvable);
    await expect(genererOrdreMission(ctx("koffi"), ref)).rejects.toThrow(/Modèle de document manquant \(inspection_ordre_mission\)/);
  });

  let premier = "";

  it("généré, il part au parapheur du directeur général avec les valeurs de la mission", async () => {
    await publierModele(sql, { code: MODELE_ORDRE, libelle: "Ordre de mission", fonction: "ri", visibilite: "interne", gabarit: readFileSync("infra/modeles/inspection_ordre_mission.html", "utf8"), compteId: null });
    const { documents } = await genererOrdreMission(ctx("awa"), ref);
    expect(documents).toHaveLength(1);
    await expect(genererOrdreMission(ctx("koffi"), ref)).rejects.toThrow(/déjà généré/);
    const [d] = await sql<{ donnees: { valeurs: Record<string, string> } }[]>`select donnees from document where id = ${documents[0]!}`;
    expect(d!.donnees.valeurs).toMatchObject({
      "inspection.reference": ref,
      "inspection.dates": "du 11/01/2027 au 12/01/2027",
      "inspection.format": "Sur site",
      "inspection.equipe": "Koffi Dossou — inspecteur principal\nAwa Tossou",
      "inspection.etablissements": "Dépôt Fictif de Kandi — Officine, Quartier fictif, Kandi\nPharmacie Fictive du Marché — Officine, Malanville",
    });
    const a = (await parapheur(sql, c.dg!, AUJ)).filter((x) => x.genre === "ordre");
    expect(a.map((x) => [x.titre, x.objet, x.reference, x.signee])).toEqual([["Ordre de mission", "Dépôt Fictif de Kandi et 1 autre", ref, null]]);
    expect(await aSignerParapheur(sql, c.dg!)).toBe(1);
    expect((await parapheur(sql, c.herve!, AUJ)).filter((x) => x.genre === "ordre")).toEqual([]);
    premier = ordreCourant(await ordresDeMission(sql, missionId))!.id;
  });

  it("se retire avant signature, motif à l'appui : son PDF est annulé, un autre se génère", async () => {
    await expect(retirerOrdreMission(ctx("paul"), premier, { motif: "Erreur d'équipe." })).rejects.toBeInstanceOf(Introuvable);
    await expect(retirerOrdreMission(ctx("koffi"), premier, { motif: "x" })).rejects.toThrow(/motif/);
    await expect(retirerOrdreMission(ctx("koffi"), premier, { motif: "Format à revoir." })).rejects.toThrow(/encore en préparation/);
    // Le PDF produit (Gotenberg n'est pas appelé ici).
    await sql`update document set etat = 'pret', cle_stockage = ${`essai/${premier}.pdf`}, sha256 = ${"a".repeat(64)}, taille = 1, produit_le = now()
              where id = (select document_id from ordre_mission where id = ${premier})`;
    await retirerOrdreMission(ctx("dg"), premier, { motif: "Format à revoir avec le directeur." });
    const [doc] = await sql<{ annule: boolean; motif: string }[]>`
      select annule_le is not null as annule, motif_annulation as motif from document where id = (select document_id from ordre_mission where id = ${premier})`;
    expect(doc).toEqual({ annule: true, motif: "Ordre de mission retiré : Format à revoir avec le directeur." });
    await expect(signerOrdreMission(ctx("dg"), premier, { le: AUJ })).rejects.toThrow(/a changé entre-temps/);
    await genererOrdreMission(ctx("koffi"), ref);
    expect((await ordresDeMission(sql, missionId)).map((x) => x.statut)).toEqual(["prepare", "retire"]);
  });

  it("le directeur général le signe à sa date : point de préparation fait, équipe avisée", async () => {
    const o = ordreCourant(await ordresDeMission(sql, missionId))!;
    await expect(signerOrdreMission(ctx("herve"), o.id, { le: AUJ })).rejects.toBeInstanceOf(Introuvable);
    await expect(signerOrdreMission(ctx("dg"), o.id, { le: ajouterJours(AUJ, 1) })).rejects.toThrow(/futur/);
    await expect(signerOrdreMission(ctx("dg"), o.id, { le: ajouterJours(AUJ, -1) })).rejects.toThrow(/précéder la préparation/);
    await expect(signerOrdreMission(ctx("dg"), o.id, { le: "11/01/2027" })).rejects.toBeInstanceOf(ErreurMetier);
    await signerOrdreMission(ctx("dg"), o.id, { le: AUJ });
    await expect(signerOrdreMission(ctx("dg"), o.id, { le: AUJ })).rejects.toThrow(/a changé entre-temps/);
    await expect(retirerOrdreMission(ctx("koffi"), o.id, { motif: "Trop tard." })).rejects.toThrow(/a changé entre-temps/);

    const f = (await ficheMission(sql, ref))!;
    const point = preparation(f).points.find((x) => x.code === "ordre_mission");
    expect(point).toMatchObject({ fait: true, faitPar: "Marie Houngbo" });
    const avis = await sql<{ compte_id: string; titre: string }[]>`select compte_id, titre from notification where type = 'ordre_mission' order by titre, compte_id`;
    expect(avis.map((x) => x.compte_id).sort()).toEqual([id.koffi!, id.awa!].sort());
    expect(avis[0]!.titre).toMatch(new RegExp(`^Ordre de mission signé : ${ref}, du 11/01/2027 au 12/01/2027 · `));
    expect(await aSignerParapheur(sql, c.dg!)).toBe(0);
    expect((await parapheur(sql, c.dg!, AUJ)).filter((x) => x.genre === "ordre").map((x) => x.signee)).toEqual([{ le: AUJ, par: "Marie Houngbo" }]);
  });

  it("immuable en base ; journal intact", async () => {
    const o = ordreCourant(await ordresDeMission(sql, missionId))!;
    await expect(sql`update ordre_mission set signe_le = ${ajouterJours(AUJ, -3)} where id = ${o.id}`).rejects.toThrow(/déjà inscrit/);
    await expect(sql`update ordre_mission set statut = 'retire', retire_le = now(), retire_par = ${id.dg!}, motif_retrait = 'Essai' where id = ${o.id}`).rejects.toThrow(/ne peut pas passer/);
    await expect(sql`update ordre_mission set cree_par = ${id.awa!} where id = ${o.id}`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`delete from ordre_mission where id = ${o.id}`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`insert into ordre_mission (mission_id, document_id, cree_par) select mission_id, document_id, cree_par from ordre_mission where id = ${o.id}`).rejects.toThrow();
    // Même avec la clé serveur, pas d'ordre sur une mission qui n'est pas validée.
    const autre = await programmerMission(
      sql,
      { compteId: id.awa!, adresseIp: null },
      { etablissements: [etabs[1]!], type: "ROUTINE", equipe: [id.awa!], debut: "2027-01-20", fin: "2027-01-20", soumettre: true },
      JOUR_PROG,
    );
    await expect(
      sql`insert into ordre_mission (mission_id, document_id, cree_par)
          select m.id, o.document_id, ${id.awa!} from mission m, ordre_mission o where m.reference = ${autre.reference} and o.id = ${premier}`,
    ).rejects.toThrow(/suit la validation/);
    const operations = await sql<{ op: string }[]>`
      select details->>'operation' as op from evenement where entite = 'mission' and entite_id = ${missionId} and details->>'operation' like 'ordre_%' order by id`;
    expect(operations.map((x) => x.op)).toEqual(["ordre_prepare", "ordre_retire", "ordre_prepare", "ordre_signe"]);
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
