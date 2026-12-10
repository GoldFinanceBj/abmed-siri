import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { verifierJournal } from "@/lib/journal";
import { lireXml } from "@/lib/xml";
import { cloreCas, deposerDeclarationPublique, evaluerCas, ficheCas, suiviCas, trierCas, type ContexteVigilance } from "@/modules/vigilance/cas";
import { memeContenu } from "@/modules/vigilance/cas-regles";
import { casATransmettre, ficheMessage, importerFichierE2B, preparerEnvoi } from "@/modules/vigilance/e2b";
import { casDuRapport } from "@/modules/vigilance/e2b-regles";
import { ecrireAccuse, lireLot } from "@/modules/vigilance/e2b-xml";
import { PARAMETRE_EXEMPLE } from "@/modules/vigilance/regles";
import { cloreSignal, constaterMesure, deciderMesure, ficheSignal, ouvrirSignal, signauxDuCas, validerSignal } from "@/modules/vigilance/signaux";
import { slugSignal } from "@/modules/vigilance/signaux-regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Critère de sortie du lot 4 (vigilances) : une déclaration, du formulaire
// public à la mesure ; un fichier E2B relu sans perte. Le parcours passe par
// les vraies fonctions, sur une base réelle : déclaration publique sans
// compte et son suivi, tri, évaluation codée, signal ouvert sur le cas,
// validé, mesure décidée puis mise en œuvre, signal clos, cas clos ; le cas
// part vers VigiFlow, le lot écrit se relit en un cas identique à la version
// envoyée, l'accusé de VigiFlow s'inscrit, le même lot réimporté n'apporte
// rien de nouveau ; le journal reste intact.

const JOUR = "2026-12-10";
const APRES = "2027-01-15";

