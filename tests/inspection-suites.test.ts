import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  chargerCompte,
  peutConduireSuites,
  peutLireDossier,
  peutEvaluerPlan,
  peutSaisirReponsePlan,
  peutSignerCourrierInspection,
  type Compte,
  type PorteeDossier,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import { publierCircuit } from "@/modules/circuits/moteur";
import { publierModele } from "@/modules/documents/documents";
import { PARAMETRE_EXEMPLE } from "@/modules/inspection/exemple";
import { programmerMission, validerMission } from "@/modules/inspection/missions";
import {
  ajouterEcart,
  approuverRapport,
  enregistrerRapport,
  ficheRapport,
  ouvrirRapport,
  relireRapport,
  soumettreRapport,
} from "@/modules/inspection/rapport";
import type { Parametre } from "@/modules/inspection/regles";
import {
  accorderProlongation,
  accuserReception,
  attesterSignature,
  cloturerInspection,
  designerEvaluateur,
  donnerAvis,
  envoyerTransmission,
  ficheSuites,
  preparerCloture,
  preparerTransmission,
  relancer,
  resumeSuites,
  saisirReponse,
  terminerEvaluation,
  type ContexteSuites,
} from "@/modules/inspection/suites";
import {
  actionRequise,
  ajouterMois,
  controlerAvis,
  controlerProlongation,
  controlerReponse,
  delaisPlan,
  ecartsOuverts,
  etatsEcarts,
  issueEvaluation,
  MODELES_SUITES,
  suiviPropose,
} from "@/modules/inspection/suites-regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_MISSION_ESSAI } from "@/tests/donnees-essai";

// Suites du rapport d'inspection : règles pures (délais, état des écarts,
// issue de l'évaluation, suivi, contrôle des saisies), puis le parcours sur
// base réelle : lettre de transmission et rapport joint, signature du
// directeur général, diffusion, accusé de réception, relance, délai
// supplémentaire, réponse saisie pour l'établissement, avis écart par écart,
// complément, acceptation, lettre de clôture, clôture avec inspection de
// suivi ; immuabilité et journal.

const P: Parametre = structuredClone(PARAMETRE_EXEMPLE);

