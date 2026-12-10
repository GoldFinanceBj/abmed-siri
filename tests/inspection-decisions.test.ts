import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, peutDeciderSuites, peutSignerDecisionInspection, peutVoirInspection, peutVoirSuitesPenales, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import { publierCircuit } from "@/modules/circuits/moteur";
import { publierModele } from "@/modules/documents/documents";
import {
  controlerSuite,
  deciderSuivi,
  inspectionsCloses,
  notifierDecision,
  piecesPossibles,
  preparerCertificat,
  preparerDecision,
  classer,
  resumeDecisions,
  retirerDecision,
  signerDecision,
  transmettreSuite,
  type ContexteDecisions,
  type InspectionClose,
} from "@/modules/inspection/decisions";
import {
  controlerSuites,
  echeanceControle,
  exclues,
  incompatibilites,
  MODELES_DECISIONS,
  natureAttendue,
  suiteEnClair,
  suiviProposeLe,
  validiteCertificat,
} from "@/modules/inspection/decisions-regles";
import { PARAMETRE_EXEMPLE } from "@/modules/inspection/exemple";
import { ficheInspection, notesRisque } from "@/modules/inspection/etablissement";
import { candidats, programmerMission, validerMission } from "@/modules/inspection/missions";
import { parapheur } from "@/modules/inspection/parapheur";
import { aProgrammer } from "@/modules/inspection/programmation";
import { ajouterEcart, approuverRapport, enregistrerRapport, ficheRapport, ouvrirRapport, relireRapport, soumettreRapport } from "@/modules/inspection/rapport";
import { controlerParametre, suiteDe, type Parametre } from "@/modules/inspection/regles";
import { attesterSignature, cloturerInspection, envoyerTransmission, ficheSuites, preparerCloture, preparerTransmission } from "@/modules/inspection/suites";
import { MODELES_SUITES } from "@/modules/inspection/suites-regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_MISSION_ESSAI } from "@/tests/donnees-essai";

// Décisions et suites d'une inspection close (IP-POS-0010) : règles pures
// (ce qu'appelle une conclusion, validité du certificat, échéances, contrôle
// des suites et non-cumul), puis le parcours sur base réelle — certificat
// signé et notifié, inspection de suivi décidée qui entre dans « À
// programmer », décision du directeur général retirée puis refaite, suites
// pénales réservées, transmission avec pièces, contrôle ; immuabilité et
// journal.

const P: Parametre = structuredClone(PARAMETRE_EXEMPLE);

