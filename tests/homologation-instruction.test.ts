import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  accesParDesignation,
  chargerCompte,
  peutAgirSurEtape,
  peutAttribuer,
  peutDeposerSurDossier,
  peutEcrireSurDossier,
  peutLireDossier,
  peutVoirPiece,
  rolesOuverts,
  type Compte,
  type PorteeDossier,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { verifierJournal } from "@/lib/journal";
import { corbeille, feriesDuPays } from "@/modules/circuits/corbeille";
import { controlerDefinition } from "@/modules/circuits/definition";
import { ajouterMois, finDuree } from "@/modules/circuits/jours-ouvres";
import { publierCircuit, traiterEcheancier } from "@/modules/circuits/moteur";
import { dossiersVisibles } from "@/modules/dossiers/liste";
import { CIRCUIT_AMM_EXEMPLE, ROLES_HOMOLOGATION_EXEMPLE } from "@/modules/homologation/circuit-exemple";
import { ouvrirDemande, payerEtDeposer, type Contexte } from "@/modules/homologation/depot";
import { PARAMETRE_EXEMPLE } from "@/modules/homologation/exemple";
import {
  affecterExperts,
  declarerInterets,
  enregistrerExamen,
  enregistrerRapport,
  etatInstruction,
  prendreRendezVous,
  receptionnerEchantillons,
  repondreAuxQuestions,
  retirerExpert,
  type ContexteInstruction,
} from "@/modules/homologation/instruction";
import {
  controlerExamen,
  controlerRapport,
  controlerReception,
  criteresExamines,
  declencheurSansEchantillons,
  gesteDeLEtape,
  passageCourant,
  piecesExaminees,
  piecesSansNouvelleVersion,
  resumeQuestions,
  type PointExamen,
} from "@/modules/homologation/instruction-regles";
import { enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/homologation/parametrage";
import { controlerParametre } from "@/modules/homologation/regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Instruction d'une demande d'homologation : complétude pièce par pièce,
// questions au demandeur (horloge arrêtée, échéance imposée), trois passages
// puis rejet, rendez-vous et réception des échantillons (sautés quand le type
// n'en attend pas), évaluation administrative et voie, désignation des
// experts — qui ne voient que les dossiers où ils sont désignés —,
// déclaration d'intérêts et rapports.

const AMM = PARAMETRE_EXEMPLE.types[0]!;
const P = PARAMETRE_EXEMPLE;

describe("règles de l'instruction", () => {
  it("le circuit d'exemple porte un geste par étape d'instruction", () => {
    const c = controlerDefinition(CIRCUIT_AMM_EXEMPLE);
    expect(c.ok ? [] : c.erreurs).toEqual([]);
    const gestes = Object.fromEntries(CIRCUIT_AMM_EXEMPLE.etapes.map((e) => [e.code, gesteDeLEtape(CIRCUIT_AMM_EXEMPLE, e.code)]));
    expect(gestes).toMatchObject({
      soumission: null,
      completude: "completude",
      regularisation: "reponse",
      echantillons_rdv: "rendez_vous",
      reception_echantillons: "reception",
      evaluation_admin: "administrative",
      complements_admin: "reponse",
      affectation: "affectation",
      evaluation_technique: "evaluation",
      rapports: null,
      commission: "commission",
      reponse_avis: "reponse_avis",
    });
    expect(declencheurSansEchantillons(CIRCUIT_AMM_EXEMPLE, "echantillons_rdv")).toBe("rendez_vous_pris");
    expect(declencheurSansEchantillons(CIRCUIT_AMM_EXEMPLE, "reception_echantillons")).toBe("echantillons_conformes");
    expect(declencheurSansEchantillons(CIRCUIT_AMM_EXEMPLE, "evaluation_admin")).toBeNull();
  });

  it("durées : mois bornés à la fin du mois, heures en jours ouvrés commencés", () => {
    expect(ajouterMois("2027-01-31", 1)).toBe("2027-02-28");
    expect(ajouterMois("2027-11-30", 3)).toBe("2028-02-29");
    expect(finDuree("2027-01-11", { valeur: 1, unite: "mois" }, new Set())).toBe("2027-02-11");
    expect(finDuree("2027-01-11", { valeur: 7, unite: "jours" }, new Set())).toBe("2027-01-18");
    expect(finDuree("2027-01-15", { valeur: 72, unite: "heures" }, new Set())).toBe("2027-01-20");
    expect(finDuree("2027-01-15", { valeur: 2, unite: "jours_ouvres" }, new Set(["2027-01-18"]))).toBe("2027-01-20");
  });

  it("pièces examinées : les obligatoires, et les facultatives déposées", () => {
    const v = new Map([
      ["Lettre de demande", 1],
      ["Module 5 — bioéquivalence", 2],
    ]);
    const pts = piecesExaminees(AMM, v);
    expect(pts.map((x) => [x.code, x.version])).toEqual([
      ["lettre", 1],
      ["formulaire", null],
      ["rcp_notice", null],
      ["bpf", null],
      ["module3", null],
      ["module5", 2],
    ]);
    expect(piecesExaminees(AMM, new Map()).some((x) => x.code === "module5")).toBe(false);
    expect(criteresExamines(P).map((x) => x.code)).toEqual(["qualite_demandeur", "bpf", "rcp_notice", "etiquetage"]);
  });

  const points: PointExamen[] = [
    { code: "lettre", libelle: "Lettre de demande", version: 1 },
    { code: "module3", libelle: "Module 3 — qualité", version: 1 },
    { code: "bpf", libelle: "Certificat BPF", version: null },
  ];
  const cadre = { passage: 1, passagesMax: 3, voies: P.voies, autorites: new Set(["EMA"]), motifs: new Set(["MODULE3"]), jour: "2027-01-20" };

  it("complétude : chaque pièce statuée ; à compléter, une observation ; absente, jamais conforme", () => {
    const r = controlerExamen(
      "completude",
      points,
      { verdicts: { lettre: { statut: "conforme" }, module3: { statut: "a_completer", observation: "" }, bpf: { statut: "conforme" } } },
      cadre,
    );
    expect(r.ok ? {} : r.erreurs).toEqual({
      module3: "Dire au demandeur ce qui manque ou ce qu'il faut corriger.",
      bpf: "Cette pièce n'a pas été déposée : elle ne peut pas être conforme.",
    });
    expect(controlerExamen("completude", points, { verdicts: { lettre: { statut: "conforme" } } }, cadre)).toMatchObject({
      ok: false,
      erreurs: { module3: "Statuer sur cette pièce.", bpf: "Statuer sur cette pièce." },
    });
  });

  it("des insuffisances : questions au demandeur ; au dernier passage permis, rejet", () => {
    const saisie = {
      verdicts: {
        lettre: { statut: "conforme" },
        module3: { statut: "a_completer", observation: "Stabilité zone IVb manquante" },
        bpf: { statut: "a_completer", observation: "Joindre le certificat" },
      },
      questions: [{ motif: "MODULE3", texte: "Préciser le conditionnement" }, { motif: null, texte: "" }],
    };
    const r = controlerExamen("completude", points, saisie, cadre);
    expect(r.ok && r.examen.conclusion).toBe("questions");
    expect(r.ok && r.examen.questions).toEqual([
      { motif: null, texte: "Stabilité zone IVb manquante", point: "Module 3 — qualité" },
      { motif: null, texte: "Joindre le certificat", point: "Certificat BPF" },
      { motif: "MODULE3", texte: "Préciser le conditionnement", point: null },
    ]);
    expect(r.ok && resumeQuestions(r.examen.questions)).toBe(
      "3 questions au demandeur : Module 3 — qualité : Stabilité zone IVb manquante ; Certificat BPF : Joindre le certificat ; Préciser le conditionnement",
    );
    const dernier = controlerExamen("completude", points, saisie, { ...cadre, passage: 3 });
    expect(dernier.ok && dernier.examen.conclusion).toBe("rejet");
    expect(controlerExamen("completude", points, { ...saisie, questions: [{ motif: "INCONNU", texte: "x" }] }, cadre)).toMatchObject({
      ok: false,
      erreurs: { question_0: "Motif inconnu : choisir dans la liste." },
    });
    expect(passageCourant(0)).toBe(1);
    expect(passageCourant(2)).toBe(3);
  });

  it("évaluation administrative : la voie, et la décision de référence quand la voie l'exige", () => {
    const crit = criteresExamines(P);
    const tous = { verdicts: Object.fromEntries(crit.map((c) => [c.code, { statut: "conforme" }])) };
    expect(controlerExamen("administrative", crit, tous, cadre)).toEqual({ ok: false, erreurs: { voie: "Choisir la voie d'évaluation." } });
    expect(controlerExamen("administrative", crit, { ...tous, voie: "normale" }, cadre)).toMatchObject({ ok: true, examen: { conclusion: "conforme", voie: { code: "normale" }, reference: null } });
    expect(controlerExamen("administrative", crit, { ...tous, voie: "confiance" }, cadre)).toMatchObject({ ok: false, erreurs: { reference: expect.stringContaining("autorité") } });
    expect(controlerExamen("administrative", crit, { ...tous, voie: "confiance", reference: { autorite: "EMA", numero: "EU/1/20/001", date: "2027-02-01" } }, cadre)).toMatchObject({
      ok: false,
      erreurs: { reference: expect.stringContaining("pas dans le futur") },
    });
    expect(controlerExamen("administrative", crit, { ...tous, voie: "confiance", reference: { autorite: "EMA", numero: "EU/1/20/001", date: "2026-11-02" } }, cadre)).toMatchObject({
      ok: true,
      examen: { reference: { autorite: "EMA", numero: "EU/1/20/001", date: "2026-11-02" } },
    });
  });

  it("une réponse attend une nouvelle version de chaque pièce à compléter", () => {
    const verdicts = [
      { code: "lettre", libelle: "Lettre", version: 1, statut: "conforme" as const, observation: "" },
      { code: "m3", libelle: "Module 3", version: 1, statut: "a_completer" as const, observation: "x" },
      { code: "bpf", libelle: "BPF", version: null, statut: "a_completer" as const, observation: "x" },
    ];
    expect(piecesSansNouvelleVersion(verdicts, new Map([["Module 3", 1]]))).toEqual(["Module 3", "BPF"]);
    expect(piecesSansNouvelleVersion(verdicts, new Map([["Module 3", 2], ["BPF", 1]]))).toEqual([]);
  });

  it("réception : conformes avec un emplacement, sinon un motif ; jamais avant le rendez-vous", () => {
    const tous = Object.fromEntries(P.instruction.controles_echantillons.map((c) => [c.code, true]));
    const c = { jour: "2027-01-20", rendezVousPrisLe: "2027-01-15" };
    expect(controlerReception(P, { recu_le: "2027-01-19", controles: tous }, c)).toEqual({ ok: false, erreur: "Indiquer l'emplacement où les échantillons sont conservés." });
    expect(controlerReception(P, { recu_le: "2027-01-19", controles: tous, emplacement: "Échantillothèque A2" }, c)).toMatchObject({ ok: true, conforme: true, emplacement: "Échantillothèque A2" });
    expect(controlerReception(P, { recu_le: "2027-01-19", controles: { ...tous, peremption: false } }, c)).toMatchObject({ ok: false, erreur: expect.stringContaining("nouveaux échantillons") });
    expect(controlerReception(P, { recu_le: "2027-01-19", controles: { ...tous, peremption: false }, observation: "Péremption à 3 mois" }, c)).toMatchObject({
      ok: true,
      conforme: false,
      emplacement: null,
    });
    expect(controlerReception(P, { recu_le: "2027-01-14", controles: tous, emplacement: "A2" }, c)).toMatchObject({ ok: false, erreur: expect.stringContaining("précéder") });
    expect(controlerReception(P, { recu_le: "2027-01-21", controles: tous, emplacement: "A2" }, c)).toMatchObject({ ok: false, erreur: expect.stringContaining("futur") });
  });

  it("rapport d'expert : brouillon libre ; transmis, chaque section appréciée, conclusion et synthèse", () => {
    expect(controlerRapport(P, { sections: { qualite: { appreciation: "satisfaisant" } } }, false)).toMatchObject({ ok: true, conclusion: null });
    const r = controlerRapport(P, { sections: { qualite: { appreciation: "questions" } } }, true);
    expect(r.ok).toBe(false);
    const complet = {
      sections: Object.fromEntries(P.instruction.sections_rapport.map((s) => [s.code, { appreciation: "satisfaisant" }])),
      conclusion: "favorable",
      synthese: "Dossier solide.",
    };
    expect(controlerRapport(P, complet, true)).toMatchObject({ ok: true, conclusion: "favorable", synthese: "Dossier solide." });
  });

  it("les réglages refusent un point de l'instruction en double", () => {
    const p = structuredClone(P);
    p.instruction.criteres.push({ ...p.instruction.criteres[0]! });
    const r = controlerParametre(p);
    expect(r.ok ? [] : r.erreurs).toContain("Critère administratif « qualite_demandeur » en double.");
  });

  it("un expert ne voit et ne fait que les dossiers où il est désigné", () => {
    const expert = { id: "ex", espace: "agents", roles: ["expert_evaluateur"], restreints: new Set(["expert_evaluateur"]), supplee: [], droits: new Set() } as unknown as Compte;
    const d: PorteeDossier = { demandeur_id: "dem", statut: "en_cours", rolesCircuit: new Set(["expert_evaluateur", "collab"]), intervenants: new Set(), fonction: "rs" };
    expect(rolesOuverts(expert)).toEqual([]);
    expect(peutLireDossier(expert, d)).toBe(false);
    expect(peutLireDossier(expert, { ...d, designes: new Set(["ex"]) })).toBe(true);
    const ligne = { role_code: "expert_evaluateur", attribue_a: null, statut: "ouverte" } as never;
    expect(peutAgirSurEtape(expert, d, { code: "evaluation_technique", role: "expert_evaluateur" } as never, ligne)).toBe(false);
  });

  it("désigné, l'expert lit le dossier sans les pièces internes, sans écrire ni déposer", () => {
    const expert = { id: "ex", espace: "agents", roles: ["expert_evaluateur"], restreints: new Set(["expert_evaluateur"]), supplee: [], droits: new Set() } as unknown as Compte;
    const agent = { id: "ag", espace: "agents", roles: ["collab"], restreints: new Set(), supplee: [], droits: new Set() } as unknown as Compte;
    const d: PorteeDossier = {
      demandeur_id: "dem",
      statut: "en_cours",
      rolesCircuit: new Set(["expert_evaluateur", "collab"]),
      intervenants: new Set(["ex", "ag"]),
      designes: new Set(["ex"]),
      fonction: "rs",
    };
    const interne = { origine: "agents", visibilite: "interne", retiree: false } as const;
    const partagee = { origine: "usagers", visibilite: "dossier", retiree: false } as const;
    expect(accesParDesignation(expert, d)).toBe(true);
    expect(peutVoirPiece(expert, d, partagee)).toBe(true);
    expect(peutVoirPiece(expert, d, interne)).toBe(false);
    expect(peutEcrireSurDossier(expert, d)).toBe(false);
    expect(peutDeposerSurDossier(expert, d)).toBe(false);
    // L'agent qui tient un rôle ouvert du circuit garde tout.
    expect(accesParDesignation(agent, d)).toBe(false);
    expect(peutVoirPiece(agent, d, interne)).toBe(true);
    expect(peutEcrireSurDossier(agent, d)).toBe(true);
    // L'étape d'évaluation est commune aux experts désignés : aucun ne la prend pour lui.
    const ouverte = { id: "e", etape_code: "evaluation_technique", role_code: "expert_evaluateur", acteur: "agence", attribue_a: null, date_entree: "2027-01-11" };
    const evaluation = { code: "evaluation_technique", libelle: "Évaluation technique", acteur: "agence", role: "expert_evaluateur" } as never;
    expect(peutAttribuer(expert, evaluation, ouverte as never, "ex")).toBe(false);
  });
});

describe.skipIf(!ESSAI_PG_URL)("instruction d'une demande en base", () => {
  const JOUR = "2027-01-11";
  let sql: Sql;
  let collab: Compte;
  let suivi: Compte;
  let resp: Compte;
  let autre: Compte;
  const experts: Compte[] = [];
  let titulaire: string;
  let repResp: string;
  let amm: string;
  let eua: string;

  const PRODUIT = {
    nom: "Amlodipine Instruction 5 mg",
    forme: "comprimé",
    voie: "orale",
    substances: [{ dci: "Amlodipine", dosage: 5, unite: "mg" }],
    presentations: ["Boîte de 30"],
    code_atc: "C08CA01",
    fabricant: { raison_sociale: "Fabricant d'essai", pays: "in", site: "Site 1" },
  };

  const ctx = (compte: Compte, jour = JOUR): ContexteInstruction & Contexte => ({ sql, compte, jour, adresseIp: "192.0.2.40" });
  const recharger = async (c: Compte, jour = JOUR) => (await chargerCompte(sql, "bj", c.id, jour))!;

  async function creerCompte(espace: "agents" | "usagers", nom: string, role?: string): Promise<Compte> {
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values (${espace}, ${`${nom}@essai.invalid`}, ${nom}, 'Essai') returning id`;
    if (role) await sql`insert into affectation (compte_id, role_id) select ${c!.id}, id from role where code = ${role}`;
    return (await chargerCompte(sql, "bj", c!.id, JOUR))!;
  }

  async function joindre(numero: string, par: Compte, libelles: string[]) {
    const [d] = await sql<{ id: string }[]>`select id from dossier where numero = ${numero}`;
    for (const libelle of libelles) {
      const [p] = await sql<{ id: string }[]>`
        insert into piece (objet_type, objet_id, libelle, origine, visibilite, cree_par)
        values ('dossier', ${d!.id}, ${libelle}, ${par.espace}, 'dossier', ${par.id}) returning id`;
      await nouvelleVersion(p!.id, 1, par);
    }
  }

  async function nouvelleVersion(pieceId: string, numero: number, par: Compte) {
    await sql`
      insert into piece_version (piece_id, numero, nom_fichier, type_mime, taille, sha256, cle_stockage, deposee_par, etat_analyse)
      values (${pieceId}, ${numero}, 'piece.pdf', 'application/pdf', 1024, ${randomBytes(32).toString("hex")}, ${`essai/${randomBytes(8).toString("hex")}`}, ${par.id}, 'saine')`;
  }

  async function etape(numero: string) {
    const [d] = await sql<{ etape_code: string; statut: string; echeance: string | null; jours_arret: number }[]>`
      select d.etape_code, d.statut, e.echeance, d.jours_arret
      from dossier d left join etape_dossier e on e.dossier_id = d.id and e.sortie_le is null
      where d.numero = ${numero}`;
    return d!;
  }

  const verdicts = (codes: string[], sauf: Record<string, string> = {}) => ({
    verdicts: Object.fromEntries(codes.map((c) => [c, sauf[c] ? { statut: "a_completer", observation: sauf[c] } : { statut: "conforme" }])),
  });
  const PIECES_AMM = ["lettre", "formulaire", "rcp_notice", "bpf", "module3"];
  const PIECES_EUA = ["lettre", "justification", "rcp_notice"];
  const CRITERES = P.instruction.criteres.map((c) => c.code);

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_homologation_instruction");
    await sql`insert into role ${sql(ROLES_HOMOLOGATION_EXEMPLE.map((r) => ({ code: r.code, libelle: r.libelle, profil: r.profil, espace: "agents" })))}`;
    collab = await creerCompte("agents", "collab", "collaborateur_homologation");
    suivi = await creerCompte("agents", "suivi", "charge_suivi_homologation");
    for (const n of ["expert1", "expert2", "expert3", "expert4"]) experts.push(await creerCompte("agents", n, "expert_evaluateur"));
    resp = await creerCompte("usagers", "responsable");
    autre = await creerCompte("usagers", "autre");
    const [o] = await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle) values (array['titulaire'], 'Laboratoire d''essai', 'LABESSAI') returning id`;
    titulaire = o!.id;
    const [r] = await sql<{ id: string }[]>`
      insert into representation (organisation_id, compte_id, qualite, produits, reference, cree_par)
      values (${titulaire}, ${resp.id}, 'responsable', null, 'Mandat 2027-01', ${collab.id}) returning id`;
    repResp = r!.id;

    await publierCircuit(sql, { code: "homologation-amm", fonction: "rs", libelle: "Homologation : AMM", definition: CIRCUIT_AMM_EXEMPLE, compteId: suivi.id });
    const qui = { compteId: suivi.id, adresseIp: "192.0.2.40" };
    await ouvrirBrouillon(sql, qui);
    const reglages = structuredClone(PARAMETRE_EXEMPLE);
    reglages.types[0]!.circuit = "homologation-amm";
    reglages.types[4]!.circuit = "homologation-amm";
    await enregistrerBrouillon(sql, 1, reglages);
    await publierBrouillon(sql, qui, 1);

    // Une AMM (échantillons attendus) et une autorisation d'urgence (sans échantillons), déposées le 11/01.
    amm = (await ouvrirDemande(ctx(resp), { typeCode: "amm", representationId: repResp, produit: PRODUIT, formulaire: { responsable: "Dr Essai", site_fabrication: "Site 1" } })).numero;
    await joindre(amm, resp, ["Lettre de demande", "Formulaire de demande", "RCP, notice et étiquetage", "Certificat BPF du site de fabrication", "Module 3 — qualité"]);
    await payerEtDeposer(ctx(resp), amm, { simulation: true });
    eua = (await ouvrirDemande(ctx(resp), { typeCode: "eua", representationId: repResp, produit: { ...PRODUIT, nom: "Vaccin Urgence Essai" } })).numero;
    await joindre(eua, resp, ["Lettre de demande", "Justification de l'urgence", "RCP et notice"]);
    await payerEtDeposer(ctx(resp), eua, { simulation: true });
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("complétude : brouillon, puis questions au demandeur avec l'échéance du type", async () => {
    // Un expert du rôle, sans désignation, ne voit pas la demande ; ni un autre compte du portail.
    await expect(etatInstruction(sql, experts[0]!, amm, JOUR)).rejects.toThrow("Introuvable");
    await expect(etatInstruction(sql, autre, amm, JOUR)).rejects.toThrow("Introuvable");
    expect((await dossiersVisibles(sql, experts[0]!, "en_cours")).map((x) => x.numero)).toEqual([]);

    let e = await etatInstruction(sql, collab, amm, JOUR);
    expect(e).toMatchObject({ geste: "completude", peutAgir: true, passage: 1, passagesMax: 3, brouillon: null });
    expect(e.points.map((x) => [x.code, x.version])).toEqual(PIECES_AMM.map((c) => [c, 1]));
    // Le demandeur voit le geste de l'agence, sans pouvoir le faire.
    expect(await etatInstruction(sql, resp, amm, JOUR)).toMatchObject({ geste: "completude", peutAgir: false, brouillon: null });
    await expect(enregistrerExamen(ctx(resp), amm, "completude", {}, true)).rejects.toThrow("Introuvable");
    await expect(enregistrerExamen(ctx(collab), amm, "regularisation", {}, true)).rejects.toThrow("changé d'étape");

    // Brouillon : rien d'exigé, repris à l'écran.
    expect(await enregistrerExamen(ctx(collab), amm, "completude", verdicts(["lettre"]), false)).toEqual({ ok: true, documents: [], conclusion: null });
    e = await etatInstruction(sql, collab, amm, JOUR);
    expect(e.brouillon?.verdicts.map((v) => [v.code, v.statut])).toEqual([["lettre", "conforme"]]);
    expect(await enregistrerExamen(ctx(collab), amm, "completude", verdicts(["lettre"]), true)).toMatchObject({ ok: false, erreurs: { formulaire: "Statuer sur cette pièce." } });

    const r = await enregistrerExamen(ctx(collab, "2027-01-13"), amm, "completude", verdicts(PIECES_AMM, { module3: "Données de stabilité en zone IVb manquantes" }), true);
    expect(r).toMatchObject({ ok: true, conclusion: "questions" });
    const d = await etape(amm);
    expect(d).toMatchObject({ etape_code: "regularisation", statut: "en_cours", echeance: "2027-02-13" });

    // Le demandeur voit la question (pas les pièces conformes) et la pièce attendue.
    const v = await etatInstruction(sql, resp, amm, "2027-01-13");
    expect(v).toMatchObject({ geste: "reponse", peutAgir: true, passage: 2, piecesAttendues: ["Module 3 — qualité"] });
    expect(v.questionsOuvertes?.questions).toEqual([{ motif: null, texte: "Données de stabilité en zone IVb manquantes", point: "Module 3 — qualité" }]);
    expect(v.examens.flatMap((x) => x.verdicts.map((y) => y.code))).toEqual(["module3"]);
    expect(await sql`select type from notification where compte_id = ${resp.id} and titre like 'Questions%'`).toHaveLength(0); // le demandeur est prévenu par le moteur
  });

  it("la réponse attend la nouvelle version de la pièce, puis le dossier revient à l'examen", async () => {
    expect(await repondreAuxQuestions(ctx(resp, "2027-01-20"), amm, "regularisation", { reponse: "Voici le module 3 complété." })).toMatchObject({
      ok: false,
      erreurs: { pieces: "Déposer une nouvelle version de « Module 3 — qualité » avant de répondre." },
    });
    await expect(repondreAuxQuestions(ctx(autre, "2027-01-20"), amm, "regularisation", { reponse: "Réponse d'un tiers." })).rejects.toThrow("Introuvable");
    const [p] = await sql<{ id: string }[]>`
      select p.id from piece p join dossier d on d.id = p.objet_id where d.numero = ${amm} and p.libelle = 'Module 3 — qualité'`;
    await nouvelleVersion(p!.id, 2, resp);
    expect(await repondreAuxQuestions(ctx(resp, "2027-01-20"), amm, "regularisation", { reponse: "Voici le module 3 complété." })).toEqual({ ok: true, documents: [] });
    expect((await etape(amm)).etape_code).toBe("completude");
    const e = await etatInstruction(sql, collab, amm, "2027-01-20");
    expect(e).toMatchObject({ geste: "completude", passage: 2, questionsOuvertes: null });
    expect(e.points.find((x) => x.code === "module3")?.version).toBe(2);
    expect(e.examens[0]).toMatchObject({ conclusion: "questions", reponse: "Voici le module 3 complété.", jourReponse: "2027-01-20" });
  });

  it("dossier complet, puis rendez-vous et réception des échantillons", async () => {
    expect(await enregistrerExamen(ctx(collab, "2027-01-21"), amm, "completude", verdicts(PIECES_AMM), true)).toMatchObject({ ok: true, conclusion: "conforme" });
    expect((await etape(amm)).etape_code).toBe("echantillons_rdv");

    expect(await prendreRendezVous(ctx(resp, "2027-01-21"), amm, "echantillons_rdv", { rendez_vous: "2027-01-20", lots: "L1" })).toMatchObject({
      ok: false,
      erreurs: { rendez_vous: "Le rendez-vous ne peut pas être dans le passé." },
    });
    expect(await prendreRendezVous(ctx(resp, "2027-01-21"), amm, "echantillons_rdv", { rendez_vous: "2027-01-25", lots: "L1, L2, L3" })).toEqual({ ok: true, documents: [] });
    // L'échéance de la réception part du rendez-vous (deux jours ouvrés).
    const feries = await feriesDuPays(sql);
    expect(await etape(amm)).toMatchObject({ etape_code: "reception_echantillons", echeance: finDuree("2027-01-25", { valeur: 2, unite: "jours_ouvres" }, feries) });

    const tous = Object.fromEntries(P.instruction.controles_echantillons.map((c) => [c.code, true]));
    await expect(receptionnerEchantillons(ctx(resp, "2027-01-25"), amm, "reception_echantillons", {})).rejects.toThrow("Introuvable");
    expect(
      await receptionnerEchantillons(ctx(collab, "2027-01-25"), amm, "reception_echantillons", { recu_le: "2027-01-25", controles: { ...tous, peremption: false }, observation: "Péremption trop proche" }),
    ).toMatchObject({ ok: true, conforme: false });
    expect((await etape(amm)).etape_code).toBe("echantillons_rdv");
    await prendreRendezVous(ctx(resp, "2027-01-26"), amm, "echantillons_rdv", { rendez_vous: "2027-01-27", lots: "L4, L5, L6" });
    expect(
      await receptionnerEchantillons(ctx(collab, "2027-01-27"), amm, "reception_echantillons", { recu_le: "2027-01-27", controles: tous, emplacement: "Échantillothèque A2" }),
    ).toMatchObject({ ok: true, conforme: true });
    expect((await etape(amm)).etape_code).toBe("evaluation_admin");
    const e = await etatInstruction(sql, resp, amm, "2027-01-27");
    expect(e.echantillons.map((x) => [x.lots, x.conforme])).toEqual([
      ["L1, L2, L3", false],
      ["L4, L5, L6", true],
    ]);
  });

  it("évaluation administrative : questions (délai des réglages), réponse, puis recevable par la voie de confiance", async () => {
    expect(await enregistrerExamen(ctx(collab, "2027-01-28"), amm, "evaluation_admin", verdicts(CRITERES, { etiquetage: "Mentions en français manquantes" }), true)).toMatchObject({
      ok: true,
      conclusion: "questions",
    });
    expect(await etape(amm)).toMatchObject({ etape_code: "complements_admin", echeance: finDuree("2027-01-28", P.instruction.reponse_administrative, new Set()) });
    expect((await etatInstruction(sql, resp, amm, "2027-01-28")).piecesAttendues).toEqual([]);
    await repondreAuxQuestions(ctx(resp, "2027-02-01"), amm, "complements_admin", { reponse: "Étiquetage corrigé, joint au dossier." });

    const e = await etatInstruction(sql, collab, amm, "2027-02-02");
    expect(e).toMatchObject({ geste: "administrative", passage: 3 });
    expect(e.autorites.map((x) => x.code)).toContain("EMA");
    const saisie = { ...verdicts(CRITERES), voie: "confiance", reference: { autorite: "EMA", numero: "EU/1/20/001", date: "2026-11-02" } };
    expect(await enregistrerExamen(ctx(collab, "2027-02-02"), amm, "evaluation_admin", { ...saisie, reference: null }, true)).toMatchObject({ ok: false, erreurs: { reference: expect.any(String) } });
    expect(await enregistrerExamen(ctx(collab, "2027-02-02"), amm, "evaluation_admin", saisie, true)).toMatchObject({ ok: true, conclusion: "conforme" });
    expect((await etape(amm)).etape_code).toBe("affectation");
    expect((await etatInstruction(sql, suivi, amm, "2027-02-02")).voie).toEqual({
      code: "confiance",
      libelle: "Confiance réglementaire",
      reference: { autorite: "EMA", numero: "EU/1/20/001", date: "2026-11-02" },
    });
  });

  it("affectation : au plus trois experts, parmi le rôle ; l'échéance vient de la voie", async () => {
    const jour = "2027-02-03";
    const e = await etatInstruction(sql, suivi, amm, jour);
    expect(e).toMatchObject({ geste: "affectation", peutAgir: true });
    expect(e.candidats.map((x) => x.nom).sort()).toEqual(["Essai expert1", "Essai expert2", "Essai expert3", "Essai expert4"]);
    expect((await etatInstruction(sql, collab, amm, jour)).peutAgir).toBe(false);
    await expect(affecterExperts(ctx(collab, jour), amm, "affectation", { experts: [experts[0]!.id] })).rejects.toThrow("Introuvable");
    expect(await affecterExperts(ctx(suivi, jour), amm, "affectation", { experts: experts.map((x) => x.id) })).toEqual({ ok: false, erreurs: { experts: "3 experts au plus sur un dossier." } });
    expect(await affecterExperts(ctx(suivi, jour), amm, "affectation", { experts: [experts[0]!.id, collab.id] })).toEqual({ ok: false, erreurs: { experts: "Choisir parmi les experts proposés." } });

    expect(await affecterExperts(ctx(suivi, jour), amm, "affectation", { experts: experts.slice(0, 3).map((x) => x.id) })).toEqual({ ok: true, documents: [] });
    const echeance = finDuree(jour, { valeur: 5, unite: "jours_ouvres" }, await feriesDuPays(sql));
    expect(await etape(amm)).toMatchObject({ etape_code: "evaluation_technique", echeance });
    expect(await sql`select expert_id, echeance from expertise_homologation order by designe_le, expert_id`).toHaveLength(3);
    expect(await sql`select 1 from notification where compte_id = ${experts[0]!.id} and type = 'attribution'`).toHaveLength(1);
  });

  it("un expert désigné voit le dossier (sans le travail interne de l'agence) ; l'expert non désigné, rien", async () => {
    const jour = "2027-02-04";
    const [e1, , , e4] = await Promise.all(experts.map((x) => recharger(x, jour)));
    const v = await etatInstruction(sql, e1!, amm, jour);
    expect(v).toMatchObject({ geste: "evaluation", peutAgir: true, candidats: [] });
    expect(v.maExpertise?.expertId).toBe(e1!.id);
    expect(v.expertises.map((x) => x.expertId)).toEqual([e1!.id]);
    expect(v.examens.every((x) => x.conclusion !== "conforme" && x.verdicts.every((y) => y.statut !== "conforme"))).toBe(true);
    expect((await dossiersVisibles(sql, e1!, "en_cours")).map((x) => x.numero)).toEqual([amm]);
    expect((await corbeille(sql, e1!, jour)).map((x) => x.numero)).toEqual([amm]);

    await expect(etatInstruction(sql, e4!, amm, jour)).rejects.toThrow("Introuvable");
    expect(await dossiersVisibles(sql, e4!, "en_cours")).toEqual([]);
    expect(await corbeille(sql, e4!, jour)).toEqual([]);
    await expect(declarerInterets(ctx(e4!, jour), amm, { lien: false })).rejects.toThrow("Introuvable");

    // L'échéancier ne relance que les experts désignés.
    await traiterEcheancier(sql, "2027-03-31");
    const relances = await sql<{ compte_id: string }[]>`
      select distinct n.compte_id from notification n join dossier d on d.id = n.dossier_id
      where d.numero = ${amm} and n.type in ('relance', 'depassement')`;
    const ids = relances.map((x) => x.compte_id);
    expect(ids).toEqual(expect.arrayContaining(experts.slice(0, 3).map((x) => x.id)));
    expect(ids).not.toContain(e4!.id);
  });

  it("déclaration d'intérêts, rapports, récusation et retrait ; la dernière évaluation fait avancer le dossier", async () => {
    const jour = "2027-02-05";
    const [e1, e2, e3] = await Promise.all(experts.slice(0, 3).map((x) => recharger(x, jour)));
    await expect(enregistrerRapport(ctx(e1!, jour), amm, {}, false)).rejects.toThrow("Signer d'abord la déclaration d'intérêts.");
    expect(await declarerInterets(ctx(e1!, jour), amm, { lien: true })).toMatchObject({ ok: false, erreurs: { declaration: expect.any(String) } });
    expect(await declarerInterets(ctx(e1!, jour), amm, { lien: false })).toEqual({ ok: true, documents: [], recuse: false });
    await expect(declarerInterets(ctx(e1!, jour), amm, { lien: false })).rejects.toThrow("déjà signée");

    const sections = Object.fromEntries(P.instruction.sections_rapport.map((s) => [s.code, { appreciation: "satisfaisant" }]));
    expect(await enregistrerRapport(ctx(e1!, jour), amm, { sections: { qualite: { appreciation: "satisfaisant" } } }, false)).toEqual({ ok: true, documents: [] });
    expect(await enregistrerRapport(ctx(e1!, jour), amm, { sections }, true)).toMatchObject({ ok: false });
    expect(await enregistrerRapport(ctx(e1!, jour), amm, { sections, conclusion: "favorable", synthese: "Rien à redire." }, true)).toEqual({ ok: true, documents: [] });
    await expect(enregistrerRapport(ctx(e1!, jour), amm, { sections }, false)).rejects.toThrow("déjà transmis");
    expect((await etape(amm)).etape_code).toBe("evaluation_technique");

    // Le deuxième se récuse : il ne voit plus le dossier ; qui l'a désigné est prévenu.
    expect(await declarerInterets(ctx(e2!, jour), amm, { lien: true, declaration: "Consultant du titulaire en 2026." })).toEqual({ ok: true, documents: [], recuse: true });
    await expect(etatInstruction(sql, e2!, amm, jour)).rejects.toThrow("Introuvable");
    expect(await sql`select 1 from notification where compte_id = ${suivi.id} and titre like 'Expert récusé%'`).toHaveLength(1);
    expect((await etape(amm)).etape_code).toBe("evaluation_technique");

    // Le troisième ne rend pas : le suivi le retire, avec un motif ; l'évaluation est alors rendue.
    const x3 = (await etatInstruction(sql, suivi, amm, jour)).expertises.find((x) => x.expertId === e3!.id)!;
    await expect(retirerExpert(ctx(collab, jour), amm, x3.id, "Indisponible")).rejects.toThrow("Introuvable");
    expect(await retirerExpert(ctx(suivi, jour), amm, x3.id, "")).toMatchObject({ ok: false });
    const x1 = (await etatInstruction(sql, suivi, amm, jour)).expertises.find((x) => x.expertId === e1!.id)!;
    await expect(retirerExpert(ctx(suivi, jour), amm, x1.id, "Indisponible")).rejects.toThrow("a transmis son rapport");
    expect(await retirerExpert(ctx(suivi, jour), amm, x3.id, "Indisponible jusqu'en mars")).toEqual({ ok: true, documents: [] });
    expect((await etape(amm)).etape_code).toBe("rapports");
    await expect(etatInstruction(sql, e3!, amm, jour)).rejects.toThrow("Introuvable");

    const s = await etatInstruction(sql, suivi, amm, jour);
    expect(s.expertises.map((x) => [x.expert, x.conclusion, x.lien, x.motifRetrait])).toEqual([
      ["Essai expert1", "favorable", false, null],
      ["Essai expert2", null, true, null],
      ["Essai expert3", null, null, "Indisponible jusqu'en mars"],
    ]);
  });

  it("sans échantillons, le dossier va de la complétude à l'évaluation administrative ; au troisième passage insuffisant, rejet", async () => {
    await enregistrerExamen(ctx(collab, "2027-01-12"), eua, "completude", verdicts(PIECES_EUA, { justification: "Préciser la population visée" }), true);
    expect(await etape(eua)).toMatchObject({ etape_code: "regularisation", echeance: "2027-01-19" });
    const [p] = await sql<{ id: string }[]>`
      select p.id from piece p join dossier d on d.id = p.objet_id where d.numero = ${eua} and p.libelle = 'Justification de l''urgence'`;
    await nouvelleVersion(p!.id, 2, resp);
    await repondreAuxQuestions(ctx(resp, "2027-01-14"), eua, "regularisation", { reponse: "Population précisée." });
    expect(await enregistrerExamen(ctx(collab, "2027-01-15"), eua, "completude", verdicts(PIECES_EUA), true)).toMatchObject({ ok: true, conclusion: "conforme" });
    expect((await etape(eua)).etape_code).toBe("evaluation_admin");
    expect(await sql`select 1 from echantillon_homologation e join dossier d on d.id = e.dossier_id where d.numero = ${eua}`).toHaveLength(0);

    await enregistrerExamen(ctx(collab, "2027-01-18"), eua, "evaluation_admin", verdicts(CRITERES, { bpf: "Certificat BPF expiré" }), true);
    await repondreAuxQuestions(ctx(resp, "2027-01-19"), eua, "complements_admin", { reponse: "Le renouvellement du certificat est en cours." });
    const e = await etatInstruction(sql, collab, eua, "2027-01-20");
    expect(e).toMatchObject({ passage: 3, passagesMax: 3 });
    expect(await enregistrerExamen(ctx(collab, "2027-01-20"), eua, "evaluation_admin", verdicts(CRITERES, { bpf: "Toujours expiré" }), true)).toMatchObject({
      ok: true,
      conclusion: "rejet",
    });
    expect(await etape(eua)).toMatchObject({ etape_code: "rejetee", statut: "clos" });
    const [t] = await sql<{ details: { motif: string; declencheur: string } }[]>`
      select details from evenement where action = 'transition' and details->>'numero' = ${eua} order by id desc limit 1`;
    expect(t!.details).toMatchObject({ declencheur: "rejet_passages", motif: expect.stringContaining("Passage 3 sur 3, toujours non recevable") });
    expect(await sql`select 1 from notification where compte_id = ${resp.id} and type = 'decision'`).not.toHaveLength(0);
  });

  it("examens, échantillons et expertises ne se réécrivent pas ; le journal reste intact", async () => {
    const [x] = await sql<{ id: string }[]>`select id from examen_homologation where conclu_le is not null and reponse is not null limit 1`;
    await expect(sql`update examen_homologation set verdicts = '[]' where id = ${x!.id}`).rejects.toThrow();
    await expect(sql`update examen_homologation set reponse = 'autre' where id = ${x!.id}`).rejects.toThrow();
    await expect(sql`delete from examen_homologation where id = ${x!.id}`).rejects.toThrow();
    const [ech] = await sql<{ id: string }[]>`select id from echantillon_homologation where recu_le is not null limit 1`;
    await expect(sql`update echantillon_homologation set emplacement = 'ailleurs' where id = ${ech!.id}`).rejects.toThrow();
    await expect(sql`delete from echantillon_homologation where id = ${ech!.id}`).rejects.toThrow();
    const [ex] = await sql<{ id: string }[]>`select id from expertise_homologation where transmis_le is not null limit 1`;
    await expect(sql`update expertise_homologation set synthese = 'réécrite' where id = ${ex!.id}`).rejects.toThrow();
    await expect(sql`delete from expertise_homologation where id = ${ex!.id}`).rejects.toThrow();
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