describe("règles des suites", () => {
  it("délais par catégorie, mois calendaires, écarts qui appellent une action", () => {
    expect(delaisPlan(P.plan, "OFFICINE")).toEqual({ reponse: 15, complement: 10 });
    expect(delaisPlan(P.plan, "FABRICANT")).toEqual({ reponse: 30, complement: 15 });
    expect(ajouterMois("2027-01-12", 6)).toBe("2027-07-12");
    expect(ajouterMois("2027-08-31", 6)).toBe("2028-02-29");
    expect(ajouterMois("2026-11-30", 3)).toBe("2027-02-28");
    expect([actionRequise(P.plan, "critique"), actionRequise(P.plan, "mineur"), actionRequise({ mineurs_sans_action: false }, "mineur")]).toEqual([true, false, true]);
  });

  it("état de chaque écart d'après la réponse la plus récente, issue de l'évaluation", () => {
    const ecarts = [
      { id: "c1", gravite: "critique" as const },
      { id: "m1", gravite: "majeur" as const },
      { id: "n1", gravite: "mineur" as const },
      { id: "n2", gravite: "mineur" as const },
    ];
    let etats = etatsEcarts(P.plan, ecarts, []);
    expect(Object.fromEntries(etats)).toEqual({ c1: "sans_reponse", m1: "sans_reponse", n1: "sans_action", n2: "sans_action" });
    expect(ecartsOuverts(etats)).toEqual(["c1", "m1"]);
    etats = etatsEcarts(P.plan, ecarts, [
      { ecartId: "c1", reponse: 1, avis: "validee" },
      { ecartId: "m1", reponse: 1, avis: "complement" },
      { ecartId: "n1", reponse: 1, avis: "insuffisante" },
    ]);
    expect(Object.fromEntries(etats)).toEqual({ c1: "validee", m1: "complement", n1: "insuffisante", n2: "sans_action" });
    expect(issueEvaluation(etats)).toBe("complement");
    etats = etatsEcarts(P.plan, ecarts, [
      { ecartId: "c1", reponse: 1, avis: "validee" },
      { ecartId: "m1", reponse: 1, avis: "complement" },
      { ecartId: "m1", reponse: 2, avis: "validee" },
      { ecartId: "n1", reponse: 1, avis: "insuffisante" },
      { ecartId: "n1", reponse: 2, avis: null },
    ]);
    expect(Object.fromEntries(etats)).toMatchObject({ m1: "validee", n1: "proposee" });
    etats.set("n1", "validee");
    expect(issueEvaluation(etats)).toBe("acceptee");
  });

  it("inspection de suivi au-delà du seuil", () => {
    expect(suiviPropose(P.plan, "2027-01-12", ["2027-03-01", null])).toEqual({ requis: false, le: "2027-07-12" });
    expect(suiviPropose(P.plan, "2027-01-12", ["2027-07-12"])).toEqual({ requis: false, le: "2027-07-12" });
    expect(suiviPropose(P.plan, "2027-01-12", ["2027-03-01", "2027-07-13"])).toEqual({ requis: true, le: "2027-07-12" });
  });

  it("contrôle une réponse, un avis, un délai supplémentaire", () => {
    const ouverts = new Map([
      ["11111111-1111-4111-8111-111111111111", { code: "M1", gravite: "majeur" as const }],
      ["22222222-2222-4222-8222-222222222222", { code: "m1", gravite: "mineur" as const }],
    ]);
    const o = { jour: "2027-02-09", recuDepuis: "2027-01-18", ouverts };
    const m1 = { ecart: "11111111-1111-4111-8111-111111111111", cause: "Pas d'enregistreur", action: "Installer un enregistreur", responsable: "Qualité", echeance: "2027-03-01" };
    const n1 = { ecart: "22222222-2222-4222-8222-222222222222", correction: "Tarifs affichés." };
    expect(controlerReponse(P.plan, { recue_le: "2027-02-10", canal: "courriel", actions: [m1] }, o)).toEqual({ ok: false, erreur: "La date de réception ne peut pas être dans le futur." });
    expect(controlerReponse(P.plan, { recue_le: "2027-01-17", canal: "courriel", actions: [m1] }, o)).toMatchObject({ ok: false, erreur: /avant la lettre/ });
    expect(controlerReponse(P.plan, { recue_le: "2027-02-09", canal: "fax", actions: [m1] }, o)).toMatchObject({ ok: false, erreur: /comment la réponse/ });
    expect(controlerReponse(P.plan, { recue_le: "2027-02-09", canal: "courriel", actions: [{ ecart: m1.ecart }] }, o)).toMatchObject({ ok: false, erreur: /au moins une action/ });
    expect(controlerReponse(P.plan, { recue_le: "2027-02-09", canal: "courriel", actions: [{ ...m1, responsable: "" }] }, o)).toMatchObject({ ok: false, erreur: "M1 : indiquez qui en est responsable." });
    expect(controlerReponse(P.plan, { recue_le: "2027-02-09", canal: "courriel", actions: [{ ...m1, echeance: null }] }, o)).toMatchObject({ ok: false, erreur: "M1 : indiquez l'échéance de l'action." });
    expect(controlerReponse(P.plan, { recue_le: "2027-02-09", canal: "courriel", actions: [m1, m1] }, o)).toMatchObject({ ok: false, erreur: /une seule action par écart/ });
    expect(controlerReponse(P.plan, { recue_le: "2027-02-09", canal: "courriel", actions: [{ ...n1, correction: "" , cause: "x" }] }, o)).toMatchObject({ ok: false, erreur: "m1 : décrivez la correction apportée." });
    expect(controlerReponse(P.plan, { recue_le: "2027-02-09", canal: "courriel", actions: [{ ...m1, ecart: randomUUID() }] }, o)).toMatchObject({ ok: false, erreur: /déjà validé/ });
    const r = controlerReponse(P.plan, { recue_le: "2027-02-09", canal: "courriel", actions: [m1, n1] }, o);
    expect(r).toMatchObject({ ok: true, recue_le: "2027-02-09", canal: "courriel" });
    expect(r.ok && r.actions[1]).toMatchObject({ correction: "Tarifs affichés.", action: "", echeance: null });

    expect(controlerAvis({ avis: "complement", motif: " " })).toMatchObject({ ok: false });
    expect(controlerAvis({ avis: "validee", motif: "" })).toEqual({ ok: true, avis: "validee", motif: null });
    expect(controlerAvis({ avis: "insuffisante", motif: "Cause non identifiée." })).toEqual({ ok: true, avis: "insuffisante", motif: "Cause non identifiée." });

    expect(controlerProlongation(P.plan, 5, "Fournisseur en retard.", true)).toMatch(/qu'une fois/);
    expect(controlerProlongation(P.plan, 11, "Fournisseur en retard.", false)).toMatch(/plafonné à 10 jours/);
    expect(controlerProlongation(P.plan, 5, " ", false)).toMatch(/motif/);
    expect(controlerProlongation({ prolongation_max_jours: 0 }, 5, "x y z", false)).toMatch(/ne prévoient pas/);
    expect(controlerProlongation(P.plan, 10, "Fournisseur en retard.", false)).toBeNull();
  });
});

describe.skipIf(!ESSAI_PG_URL)("suites du rapport (base réelle)", () => {
  const JOUR_PROG = "2026-12-09";
  const REF = "MIS 2027-T1-01";
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  const ctx = (k: string, jour: string): ContexteSuites => ({
    sql,
    compte: c[k]!,
    jour,
    fuseau: "Africa/Porto-Novo",
    adresseIp: "192.0.2.41",
    pays: "bj",
    origine: "https://siri.essai.invalid",
  });
  let etab = "";
  let missionId = "";
  const ecart: Record<string, string> = {};

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_inspection_suites");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('inspecteur', 'Inspecteur', 'agent', 'agents'), ('chef_service', 'Chef de service', 'agent', 'agents'),
        ('directeur_inspection', 'Directeur de l''inspection', 'agent', 'agents'), ('directeur_general', 'Directeur général', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.inspecteur!}, 'inspection.programmer'), (${r.inspecteur!}, 'inspection.inspecter'),
      (${r.chef_service!}, 'inspection.relire'), (${r.directeur_inspection!}, 'inspection.valider'),
      (${r.directeur_general!}, 'inspection.lire'), (${r.directeur_general!}, 'inspection.signer')`;
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'koffi@essai.invalid', 'Dossou', 'Koffi'), ('agents', 'awa@essai.invalid', 'Tossou', 'Awa'),
        ('agents', 'tanguy@essai.invalid', 'Sabi', 'Tanguy'), ('agents', 'chantal@essai.invalid', 'Hounkpè', 'Chantal'),
        ('agents', 'herve@essai.invalid', 'Agossou', 'Hervé'), ('agents', 'marc@essai.invalid', 'Fictif', 'Marc')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.koffi!}, ${r.inspecteur!}, '2026-01-01'), (${id.awa!}, ${r.inspecteur!}, '2026-01-01'),
      (${id.tanguy!}, ${r.inspecteur!}, '2026-01-01'), (${id.chantal!}, ${r.chef_service!}, '2026-01-01'),
      (${id.herve!}, ${r.directeur_inspection!}, '2026-01-01'), (${id.marc!}, ${r.directeur_general!}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, "2027-01-13"))!;
    const [e] = await sql<{ id: string }[]>`
      insert into etablissement (nom, categorie, adresse, commune, responsable_nom, responsable_qualite, niveau_risque)
      values ('Pharmacie Fictive des Suites', 'OFFICINE', 'Lot 00, quartier fictif', 'Cotonou', 'Dr Fictif', 'Pharmacien titulaire', 'moyen') returning id`;
    etab = e!.id;
    await publierCircuit(sql, { code: "inspection", fonction: "ri", libelle: "Mission d'inspection", definition: CIRCUIT_MISSION_ESSAI, compteId: null });
    await sql`insert into parametre_inspection (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(P)}, now())`;
    const qui = { compteId: id.koffi!, adresseIp: null };
    await programmerMission(sql, qui, { etablissements: [etab], type: "ROUTINE", equipe: [id.koffi!, id.awa!], debut: "2027-01-11", fin: "2027-01-12", soumettre: true }, JOUR_PROG);
    await validerMission(sql, { compteId: id.herve!, adresseIp: null }, REF, JOUR_PROG);
    missionId = (await sql<{ id: string }[]>`select id from mission where reference = ${REF}`)[0]!.id;

    // Un rapport approuvé : deux majeurs (l'arbre en propose un, l'autre est motivé) et un mineur, discutés.
    const rc = (k: string) => ({ sql, compte: c[k]!, jour: "2027-01-13", fuseau: "Africa/Porto-Novo" });
    await ouvrirRapport(rc("koffi"), REF, etab);
    const d = { discute: true, discute_le: "2027-01-12", discute_avec: "Dr Fictif, pharmacien titulaire" };
    ecart.M1 = await ajouterEcart(rc("koffi"), REF, etab, { texte: "BPO", article: "4.2", constat: "Chaîne du froid non surveillée.", reponses: ["integrite", "tracabilite"], gravite: "majeur", ...d });
    ecart.M2 = await ajouterEcart(rc("koffi"), REF, etab, { texte: "BPO", article: "7.1", constat: "Préparations sans registre.", gravite: "majeur", motif_gravite: "Activité régulière.", ...d });
    ecart.m1 = await ajouterEcart(rc("awa"), REF, etab, { texte: "LOI", article: "art. 31", constat: "Tarifs non affichés.", gravite: "mineur", ...d });
    await enregistrerRapport(rc("koffi"), REF, etab, { niveau_risque: "moyen", diffusion: "restreinte", motivation: "Deux écarts majeurs, aucun critique." });
    await soumettreRapport(rc("koffi"), REF, etab);
    await relireRapport(rc("chantal"), REF, etab);
    await approuverRapport(rc("herve"), REF, etab);
  });

  afterAll(async () => {
    await sql?.end();
  });

  const plan = async () => (await ficheSuites(sql, (await ficheRapport(sql, missionId, etab))!.id))!;

  it("droits des suites", () => {
    const equipe = [id.koffi!, id.awa!];
    expect([peutConduireSuites(c.koffi!, equipe), peutConduireSuites(c.awa!, equipe), peutConduireSuites(c.herve!, equipe), peutConduireSuites(c.chantal!, equipe)]).toEqual([true, false, true, false]);
    expect([peutSaisirReponsePlan(c.awa!, equipe, id.koffi!), peutSaisirReponsePlan(c.tanguy!, equipe, id.tanguy!), peutSaisirReponsePlan(c.marc!, equipe, id.koffi!)]).toEqual([true, true, false]);
    expect([peutEvaluerPlan(c.awa!, id.awa!), peutEvaluerPlan(c.koffi!, id.awa!), peutEvaluerPlan(c.marc!, id.marc!)]).toEqual([true, false, false]);
    expect([peutSignerCourrierInspection(c.marc!), peutSignerCourrierInspection(c.herve!)]).toEqual([true, false]);
    // Le dossier d'une mission (fonction ri) se lit comme son écran : le directeur général y ouvre les lettres à signer.
    const mission: PorteeDossier = { demandeur_id: null, statut: "en_cours", rolesCircuit: new Set(["inspecteur"]), intervenants: new Set(), fonction: "ri" };
    const autre: PorteeDossier = { ...mission, fonction: "rs" };
    const sansDroit: Compte = { ...c.marc!, droits: new Set() as Compte["droits"] };
    expect([peutLireDossier(c.marc!, mission), peutLireDossier(c.marc!, autre), peutLireDossier(sansDroit, mission)]).toEqual([true, false, false]);
  });

  it("lettre de transmission : modèles exigés, signée par le directeur général, envoyée, reçue", async () => {
    await expect(preparerTransmission(ctx("awa", "2027-01-14"), REF, etab)).rejects.toBeInstanceOf(Introuvable);
    await expect(preparerTransmission(ctx("tanguy", "2027-01-14"), REF, etab)).rejects.toBeInstanceOf(Introuvable);
    await expect(preparerTransmission(ctx("koffi", "2027-01-14"), REF, etab)).rejects.toThrow(/Modèle de document manquant \(inspection_rapport, inspection_transmission\)/);
    for (const [k, code] of Object.entries(MODELES_SUITES)) {
      await publierModele(sql, { code, libelle: `Modèle d'essai (${k})`, fonction: "ri", visibilite: "dossier", gabarit: `<h1>${k}</h1><p>{{etablissement.nom}} — {{inspection.reference}} — {{rapport.conclusion}} — {{plan.echeance}}</p><p>{{rapport.ecarts}}</p><p>{{plan.ecarts_a_completer}}</p><p>{{plan.actions}}</p><p>{{plan.suivi}}</p>`, compteId: null });
    }
    const { documents } = await preparerTransmission(ctx("koffi", "2027-01-14"), REF, etab);
    expect(documents).toHaveLength(2);
    await expect(preparerTransmission(ctx("herve", "2027-01-14"), REF, etab)).rejects.toThrow(/déjà préparée/);

    // Les valeurs de la lettre : l'établissement du rapport, l'inspection, les écarts dans l'ordre d'affichage.
    const [doc] = await sql<{ titre: string; v: Record<string, string> }[]>`select titre, donnees->'valeurs' as v from document where id = ${documents[1]!}`;
    expect(doc!.titre).toBe("Modèle d'essai (transmission)");
    expect(doc!.v).toMatchObject({
      "etablissement.nom": "Pharmacie Fictive des Suites",
      "etablissement.responsable": "Dr Fictif (Pharmacien titulaire)",
      "inspection.reference": REF,
      "inspection.dates": "du 11/01/2027 au 12/01/2027",
      "inspection.inspecteurs": "Koffi Dossou (inspecteur principal), Awa Tossou",
      "rapport.conclusion": "Conforme avec suivi",
      "rapport.suite": "Inspection de suivi",
      "rapport.nombre_ecarts": "0 critique, 2 majeurs, 1 mineur",
      "plan.reponse_jours": "15",
      "rapport.approuve_par": "Hervé Agossou",
    });
    expect(doc!.v["rapport.ecarts"]!.split("\n")).toEqual([
      "M1 — Majeur — Chaîne du froid non surveillée. (Bonnes pratiques officinales, 4.2)",
      "M2 — Majeur — Préparations sans registre. (Bonnes pratiques officinales, 7.1)",
      expect.stringMatching(/^m1 — Mineur — Tarifs non affichés\. \(.+, art\. 31\)$/),
    ]);

    let p = await plan();
    expect(p).toMatchObject({ statut: "transmission", echeance: null, evaluateur: { id: id.koffi, nom: "Koffi Dossou" }, relances: 0 });
    const lettre = p.courriers[0]!;
    expect(lettre).toMatchObject({ nature: "transmission", signatureRequise: true, signee: null, envoi: null, pieceJointe: { etat: "en_preparation" } });

    await expect(envoyerTransmission(ctx("koffi", "2027-01-15"), REF, etab, { envoye_le: "2027-01-15", canal: "courrier" })).rejects.toThrow(/attend la signature/);
    await expect(attesterSignature(ctx("koffi", "2027-01-15"), REF, etab, lettre.id, { le: "2027-01-15" })).rejects.toBeInstanceOf(Introuvable);
    await expect(attesterSignature(ctx("marc", "2027-01-15"), REF, etab, lettre.id, { le: "2027-01-16" })).rejects.toThrow(/futur/);
    await attesterSignature(ctx("marc", "2027-01-15"), REF, etab, lettre.id, { le: "2027-01-15" });
    await expect(attesterSignature(ctx("marc", "2027-01-15"), REF, etab, lettre.id, { le: "2027-01-15" })).rejects.toThrow(/déjà inscrite/);

    await expect(envoyerTransmission(ctx("koffi", "2027-01-16"), REF, etab, { envoye_le: "2027-01-14", canal: "courrier" })).rejects.toThrow(/avant d'être signée/);
    await expect(envoyerTransmission(ctx("koffi", "2027-01-16"), REF, etab, { envoye_le: "2027-01-16", canal: "pigeon" })).rejects.toThrow(/comment la lettre/);
    await envoyerTransmission(ctx("koffi", "2027-01-16"), REF, etab, { envoye_le: "2027-01-16", canal: "courrier" });
    const r = (await ficheRapport(sql, missionId, etab))!;
    expect(r.statut).toBe("diffuse");
    expect(r.historique.at(-1)).toMatchObject({ geste: "diffusion", par: "Koffi Dossou" });

    await expect(accuserReception(ctx("koffi", "2027-01-18"), REF, etab, { recu_le: "2027-01-15" })).rejects.toThrow(/avant d'être envoyée/);
    await accuserReception(ctx("koffi", "2027-01-18"), REF, etab, { recu_le: "2027-01-18" });
    p = await plan();
    expect(p).toMatchObject({ statut: "attente", echeance: "2027-02-02" });
    expect(p.courriers[0]).toMatchObject({ signee: { le: "2027-01-15", par: "Marc Fictif" }, envoi: { le: "2027-01-16", canal: "courrier", par: "Koffi Dossou" }, recu: { le: "2027-01-18" } });
  });

  it("évaluateur désigné, relance après l'échéance, délai supplémentaire une fois", async () => {
    await expect(designerEvaluateur(ctx("koffi", "2027-01-19"), REF, etab, id.tanguy!)).rejects.toThrow(/de l'équipe/);
    await expect(designerEvaluateur(ctx("awa", "2027-01-19"), REF, etab, id.awa!)).rejects.toBeInstanceOf(Introuvable);
    await designerEvaluateur(ctx("koffi", "2027-01-19"), REF, etab, id.awa!);

    await expect(relancer(ctx("koffi", "2027-02-02"), REF, etab, { envoye_le: "2027-02-02", canal: "courriel" })).rejects.toThrow(/n'est pas dépassée/);
    await expect(relancer(ctx("koffi", "2027-02-04"), REF, etab, { envoye_le: "2027-02-02", canal: "courriel" })).rejects.toThrow(/après l'échéance/);
    const { documents } = await relancer(ctx("koffi", "2027-02-04"), REF, etab, { envoye_le: "2027-02-03", canal: "courriel" });
    expect(documents).toHaveLength(1);
    let p = await plan();
    expect(p).toMatchObject({ statut: "attente", echeance: "2027-02-06", relances: 1 });
    expect(p.courriers.at(-1)).toMatchObject({ nature: "relance", signatureRequise: false, envoi: { le: "2027-02-03", canal: "courriel" } });

    await expect(accorderProlongation(ctx("koffi", "2027-02-05"), REF, etab, { jours: 11, motif: "Fournisseur en retard." })).rejects.toThrow(/plafonné/);
    expect(await accorderProlongation(ctx("herve", "2027-02-05"), REF, etab, { jours: 5, motif: "Fournisseur de l'enregistreur en retard." })).toBe("2027-02-11");
    await expect(accorderProlongation(ctx("koffi", "2027-02-05"), REF, etab, { jours: 2, motif: "Encore." })).rejects.toThrow(/qu'une fois/);
    p = await plan();
    expect(p).toMatchObject({ echeance: "2027-02-11", prolongation: { jours: 5, par: "Hervé Agossou" } });
  });

  it("réponse saisie pour l'établissement, avis écart par écart, complément demandé", async () => {
    await expect(saisirReponse(ctx("marc", "2027-02-09"), REF, etab, {})).rejects.toBeInstanceOf(Introuvable);
    const m1 = { ecart: ecart.M1!, cause: "Relevé manuel oublié.", correction: "Relevé repris.", action: "Installer un enregistreur avec alarme.", responsable: "Responsable qualité", echeance: "2027-03-31", preuve: "Facture et relevés." };
    const m2 = { ecart: ecart.M2!, cause: "Pas de procédure.", action: "Ouvrir un registre des préparations.", responsable: "Pharmacien titulaire", echeance: "2027-02-28" };
    const n1 = { ecart: ecart.m1!, correction: "Tarifs affichés à l'accueil." };
    await expect(saisirReponse(ctx("awa", "2027-02-09"), REF, etab, { recue_le: "2027-01-17", canal: "courriel", actions: [m1] })).rejects.toThrow(/avant la lettre/);
    await expect(saisirReponse(ctx("awa", "2027-02-09"), REF, etab, { recue_le: "2027-02-09", canal: "courriel", actions: [{ ...m2, responsable: "" }] })).rejects.toThrow(/M2 : indiquez qui/);
    expect(await saisirReponse(ctx("awa", "2027-02-09"), REF, etab, { recue_le: "2027-02-09", canal: "courriel", actions: [m1, m2, n1] })).toBe(1);
    let p = await plan();
    expect(p.statut).toBe("evaluation");
    expect(p.reponses[0]).toMatchObject({ numero: 1, recueLe: "2027-02-09", canal: "courriel", dansLeDelai: true, saisiePar: "Awa Tossou", evaluee: null });
    expect(p.reponses[0]!.actions).toHaveLength(3);
    await expect(saisirReponse(ctx("awa", "2027-02-09"), REF, etab, { recue_le: "2027-02-09", canal: "courriel", actions: [m1] })).rejects.toThrow(/a changé entre-temps/);

    // Clore sans plan accepté : le directeur seul, et motivé (on n'y va pas ici).
    await expect(preparerCloture(ctx("koffi", "2027-02-10"), REF, etab, {})).rejects.toThrow(/seul le directeur/);
    await expect(preparerCloture(ctx("herve", "2027-02-10"), REF, etab, { motif: "" })).rejects.toThrow(/motivez/);

    const a = (e: string) => p.reponses[0]!.actions.find((x) => x.ecartId === ecart[e])!.id;
    await expect(donnerAvis(ctx("koffi", "2027-02-10"), REF, etab, a("M1"), { avis: "validee" })).rejects.toBeInstanceOf(Introuvable);
    await expect(donnerAvis(ctx("awa", "2027-02-10"), REF, etab, a("M2"), { avis: "complement" })).rejects.toThrow(/Dites ce qu'il faut/);
    await donnerAvis(ctx("awa", "2027-02-10"), REF, etab, a("M1"), { avis: "complement", motif: "Préciser le modèle." });
    await donnerAvis(ctx("awa", "2027-02-10"), REF, etab, a("M1"), { avis: "validee" });
    await donnerAvis(ctx("awa", "2027-02-10"), REF, etab, a("M2"), { avis: "complement", motif: "Joindre le modèle de registre et la procédure." });
    await expect(terminerEvaluation(ctx("awa", "2027-02-12"), REF, etab, {})).rejects.toThrow(/m1 attend le vôtre/);
    await donnerAvis(ctx("awa", "2027-02-10"), REF, etab, a("m1"), { avis: "validee" });
    await expect(terminerEvaluation(ctx("awa", "2027-02-12"), REF, etab, {})).rejects.toThrow(/indiquez la date d'envoi et le canal/);
    const t = await terminerEvaluation(ctx("awa", "2027-02-12"), REF, etab, { envoye_le: "2027-02-12", canal: "courriel" });
    expect(t).toMatchObject({ issue: "complement", documents: [expect.any(String)] });
    p = await plan();
    expect(p).toMatchObject({ statut: "complement", echeance: "2027-02-22" });
    expect(p.reponses[0]!.evaluee).toMatchObject({ par: "Awa Tossou", issue: "complement" });
    const [lettre] = await sql<{ v: string }[]>`select donnees->'valeurs'->>'plan.ecarts_a_completer' as v from document where id = ${t.documents[0]!}`;
    expect(lettre!.v).toBe("M2 — Information complémentaire requise : Joindre le modèle de registre et la procédure.");
    // Évaluée, la réponse et ses avis ne changent plus.
    await expect(donnerAvis(ctx("awa", "2027-02-13"), REF, etab, a("M2"), { avis: "validee" })).rejects.toThrow(/a changé entre-temps/);
    await expect(sql`update action_plan set avis = 'validee', motif_avis = null where id = ${a("M2")}`).rejects.toThrow(/terminée/);
    await expect(sql`update action_plan set action = 'Autre.' where id = ${a("M1")}`).rejects.toThrow(/ne se modifie pas/);
  });

  it("complément, plan accepté, lettre de clôture signée, clôture avec inspection de suivi", async () => {
    const m2 = { ecart: ecart.M2!, cause: "Pas de procédure.", action: "Registre ouvert ; procédure PR-07 rédigée ; formation de l'équipe.", responsable: "Pharmacien titulaire", echeance: "2027-09-30", preuve: "Registre, PR-07, feuille de présence." };
    await expect(saisirReponse(ctx("awa", "2027-02-20"), REF, etab, { recue_le: "2027-02-20", canal: "main_propre", actions: [{ ...m2, ecart: ecart.M1! }] })).rejects.toThrow(/déjà validé/);
    expect(await saisirReponse(ctx("koffi", "2027-02-20"), REF, etab, { recue_le: "2027-02-20", canal: "main_propre", actions: [m2] })).toBe(2);
    let p = await plan();
    const a2 = p.reponses[1]!.actions[0]!.id;
    await donnerAvis(ctx("awa", "2027-02-21"), REF, etab, a2, { avis: "validee", motif: "Pièces jointes conformes." });
    expect(await terminerEvaluation(ctx("awa", "2027-02-21"), REF, etab, {})).toEqual({ issue: "acceptee", documents: [] });
    p = await plan();
    expect(p).toMatchObject({ statut: "accepte", echeance: null });

    const { documents } = await preparerCloture(ctx("koffi", "2027-02-22"), REF, etab, {});
    const [doc] = await sql<{ v: Record<string, string> }[]>`select donnees->'valeurs' as v from document where id = ${documents[0]!}`;
    expect(doc!.v["plan.actions"]!.split("\n")).toEqual([
      "M1 — Installer un enregistreur avec alarme. (responsable : Responsable qualité ; échéance : 31/03/2027)",
      "M2 — Registre ouvert ; procédure PR-07 rédigée ; formation de l'équipe. (responsable : Pharmacien titulaire ; échéance : 30/09/2027)",
      "m1 — Tarifs affichés à l'accueil.",
    ]);
    expect(doc!.v["plan.suivi"]).toBe("Une inspection de suivi est prévue à compter du 12/07/2027.");
    await expect(preparerCloture(ctx("koffi", "2027-02-22"), REF, etab, {})).rejects.toThrow(/lettre de clôture est préparée/);
    await expect(designerEvaluateur(ctx("koffi", "2027-02-22"), REF, etab, id.koffi!)).resolves.toBeUndefined();

    const cloture = (await plan()).courriers.find((x) => x.nature === "cloture")!;
    const fin = { envoye_le: "2027-02-24", canal: "courrier", suivi: true, suivi_le: "2027-07-12" };
    await expect(cloturerInspection(ctx("koffi", "2027-02-24"), REF, etab, fin)).rejects.toThrow(/attend la signature/);
    await attesterSignature(ctx("marc", "2027-02-23"), REF, etab, cloture.id, { le: "2027-02-23" });
    await expect(cloturerInspection(ctx("koffi", "2027-02-24"), REF, etab, { ...fin, suivi: false })).rejects.toThrow(/au-delà du 12\/07\/2027.*suivi est requise/);
    await expect(cloturerInspection(ctx("awa", "2027-02-24"), REF, etab, fin)).rejects.toBeInstanceOf(Introuvable);
    await cloturerInspection(ctx("koffi", "2027-02-24"), REF, etab, fin);
    p = await plan();
    expect(p).toMatchObject({ statut: "cloture", issue: "plan_accepte", suivi: true, suiviLe: "2027-07-12", cloture: { par: "Koffi Dossou" } });
    expect(p.courriers.map((x) => [x.nature, x.signee?.le ?? null, x.envoi?.le ?? null])).toEqual([
      ["transmission", "2027-01-15", "2027-01-16"],
      ["relance", null, "2027-02-03"],
      ["complement", null, "2027-02-12"],
      ["cloture", "2027-02-23", "2027-02-24"],
    ]);
    expect(Object.fromEntries(await resumeSuites(sql, missionId))).toEqual({ [etab]: { statut: "cloture", echeance: null } });
  });

  it("close, plus rien ne change ; journal intact", async () => {
    const p = await plan();
    await expect(relancer(ctx("koffi", "2027-03-01"), REF, etab, { envoye_le: "2027-03-01", canal: "courriel" })).rejects.toThrow(/a changé entre-temps/);
    await expect(sql`update plan_actions set suivi_le = '2027-08-01' where id = ${p.id}`).rejects.toThrow(/close ne change plus/);
    await expect(sql`delete from plan_actions`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`update courrier_inspection set signee_le = '2027-02-22' where nature = 'cloture'`).rejects.toThrow(/déjà inscrite/);
    await expect(sql`delete from courrier_inspection`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`update reponse_plan set recue_le = '2027-02-01'`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`delete from action_plan`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`truncate reponse_plan cascade`).rejects.toThrow(/ne s'effacent pas/);
    // Un rapport diffusé ne change plus.
    await expect(sql`update rapport_inspection set statut = 'approuve' where mission_id = ${missionId}`).rejects.toThrow(/approuvé ne change plus/);

    const ops = await sql<{ op: string }[]>`
      select details->>'operation' as op from evenement where entite = 'rapport_inspection' and details->>'operation' not like 'rapport_%' or details->>'operation' = 'rapport_diffuse' order by id`;
    expect(ops.map((x) => x.op).filter((x) => !x.startsWith("ecart"))).toEqual([
      "transmission_preparee",
      "courrier_signe",
      "rapport_diffuse",
      "accuse_reception",
      "evaluateur_designe",
      "relance",
      "prolongation",
      "reponse_recue",
      "avis_action",
      "avis_action",
      "avis_action",
      "avis_action",
      "evaluation_terminee",
      "reponse_recue",
      "avis_action",
      "evaluation_terminee",
      "cloture_preparee",
      "evaluateur_designe",
      "courrier_signe",
      "inspection_close",
    ]);
    const docs = await sql<{ n: number }[]>`select count(*)::int as n from evenement where action = 'document_genere' and details->>'modele' like 'inspection\_%'`;
    expect(docs[0]!.n).toBe(5);
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