describe("règles des décisions", () => {
  it("ce qu'appelle chaque conclusion : réglages, puis teinte ; suivi requis par le plan", () => {
    expect([natureAttendue(P, "conforme", false), natureAttendue(P, "conforme", true), natureAttendue(P, "conforme_suivi", false), natureAttendue(P, "non_conforme", true)]).toEqual([
      "certificat",
      "suivi",
      "suivi",
      "decision",
    ]);
    // Une conclusion inconnue des réglages (réglages modifiés depuis) n'échappe pas à la décision.
    expect(natureAttendue(P, "disparue", false)).toBe("decision");
    const aucune = { ...P, conclusions: P.conclusions.map((c) => (c.code === "conforme" ? { ...c, suite: "aucune" as const } : c)) };
    expect([natureAttendue(aucune, "conforme", false), natureAttendue(aucune, "conforme", true)]).toEqual([null, "suivi"]);
    expect([suiteDe({ niveau: "fait", suite: null }), suiteDe({ niveau: "warn", suite: null }), suiteDe({ niveau: "crit", suite: null }), suiteDe({ niveau: "crit", suite: "suivi" })]).toEqual([
      "certificat",
      "suivi",
      "decision",
      "suivi",
    ]);
  });

  it("dates : suivi proposé, validité du certificat, échéance de contrôle", () => {
    expect(suiviProposeLe(P, "2027-01-12", null, "2027-01-20")).toBe("2027-07-12");
    expect(suiviProposeLe(P, "2027-01-12", "2027-03-01", "2027-01-20")).toBe("2027-03-01");
    expect(suiviProposeLe(P, "2027-01-12", "2027-03-01", "2027-04-02")).toBe("2027-04-02");
    expect(validiteCertificat(P, "2027-03-01")).toEqual({ du: "2027-03-01", au: "2030-02-28" });
    expect(validiteCertificat({ certificat_validite_mois: 12 }, "2027-01-31")).toEqual({ du: "2027-01-31", au: "2028-01-30" });
    expect(echeanceControle("2027-03-10", 15)).toBe("2027-03-25");
    expect(echeanceControle("2027-12-20", 15)).toBe("2028-01-04");
  });

  it("suites : bibliothèque, durée et montant, non-cumul, habilitation pénale", () => {
    const m = "Défaut de chaîne du froid et produits non autorisés.";
    expect(controlerSuites(P, { motivation: "court", suites: [{ code: "avertissement" }] }, false)).toMatchObject({ ok: false, erreur: /fondement et la motivation/ });
    expect(controlerSuites(P, { motivation: m, suites: [] }, false)).toEqual({ ok: false, erreur: "Choisissez au moins une suite." });
    expect(controlerSuites(P, { motivation: m, suites: [{ code: "avertissement" }, { code: "avertissement" }] }, false)).toEqual({ ok: false, erreur: "Une même suite est choisie deux fois." });
    expect(controlerSuites(P, { motivation: m, suites: [{ code: "blame" }] }, false)).toMatchObject({ ok: false, erreur: /plus dans la bibliothèque/ });
    expect(controlerSuites(P, { motivation: m, suites: [{ code: "fermeture_temporaire" }] }, false)).toEqual({ ok: false, erreur: "Fermeture temporaire : indiquez la durée, en jours." });
    expect(controlerSuites(P, { motivation: m, suites: [{ code: "sanction_financiere", montant: "0" }] }, false)).toMatchObject({ ok: false });
    expect(controlerSuites(P, { motivation: m, suites: [{ code: "transmission_procureur" }] }, false)).toEqual({ ok: false, erreur: "Les suites pénales demandent une habilitation que vous n'avez pas." });
    expect(controlerSuites(P, { motivation: m, suites: [{ code: "sanction_financiere", montant: "500000" }, { code: "transmission_procureur" }] }, true)).toEqual({
      ok: false,
      erreur: "« Sanction financière » ne se cumule pas avec « Transmission au procureur de la République » : n'en garder qu'une.",
    });
    const r = controlerSuites(P, { motivation: m, suites: [{ code: "fermeture_temporaire", duree_jours: "30", montant: "12" }, { code: "sanction_financiere", montant: "1 500 000" }] }, false);
    expect(r).toMatchObject({
      ok: true,
      suites: [
        { code: "fermeture_temporaire", duree_jours: 30, montant: null, verification: true, controle_jours: 15, destinataire: "" },
        { code: "sanction_financiere", duree_jours: null, montant: 1_500_000, verification: false, controle_jours: 60 },
      ],
    });
    expect(incompatibilites(P, ["sanction_financiere", "transmission_procureur", "avertissement"])).toEqual([["Sanction financière", "Transmission au procureur de la République"]]);
    expect([...exclues(P, ["transmission_procureur"])]).toEqual(["sanction_financiere"]);
    expect(suiteEnClair({ libelle: "Fermeture temporaire", duree_jours: 1, montant: null })).toBe("Fermeture temporaire (1 jour)");
    expect(suiteEnClair({ libelle: "Sanction financière", duree_jours: null, montant: 500000 })).toMatch(/^Sanction financière \(500\s000 F CFA\)$/u);
  });

  it("réglages des suites contrôlés à la publication", () => {
    const doublon = structuredClone(P);
    doublon.suites.catalogue.push({ ...doublon.suites.catalogue[0]! });
    doublon.suites.incompatibles.push(["avertissement", "avertissement"], ["avertissement", "blame"]);
    const r = controlerParametre(doublon);
    expect(r.ok ? [] : r.erreurs).toEqual(
      expect.arrayContaining(["Suites : « avertissement » en double.", "Incompatibilité 2 : choisir deux suites différentes.", "Incompatibilité 3 : suite « blame » inconnue."]),
    );
    const vide = structuredClone(P);
    vide.suites = { catalogue: [], incompatibles: [] };
    const v = controlerParametre(vide);
    expect(v.ok ? [] : v.erreurs).toContain("Une conclusion appelle une décision du directeur général : la bibliothèque des suites ne peut pas être vide.");
    // D'anciens réglages, sans suites ni suite de conclusion, reçoivent les valeurs par défaut.
    const ancien = structuredClone(P) as Partial<Parametre>;
    delete ancien.suites;
    const a = controlerParametre({ ...ancien, conclusions: P.conclusions.map(({ suite: _, ...c }) => c) });
    expect(a.ok && a.parametre.suites.catalogue.map((x) => x.code)).toEqual(P.suites.catalogue.map((x) => x.code));
    expect(a.ok && a.parametre.conclusions.map((c) => c.suite)).toEqual([null, null, null]);
  });
});