describe.skipIf(!ESSAI_PG_URL)("critère de sortie du lot 4 : de la déclaration publique à la mesure, E2B relu sans perte", () => {
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  let produit = "";
  let numero = "";
  let code = "";
  let signal = "";
  const slug = () => numero.replace("VIG ", "");
  const ctx = (k: string, jour = JOUR): ContexteVigilance => ({ sql, compte: c[k]!, jour, adresseIp: "192.0.2.71" });

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_vigilance_parcours");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('trieur', 'Responsable de la vigilance', 'agent', 'agents'), ('evaluateur', 'Évaluateur', 'agent', 'agents'),
        ('pilote_signaux', 'Pilote des signaux', 'agent', 'agents'), ('e2b', 'Gestionnaire des échanges VigiFlow', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.trieur!}, 'vigilance.trier'), (${r.evaluateur!}, 'vigilance.evaluer'), (${r.pilote_signaux!}, 'vigilance.signaux'),
      (${r.e2b!}, 'vigilance.echanges')`;
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'bea@essai.invalid', 'Akpovi', 'Béa'), ('agents', 'eli@essai.invalid', 'Houngbo', 'Éli'),
        ('agents', 'pia@essai.invalid', 'Agossou', 'Pia'), ('agents', 'ana@essai.invalid', 'Dossou', 'Ana')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.bea!}, ${r.trieur!}, '2026-01-01'), (${id.eli!}, ${r.evaluateur!}, '2026-01-01'),
      (${id.pia!}, ${r.pilote_signaux!}, '2026-01-01'), (${id.ana!}, ${r.e2b!}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;
    // Réglages publiés de la vigilance (exemple : aucun avis préalable à une mesure) ; le produit au référentiel.
    await sql`insert into parametre_vigilance (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(PARAMETRE_EXEMPLE)}, now())`;
    const [o] = await sql<{ id: string }[]>`insert into organisation (types, raison_sociale, sigle) values (array['titulaire'], 'Laboratoire fictif du parcours', 'LFP') returning id`;
    const [p] = await sql<{ id: string }[]>`insert into produit (nom, titulaire_id, forme) values ('Amoxifictif 500 mg', ${o!.id}, 'gélule') returning id`;
    produit = p!.id;
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("une patiente déclare sans compte ; elle suit son cas avec son numéro et son code", async () => {
    ({ numero, code } = await deposerDeclarationPublique(
      sql,
      {
        declarant: "patient",
        produit: "Amoxifictif 500 mg",
        lot: "AX2611",
        effet: "Éruption cutanée étendue et démangeaisons deux jours après le début du traitement ; hospitalisée une nuit.",
        debut: "2026-12-07",
        criteres: ["hospitalisation"],
        sexe: "F",
        age: "34",
        unite_age: "",
        lieu: "Cotonou",
        declarant_nom: "Déclarante Fictive",
        declarant_contact: "+229 00 00 00 01",
      },
      { jour: JOUR, adresseIp: "192.0.2.70" },
    ));
    expect(numero).toBe("VIG 2026-0001");
    expect(await suiviCas(sql, numero, code)).toMatchObject({ numero, etat: "a_trier" });
    expect(await suiviCas(sql, numero, "MAUVAIS-CODE")).toBeNull();
  });

  it("tri, évaluation codée MedDRA avec imputabilité", async () => {
    await trierCas(ctx("bea"), slug(), { decision: "valide", nature: "effet_indesirable", grave: "oui", evaluateur: id.eli! });
    await evaluerCas(ctx("eli"), slug(), {
      version: 1,
      criteres: ["hospitalisation"],
      avis: "Toxidermie apparue au deuxième jour, régressive à l'arrêt : imputabilité probable.",
      codage: [{ effet: 0, terme: "Éruption cutanée", code: "10037844" }],
      imputabilite: [{ produit: 0, effet: 0, categorie: "probable" }],
    });
    const f = await ficheCas(sql, c.eli!, slug());
    expect([f.etat, f.evaluations.length]).toEqual(["evaluation", 1]);
  });

  it("le cas fonde un signal ; la mesure est décidée, mise en œuvre ; le signal est clos, puis le cas", async () => {
    signal = (await ouvrirSignal(ctx("pia"), { produit, effet: "Toxidermie", code_meddra: "10037844", origine: "notifications", cas: [numero] })).numero;
    await validerSignal(ctx("pia"), slugSignal(signal), { constat: "Toxidermie grave, délai et évolution cohérents ; à confirmer par la littérature." });
    const mesure = (
      await deciderMesure(ctx("pia"), slugSignal(signal), {
        type: "information",
        description: "Ajouter la toxidermie aux effets indésirables du RCP et de la notice.",
        echeance: "2027-01-31",
      })
    ).id;
    await constaterMesure(ctx("pia", APRES), slugSignal(signal), mesure, { bilan: "RCP et notice mis à jour, publiés le 14/01/2027." });
    await cloreSignal(ctx("pia", APRES), slugSignal(signal), { conclusion: "confirme", motif: "Signal confirmé ; RCP et notice modifiés." });
    const s = await ficheSignal(sql, c.pia!, slugSignal(signal));
    expect(s.etat).toBe("clos");
    expect(s.mesures.map((m) => [m.typeCode, m.appliqueeLe !== null])).toEqual([["information", true]]);
    expect((await signauxDuCas(sql, c.eli!, (await ficheCas(sql, c.eli!, slug())).id)).lies.map((x) => x.numero)).toEqual([signal]);

    await cloreCas(ctx("eli", APRES), slug());
    expect(await suiviCas(sql, numero, code)).toMatchObject({ etat: "clos" });
  });

  it("le cas part vers VigiFlow ; le lot se relit en un cas identique à la version envoyée", async () => {
    expect((await casATransmettre(sql, c.ana!)).map((x) => x.numero)).toEqual([numero]);
    const { numero: message } = await preparerEnvoi(ctx("ana", APRES), [numero]);
    const [m] = await sql<{ contenu: string; lot: string }[]>`select contenu, lot from message_e2b where numero = ${message}`;
    const [v] = await sql<{ contenu: Parameters<typeof memeContenu>[0] }[]>`
      select v.contenu from cas_version v join cas_vigilance c on c.id = v.cas_id where c.numero = ${numero} and v.numero = 1`;

    // Relecture : le fichier lui-même, sans la base.
    const lot = lireLot(lireXml(m!.contenu));
    expect(lot.rapports).toHaveLength(1);
    const [rapport] = lot.rapports;
    if (!rapport?.ok) throw new Error("Le rapport écrit ne se relit pas.");
    expect(rapport.rapport.identifiant).toBe(`BJ-ABMED-2026-0001`);
    const relu = casDuRapport(rapport.rapport, { jour: APRES, pays: "BJ", autorisations: new Map() });
    if (!relu.ok) throw new Error(relu.erreur);
    expect(memeContenu(relu.cas.contenu, v!.contenu)).toBe(true);
    expect(relu.cas).toMatchObject({ declarant: "patient", nature: "effet_indesirable", codage: [{ effet: 0, terme: "Éruption cutanée", code: "10037844" }] });
    // L'identité de la déclarante ne part pas.
    expect(m!.contenu).not.toContain("Déclarante Fictive");
    expect(m!.contenu).not.toContain("+229 00 00 00 01");

    // L'accusé de VigiFlow s'inscrit ; le même lot réimporté n'apporte rien de nouveau.
    const ack = ecrireAccuse({
      lot: `VIGIFLOW-ACK-${m!.lot}`, cible: m!.lot, creation: "20270115100000+0000", expediteur: "VIGIFLOW-BJ", destinataire: "BJ-ABMED",
      code: "AA", detail: null, rapports: [{ message: `${m!.lot}-1`, identifiant: "BJ-ABMED-2026-0001", local: null, code: "CA", erreur: null }],
    });
    expect(await importerFichierE2B(ctx("ana", APRES), "accuse.xml", ack)).toEqual({ nature: "accuse", numero: message, code: "AA", refuses: 0 });
    const retour = await importerFichierE2B(ctx("ana", APRES), "relecture.xml", m!.contenu);
    expect(retour).toMatchObject({ nature: "lot", bilan: { cree: 0, complete: 0, inchange: 1, annulation: 0, refuse: 0 } });
    expect((await sql<{ n: number }[]>`select count(*)::int as n from cas_version v join cas_vigilance c on c.id = v.cas_id where c.numero = ${numero}`)[0]!.n).toBe(1);
    expect((await ficheMessage(sql, c.ana!, message.replace("E2B ", ""))).rapports.map((x) => x.accuse)).toEqual(["CA"]);
    expect(await casATransmettre(sql, c.ana!)).toEqual([]);
  });

  it("le journal reste intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