describe.skipIf(!ESSAI_PG_URL)("décisions et suites (base réelle)", () => {
  const JOUR_PROG = "2026-12-09";
  const REF = "MIS 2027-T1-01";
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  const ctx = (k: string, jour: string): ContexteDecisions => ({
    sql,
    compte: c[k]!,
    jour,
    fuseau: "Africa/Porto-Novo",
    adresseIp: "192.0.2.42",
    pays: "bj",
    origine: "https://siri.essai.invalid",
  });
  // A : sans écart (certificat) ; B : un majeur (suivi) ; C : un critique (décision).
  const etab: Record<"A" | "B" | "C", string> = { A: "", B: "", C: "" };
  const rapport: Record<"A" | "B" | "C", string> = { A: "", B: "", C: "" };
  let missionId = "";

  const pret = (documentId: string) =>
    sql`update document set etat = 'pret', cle_stockage = ${`essai/${documentId}.pdf`}, nom_fichier = 'essai.pdf', taille = 1, sha256 = ${"0".repeat(64)}, produit_le = now() where id = ${documentId}`;
  const close = async (k: string, jour: string, x: "A" | "B" | "C") => (await inspectionsCloses(sql, c[k]!, jour, { rapportId: rapport[x] }))[0];

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_inspection_decisions");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('inspecteur', 'Inspecteur', 'agent', 'agents'), ('chef_service', 'Chef de service', 'agent', 'agents'),
        ('directeur_inspection', 'Directeur de l''inspection', 'agent', 'agents'), ('directeur_general', 'Directeur général', 'agent', 'agents'),
        ('directeur_adjoint', 'Directeur adjoint de l''inspection', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.inspecteur!}, 'inspection.programmer'), (${r.inspecteur!}, 'inspection.inspecter'),
      (${r.chef_service!}, 'inspection.relire'), (${r.directeur_inspection!}, 'inspection.valider'),
      (${r.directeur_general!}, 'inspection.lire'), (${r.directeur_general!}, 'inspection.signer'),
      (${r.directeur_adjoint!}, 'inspection.valider'), (${r.directeur_adjoint!}, 'inspection.penal')`;
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'koffi@essai.invalid', 'Dossou', 'Koffi'), ('agents', 'chantal@essai.invalid', 'Hounkpè', 'Chantal'),
        ('agents', 'herve@essai.invalid', 'Agossou', 'Hervé'), ('agents', 'marc@essai.invalid', 'Fictif', 'Marc'),
        ('agents', 'ines@essai.invalid', 'Fictive', 'Inès')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.koffi!}, ${r.inspecteur!}, '2026-01-01'), (${id.chantal!}, ${r.chef_service!}, '2026-01-01'),
      (${id.herve!}, ${r.directeur_inspection!}, '2026-01-01'), (${id.marc!}, ${r.directeur_general!}, '2026-01-01'),
      (${id.ines!}, ${r.directeur_adjoint!}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, "2027-01-13"))!;
    for (const [x, nom] of [
      ["A", "Pharmacie Fictive Conforme"],
      ["B", "Pharmacie Fictive du Suivi"],
      ["C", "Pharmacie Fictive Sanctionnée"],
    ] as const) {
      const [e] = await sql<{ id: string }[]>`
        insert into etablissement (nom, categorie, adresse, commune, responsable_nom, responsable_qualite, niveau_risque)
        values (${nom}, 'OFFICINE', 'Lot 00, quartier fictif', 'Cotonou', 'Dr Fictif', 'Pharmacien titulaire', 'moyen') returning id`;
      etab[x] = e!.id;
    }
    await publierCircuit(sql, { code: "inspection", fonction: "ri", libelle: "Mission d'inspection", definition: CIRCUIT_MISSION_ESSAI, compteId: null });
    await sql`insert into parametre_inspection (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(P)}, now())`;
    for (const [k, code] of Object.entries(MODELES_SUITES)) {
      await publierModele(sql, { code, libelle: `Modèle d'essai (${k})`, fonction: "ri", visibilite: "dossier", gabarit: `<h1>${k}</h1><p>{{etablissement.nom}}</p>`, compteId: null });
    }
    const qui = { compteId: id.koffi!, adresseIp: null };
    await programmerMission(sql, qui, { etablissements: [etab.A, etab.B, etab.C], type: "ROUTINE", equipe: [id.koffi!], debut: "2027-01-11", fin: "2027-01-12", soumettre: true }, JOUR_PROG);
    await validerMission(sql, { compteId: id.herve!, adresseIp: null }, REF, JOUR_PROG);
    missionId = (await sql<{ id: string }[]>`select id from mission where reference = ${REF}`)[0]!.id;

    // Trois rapports approuvés, puis leurs suites closes sans plan accepté (le directeur, motivé).
    const rc = (k: string) => ({ sql, compte: c[k]!, jour: "2027-01-13", fuseau: "Africa/Porto-Novo" });
    const d = { discute: true, discute_le: "2027-01-12", discute_avec: "Dr Fictif, pharmacien titulaire" };
    for (const x of ["A", "B", "C"] as const) {
      await ouvrirRapport(rc("koffi"), REF, etab[x]);
      if (x === "B") await ajouterEcart(rc("koffi"), REF, etab[x], { texte: "BPO", article: "4.2", constat: "Chaîne du froid non surveillée.", gravite: "majeur", motif_gravite: "Activité régulière.", ...d });
      if (x === "C") await ajouterEcart(rc("koffi"), REF, etab[x], { texte: "BPO", article: "5.1", constat: "Produits falsifiés en rayon.", gravite: "critique", motif_gravite: "Risque immédiat pour le patient.", ...d });
      await enregistrerRapport(rc("koffi"), REF, etab[x], { niveau_risque: "moyen", diffusion: "restreinte", motivation: "Conclusion d'essai." });
      await soumettreRapport(rc("koffi"), REF, etab[x]);
      await relireRapport(rc("chantal"), REF, etab[x]);
      await approuverRapport(rc("herve"), REF, etab[x]);
      rapport[x] = (await ficheRapport(sql, missionId, etab[x]))!.id;
      await preparerTransmission(ctx("koffi", "2027-01-14"), REF, etab[x]);
      const lettre = (await ficheSuites(sql, rapport[x]))!.courriers[0]!;
      await attesterSignature(ctx("marc", "2027-01-14"), REF, etab[x], lettre.id, { le: "2027-01-14" });
      await envoyerTransmission(ctx("koffi", "2027-01-15"), REF, etab[x], { envoye_le: "2027-01-15", canal: "main_propre", recu_le: "2027-01-15" });
      await preparerCloture(ctx("herve", "2027-02-10"), REF, etab[x], { motif: "Clôture d'essai sans plan accepté." });
      const cloture = (await ficheSuites(sql, rapport[x]))!.courriers.find((l) => l.nature === "cloture")!;
      await attesterSignature(ctx("marc", "2027-02-10"), REF, etab[x], cloture.id, { le: "2027-02-10" });
      if (x === "A") {
        // Avant la clôture, rien à décider.
        expect(await inspectionsCloses(sql, c.herve!, "2027-02-10")).toEqual([]);
        await expect(preparerCertificat(ctx("herve", "2027-02-10"), rapport.A, {})).rejects.toThrow(/pas encore close/);
      }
      await cloturerInspection(ctx("koffi", "2027-02-11"), REF, etab[x], { envoye_le: "2027-02-11", canal: "courrier", suivi: false, suivi_le: "2027-02-11" });
    }
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("droits : le directeur de l'inspection décide, le directeur général signe, l'habilitation pénale est à part", () => {
    expect([peutDeciderSuites(c.herve!), peutDeciderSuites(c.ines!), peutDeciderSuites(c.koffi!), peutDeciderSuites(c.marc!)]).toEqual([true, true, false, false]);
    expect([peutSignerDecisionInspection(c.marc!), peutSignerDecisionInspection(c.herve!)]).toEqual([true, false]);
    expect([peutVoirSuitesPenales(c.ines!), peutVoirSuitesPenales(c.herve!), peutVoirSuitesPenales(c.marc!)]).toEqual([true, false, false]);
    // L'habilitation pénale seule ouvre l'écran de l'inspection (en lecture).
    const penalSeul: Compte = { ...c.ines!, droits: new Set(["inspection.penal"]) as Compte["droits"] };
    expect(peutVoirInspection(penalSeul)).toBe(true);
  });

  it("inspections closes : la conclusion propagée dit ce qui suit", async () => {
    const l = await inspectionsCloses(sql, c.herve!, "2027-02-12");
    const par = (x: "A" | "B" | "C") => l.find((y) => y.rapportId === rapport[x])!;
    expect(l).toHaveLength(3);
    expect([par("A").attendue, par("B").attendue, par("C").attendue]).toEqual(["certificat", "suivi", "decision"]);
    expect(par("C")).toMatchObject({
      mission: { reference: REF, slug: "2027-T1-01" },
      etablissement: { nom: "Pharmacie Fictive Sanctionnée", commune: "Cotonou" },
      conclusion: { code: "non_conforme", libelle: "Non conforme", niveau: "crit" },
      issue: "sans_plan_accepte",
      decision: null,
      certificatMois: 36,
    });
    expect(par("B").suiviPropose).toBe("2027-07-12");
    expect(par("C").catalogue.map((t) => t.code)).toContain("transmission_procureur");
    expect(await resumeDecisions(sql, "2027-02-12")).toEqual({ rapports: 3, aSigner: 0, aNotifier: 0, controles: 0 });
  });

  it("certificat : préparé par le directeur, signé par le directeur général, valable trois ans, notifié", async () => {
    await expect(preparerCertificat(ctx("koffi", "2027-02-12"), rapport.A, {})).rejects.toBeInstanceOf(Introuvable);
    await expect(preparerCertificat(ctx("herve", "2027-02-12"), rapport.A, {})).rejects.toThrow(/Modèle de document manquant \(inspection_certificat\)/);
    for (const [k, code] of Object.entries(MODELES_DECISIONS)) {
      await publierModele(sql, { code, libelle: `Modèle d'essai (${k})`, fonction: "ri", visibilite: "dossier", gabarit: `<h1>${k}</h1><p>{{etablissement.nom}} — {{decision.suites}} — {{saisine.pieces}}</p>`, compteId: null });
    }
    // La conclusion n'est pas reprise : un classement ou une décision ne remplace pas le certificat.
    await expect(classer(ctx("herve", "2027-02-12"), rapport.A, { motif: "Rien à dire." })).rejects.toThrow(/appelle : certificat de conformité/);
    await expect(preparerDecision(ctx("herve", "2027-02-12"), rapport.A, { motivation: "Une décision pour voir.", suites: [{ code: "avertissement" }] })).rejects.toThrow(/appelle : certificat/);
    const { documents } = await preparerCertificat(ctx("herve", "2027-02-12"), rapport.A, { perimetre: "Officine : dispensation, préparations magistrales." });
    expect(documents).toHaveLength(1);
    await expect(preparerCertificat(ctx("ines", "2027-02-12"), rapport.A, {})).rejects.toThrow(/déjà prise/);
    const [doc] = await sql<{ v: Record<string, string> }[]>`select donnees->'valeurs' as v from document where id = ${documents[0]!}`;
    expect(doc!.v).toMatchObject({ "certificat.perimetre": "Officine : dispensation, préparations magistrales.", "certificat.validite_mois": "36", "etablissement.nom": "Pharmacie Fictive Conforme" });

    let a = (await close("herve", "2027-02-12", "A"))!;
    expect(a.decision).toMatchObject({ nature: "certificat", statut: "preparee", creePar: "Hervé Agossou", signee: null, validite: null, document: { etat: "en_preparation" } });
    const dec = a.decision!.id;
    // Au parapheur du directeur général, et seulement du sien.
    expect((await parapheur(sql, c.marc!, "2027-02-12")).filter((x) => !x.signee).map((x) => [x.genre, x.titre, x.objet])).toEqual([["decision", "Certificat de conformité", "Pharmacie Fictive Conforme"]]);
    expect(await parapheur(sql, c.herve!, "2027-02-12")).toEqual([]);

    await expect(signerDecision(ctx("herve", "2027-02-12"), dec, { le: "2027-02-12" })).rejects.toBeInstanceOf(Introuvable);
    await expect(signerDecision(ctx("marc", "2027-02-12"), dec, { le: "2027-02-13" })).rejects.toThrow(/futur/);
    // La préparation est horodatée par la base (l'heure réelle) : une signature antérieure est refusée.
    await expect(signerDecision(ctx("marc", "2027-02-12"), dec, { le: "2026-01-01" })).rejects.toThrow(/précéder la préparation/);
    await expect(notifierDecision(ctx("herve", "2027-02-12"), dec, { le: "2027-02-12", canal: "courrier" })).rejects.toThrow(/a changé entre-temps/);
    await signerDecision(ctx("marc", "2027-02-15"), dec, { le: "2027-02-15" });
    await expect(signerDecision(ctx("marc", "2027-02-15"), dec, { le: "2027-02-15" })).rejects.toThrow(/a changé entre-temps/);
    await expect(retirerDecision(ctx("herve", "2027-02-15"), dec, { motif: "Erreur de périmètre." })).rejects.toThrow(/a changé entre-temps/);
    await expect(notifierDecision(ctx("herve", "2027-02-16"), dec, { le: "2027-02-14", canal: "courrier" })).rejects.toThrow(/précéder la signature/);
    await expect(notifierDecision(ctx("herve", "2027-02-16"), dec, { le: "2027-02-16", canal: "pigeon" })).rejects.toThrow(/comment la décision/);
    await notifierDecision(ctx("herve", "2027-02-16"), dec, { le: "2027-02-16", canal: "main_propre" });
    a = (await close("herve", "2027-02-16", "A"))!;
    expect(a.decision).toMatchObject({
      statut: "notifiee",
      signee: { le: "2027-02-15", par: "Marc Fictif" },
      notifiee: { le: "2027-02-16", canal: "main_propre", par: "Hervé Agossou" },
      validite: { du: "2027-02-15", au: "2030-02-14" },
      perimetre: "Officine : dispensation, préparations magistrales.",
    });
    expect((await parapheur(sql, c.marc!, "2027-02-16")).map((x) => [x.genre, x.signee?.le ?? null])).toContainEqual(["decision", "2027-02-15"]);
  });

  it("suivi : décidé sans signature, l'établissement entre dans « À programmer »", async () => {
    await expect(deciderSuivi(ctx("koffi", "2027-02-12"), rapport.B, { suivi_le: "2027-07-12" })).rejects.toBeInstanceOf(Introuvable);
    await expect(deciderSuivi(ctx("herve", "2027-02-12"), rapport.B, { suivi_le: "2027-02-01" })).rejects.toThrow(/dans le passé/);
    await expect(preparerCertificat(ctx("herve", "2027-02-12"), rapport.B, {})).rejects.toThrow(/appelle : inspection de suivi/);
    await deciderSuivi(ctx("herve", "2027-02-12"), rapport.B, { suivi_le: "2027-07-12" });
    const b = (await close("herve", "2027-02-12", "B"))!;
    expect(b.decision).toMatchObject({ nature: "suivi", statut: "decidee", suiviLe: "2027-07-12", document: null });
    expect(b.suiviProgramme).toBeNull();
    const l = aProgrammer(P, await candidats(sql, "2027-02-12"), "2027-02-12");
    expect(l[0]).toMatchObject({ id: etab.B, suivi: "2027-07-12", raison: "Inspection de suivi décidée, à partir du 12/07/2027" });
    // Une mission de suivi programmée depuis la décision la retire de la liste.
    await programmerMission(sql, { compteId: id.koffi!, adresseIp: null }, { etablissements: [etab.B], type: "SUIVI", equipe: [id.koffi!], debut: "2027-07-12", fin: "2027-07-12", soumettre: true }, "2027-02-12");
    expect((await candidats(sql, "2027-02-12")).find((x) => x.id === etab.B)?.suivi).toBeNull();
    expect((await close("herve", "2027-02-12", "B"))!.suiviProgramme).toMatchObject({ debut: "2027-07-12" });
  });

  it("décision du directeur général : suites contrôlées, retirée avant signature, refaite, signée, notifiée", async () => {
    const motivation = "Produits falsifiés en rayon : article 5.1 des bonnes pratiques officinales.";
    await expect(preparerDecision(ctx("herve", "2027-02-12"), rapport.C, { motivation, suites: [{ code: "transmission_procureur" }] })).rejects.toThrow(/habilitation/);
    await expect(preparerDecision(ctx("ines", "2027-02-12"), rapport.C, { motivation, suites: [{ code: "sanction_financiere", montant: "500000" }, { code: "transmission_procureur" }] })).rejects.toThrow(
      /ne se cumule pas/,
    );
    const premiere = await preparerDecision(ctx("herve", "2027-02-12"), rapport.C, { motivation, suites: [{ code: "avertissement" }] });
    let x = (await close("herve", "2027-02-12", "C"))!;
    const d1 = x.decision!.id;
    // Le retrait attend que le document soit produit, puis l'annule.
    await expect(retirerDecision(ctx("herve", "2027-02-12"), d1, { motif: "Suites insuffisantes au regard du risque." })).rejects.toThrow(/encore en préparation/);
    await pret(premiere.documents[0]!);
    await expect(retirerDecision(ctx("koffi", "2027-02-12"), d1, { motif: "Pour voir." })).rejects.toBeInstanceOf(Introuvable);
    await expect(retirerDecision(ctx("herve", "2027-02-12"), d1, { motif: "" })).rejects.toThrow(/motif du retrait/);
    await retirerDecision(ctx("herve", "2027-02-12"), d1, { motif: "Suites insuffisantes au regard du risque." });
    const [annule] = await sql<{ motif: string }[]>`select motif_annulation as motif from document where id = ${premiere.documents[0]!}`;
    expect(annule!.motif).toBe("Décision retirée : Suites insuffisantes au regard du risque.");

    const { documents } = await preparerDecision(ctx("ines", "2027-02-13"), rapport.C, {
      motivation,
      suites: [{ code: "fermeture_temporaire", duree_jours: "30" }, { code: "transmission_procureur" }, { code: "saisine_ordre" }],
    });
    const [doc] = await sql<{ v: Record<string, string> }[]>`select donnees->'valeurs' as v from document where id = ${documents[0]!}`;
    expect(doc!.v["decision.motivation"]).toBe(motivation);
    expect(doc!.v["decision.suites"]!.split("\n")).toEqual([
      "Fermeture temporaire (30 jours) — contrôle sous 15 jours après notification",
      "Transmission au procureur de la République — transmise à : Procureur de la République",
      "Saisine de l'Ordre des pharmaciens — transmise à : Ordre des pharmaciens",
    ]);
    await pret(documents[0]!);

    x = (await close("ines", "2027-02-13", "C"))!;
    expect(x.retirees).toHaveLength(1);
    expect(x.retirees[0]).toMatchObject({ statut: "retiree", retrait: { par: "Hervé Agossou", motif: "Suites insuffisantes au regard du risque." } });
    expect(x.decision).toMatchObject({ nature: "decision", statut: "preparee", motivation, creePar: "Inès Fictive" });
    expect(x.decision!.suites.map((s) => [s.code, s.famille, s.restreinte, s.dureeJours, s.destinataire])).toEqual([
      ["fermeture_temporaire", "administrative", false, 30, ""],
      ["transmission_procureur", "penale", false, null, "Procureur de la République"],
      ["saisine_ordre", "disciplinaire", false, null, "Ordre des pharmaciens"],
    ]);
    // Sans l'habilitation, la suite pénale existe mais ne se lit pas.
    const vueHerve = (await close("herve", "2027-02-13", "C"))!.decision!.suites[1]!;
    expect(vueHerve).toMatchObject({ restreinte: true, libelle: "Suite pénale (accès restreint)", destinataire: "" });

    const d2 = x.decision!.id;
    expect(await resumeDecisions(sql, "2027-02-13")).toEqual({ rapports: 0, aSigner: 1, aNotifier: 0, controles: 0 });
    await signerDecision(ctx("marc", "2027-02-14"), d2, { le: "2027-02-14" });
    expect((await close("ines", "2027-02-14", "C"))!.decision).toMatchObject({ statut: "signee", validite: null, signee: { le: "2027-02-14" } });
    await notifierDecision(ctx("herve", "2027-02-15"), d2, { le: "2027-02-15", canal: "courrier" });
    x = (await close("ines", "2027-02-15", "C"))!;
    expect(x.decision!.suites.map((s) => [s.code, s.echeanceControle])).toEqual([
      ["fermeture_temporaire", "2027-03-02"],
      ["transmission_procureur", "2027-05-16"],
      ["saisine_ordre", "2027-05-16"],
    ]);
    // Le contrôle sur place dû entre dans « À programmer ».
    expect((await candidats(sql, "2027-02-15")).find((e) => e.id === etab.C)?.controle).toBe("2027-03-02");
  });

  it("transmission au destinataire extérieur avec ses pièces ; suite pénale réservée ; contrôle", async () => {
    const x = (await close("ines", "2027-02-16", "C")) as InspectionClose;
    const [fermeture, procureur, ordre] = x.decision!.suites;
    const pieces = await piecesPossibles(sql, rapport.C);
    // Rapport, lettres de transmission et de clôture, décision signée ; pas la décision retirée.
    expect(pieces).toHaveLength(4);
    await expect(transmettreSuite(ctx("herve", "2027-02-16"), fermeture!.id, { le: "2027-02-16", pieces: [pieces[0]!.id] })).rejects.toThrow(/ne se transmet pas/);
    await expect(transmettreSuite(ctx("herve", "2027-02-16"), procureur!.id, { le: "2027-02-16", pieces: [pieces[0]!.id] })).rejects.toBeInstanceOf(Introuvable);
    await expect(transmettreSuite(ctx("herve", "2027-02-16"), ordre!.id, { le: "2027-02-16", pieces: [] })).rejects.toThrow(/au moins une pièce/);
    const [autre] = await sql<{ id: string }[]>`select id from document where id <> all(${pieces.map((p) => p.id)}::uuid[]) and annule_le is null limit 1`;
    await expect(transmettreSuite(ctx("herve", "2027-02-16"), ordre!.id, { le: "2027-02-16", pieces: [autre!.id] })).rejects.toThrow(/n'appartient pas à cette inspection/);
    await expect(transmettreSuite(ctx("herve", "2027-02-16"), ordre!.id, { le: "2027-02-13", pieces: [pieces[0]!.id] })).rejects.toThrow(/précéder la signature/);
    const t = await transmettreSuite(ctx("herve", "2027-02-16"), ordre!.id, { le: "2027-02-16", pieces: pieces.map((p) => p.id) });
    const [saisine] = await sql<{ v: Record<string, string> }[]>`select donnees->'valeurs' as v from document where id = ${t.documents[0]!}`;
    expect(saisine!.v).toMatchObject({ "saisine.destinataire": "Ordre des pharmaciens", "saisine.suite": "Saisine de l'Ordre des pharmaciens", "decision.signee_le": "14/02/2027" });
    expect(saisine!.v["saisine.pieces"]!.split("\n")).toHaveLength(4);
    await expect(transmettreSuite(ctx("herve", "2027-02-16"), ordre!.id, { le: "2027-02-16", pieces: [pieces[0]!.id] })).rejects.toThrow(/déjà transmise/);
    await transmettreSuite(ctx("ines", "2027-02-16"), procureur!.id, { le: "2027-02-16", pieces: [pieces[0]!.id] });

    await expect(controlerSuite(ctx("herve", "2027-03-02"), procureur!.id, { le: "2027-03-02", resultat: "executee" })).rejects.toBeInstanceOf(Introuvable);
    await expect(controlerSuite(ctx("herve", "2027-03-02"), fermeture!.id, { le: "2027-03-02", resultat: "non_executee" })).rejects.toThrow(/Décrivez ce qui n'est pas mis en œuvre/);
    await expect(controlerSuite(ctx("herve", "2027-03-02"), fermeture!.id, { le: "2027-02-14", resultat: "executee" })).rejects.toThrow(/précéder la notification/);
    expect(await controlerSuite(ctx("herve", "2027-03-02"), fermeture!.id, { le: "2027-03-02", resultat: "executee", observation: "Officine fermée, scellés en place." })).toBe("executee");
    await expect(controlerSuite(ctx("herve", "2027-03-02"), fermeture!.id, { le: "2027-03-02", resultat: "executee" })).rejects.toThrow(/déjà inscrit/);
    const y = (await close("ines", "2027-03-02", "C"))!;
    expect(y.decision!.suites.map((s) => [s.code, s.transmission?.pieces.length ?? 0, s.controle?.resultat ?? null])).toEqual([
      ["fermeture_temporaire", 0, "executee"],
      ["transmission_procureur", 1, null],
      ["saisine_ordre", 4, null],
    ]);
    expect((await candidats(sql, "2027-03-02")).find((e) => e.id === etab.C)?.controle).toBeNull();
  });

  it("fiche d'inspection : note calculée depuis le dernier rapport approuvé, conformité, certificat, historique, suites", async () => {
    const jour = "2027-03-02";
    // Les écarts du dernier rapport approuvé accompagnent chaque candidat ; leurs poids sont nuls dans l'exemple.
    const cand = await candidats(sql, jour);
    expect([etab.A, etab.B, etab.C].map((x) => cand.find((e) => e.id === x)?.ecarts)).toEqual([
      { critiques: 0, majeurs: 0 },
      { critiques: 0, majeurs: 1 },
      { critiques: 1, majeurs: 0 },
    ]);
    const pese = structuredClone(P);
    pese.risque.poids_critique = 1.5;
    pese.risque.poids_majeur = 0.5;
    const notes = aProgrammer(pese, cand, "2029-06-01").map((e) => [e.id, e.note]);
    expect(notes).toEqual(expect.arrayContaining([[etab.C, 4.3]]));

    // Réservée à l'inspection.
    const sansDroit: Compte = { ...c.koffi!, droits: new Set() as Compte["droits"] };
    await expect(ficheInspection(sql, sansDroit, etab.C, jour)).rejects.toBeInstanceOf(Introuvable);
    await expect(ficheInspection(sql, c.herve!, "pas-un-identifiant", jour)).rejects.toBeInstanceOf(Introuvable);
    await expect(ficheInspection(sql, c.herve!, "00000000-0000-0000-0000-000000000000", jour)).rejects.toBeInstanceOf(Introuvable);

    const fc = await ficheInspection(sql, c.herve!, etab.C, jour);
    expect(fc.etablissement).toMatchObject({ nom: "Pharmacie Fictive Sanctionnée", commune: "Cotonou", responsable: "Dr Fictif, Pharmacien titulaire" });
    expect(fc.risque).toMatchObject({
      niveau: "moyen",
      note: 2.8,
      facteurs: [{ libelle: "Niveau de risque moyen", points: 2.8 }],
      ecartsSansPoids: true,
      source: { reference: REF, slug: "2027-T1-01" },
      periodiciteMois: 24,
      due: "2029-01-12",
    });
    expect(fc.derniere).toBe("2027-01-12");
    expect(fc.conformite).toEqual({ libelle: "Non conforme", niveau: "crit", reference: REF, slug: "2027-T1-01" });
    expect(fc.certificat).toBeNull();
    expect(fc.inspections).toEqual([
      {
        reference: REF,
        slug: "2027-T1-01",
        type: "ROUTINE",
        debut: "2027-01-11",
        fin: "2027-01-12",
        statut: "validee",
        // Diffusé : la lettre de transmission est partie.
        rapport: { statut: "diffuse", conclusion: { libelle: "Non conforme", niveau: "crit" }, niveauRisque: "moyen", critiques: 1, majeurs: 0, mineurs: 0 },
      },
    ]);
    expect(fc.ouverts).toMatchObject({ decisions: [], plans: [], mesures: [], suivi: null });
    // Suites encore à contrôler : la pénale ne se compte qu'avec l'habilitation.
    expect(fc.ouverts.controles.map((x) => [x.libelle, x.echeance])).toEqual([["Saisine de l'Ordre des pharmaciens", "2027-05-16"]]);
    expect((await ficheInspection(sql, c.ines!, etab.C, jour)).ouverts.controles.map((x) => x.libelle)).toEqual([
      "Transmission au procureur de la République",
      "Saisine de l'Ordre des pharmaciens",
    ]);
    expect([fc.signalements, fc.importations]).toEqual([[], []]);

    // Conforme : certificat notifié et valable.
    const fa = await ficheInspection(sql, c.herve!, etab.A, jour);
    expect(fa.conformite).toMatchObject({ libelle: "Conforme", niveau: "fait" });
    expect(fa.certificat).toMatchObject({ reference: REF });
    expect(fa.certificat!.valideAu > jour).toBe(true);
    // Suivi décidé puis programmé : la mission à venir, plus de suivi en attente.
    const fb = await ficheInspection(sql, c.herve!, etab.B, jour);
    expect(fb.aVenir).toMatchObject({ debut: "2027-07-12", fin: "2027-07-12" });
    expect(fb.ouverts.suivi).toBeNull();
    expect(fb.inspections.map((x) => [x.type, x.rapport?.statut ?? null])).toEqual([
      ["SUIVI", null],
      ["ROUTINE", "diffuse"],
    ]);

    // La colonne « Risque » du répertoire.
    const n = await notesRisque(sql, [etab.A, etab.B, etab.C]);
    expect([...n.values()].map((x) => [x.niveau, x.libelle, x.note])).toEqual([
      ["moyen", "Moyen", 2.8],
      ["moyen", "Moyen", 2.8],
      ["moyen", "Moyen", 2.8],
    ]);
    expect((await notesRisque(sql, [])).size).toBe(0);
  });

  it("immuable en base ; journal intact", async () => {
    const [d] = await sql<{ id: string }[]>`select id from decision_inspection where rapport_id = ${rapport.C} and statut = 'notifiee'`;
    await expect(sql`update decision_inspection set motivation = 'Autre motivation, réécrite.' where id = ${d!.id}`).rejects.toThrow();
    await expect(sql`update decision_inspection set statut = 'retiree' where id = ${d!.id}`).rejects.toThrow();
    await expect(sql`delete from decision_inspection where id = ${d!.id}`).rejects.toThrow();
    await expect(sql`truncate decision_inspection cascade`).rejects.toThrow(/ne s'effacent pas/);
    await expect(sql`update suite_decision set libelle = 'Avertissement' where decision_id = ${d!.id}`).rejects.toThrow();
    await expect(sql`update suite_decision set controle_le = '2027-03-03' where decision_id = ${d!.id} and code = 'fermeture_temporaire'`).rejects.toThrow();
    await expect(sql`delete from suite_decision`).rejects.toThrow();
    // Une suite ne s'ajoute pas à une décision déjà signée.
    await expect(
      sql`insert into suite_decision (decision_id, code, famille, libelle, destinataire, verification, controle_jours) values (${d!.id}, 'avertissement', 'administrative', 'Avertissement', '', false, 30)`,
    ).rejects.toThrow();

    const ops = await sql<{ op: string }[]>`
      select details->>'operation' as op from evenement
      where entite = 'rapport_inspection' and details->>'operation' in
        ('certificat_prepare', 'decision_preparee', 'suivi_decide', 'classement', 'decision_signee', 'decision_notifiee', 'decision_retiree', 'suite_transmise', 'suite_controlee')
      order by id`;
    expect(ops.map((x) => x.op)).toEqual([
      "certificat_prepare",
      "decision_signee",
      "decision_notifiee",
      "suivi_decide",
      "decision_preparee",
      "decision_retiree",
      "decision_preparee",
      "decision_signee",
      "decision_notifiee",
      "suite_transmise",
      "suite_transmise",
      "suite_controlee",
    ]);
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
