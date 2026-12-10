import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  chargerCompte,
  peutDeposerPourTitulaire,
  peutGererCollaborateurs,
  peutLireDossier,
  peutPreparerDemande,
  type Compte,
  type PorteeDossier,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import type { Droit } from "@/lib/droits";
import { verifierJournal } from "@/lib/journal";
import { controlerDefinition, type Definition } from "@/modules/circuits/definition";
import { dossiersDuDemandeur } from "@/modules/circuits/corbeille";
import { publierCircuit } from "@/modules/circuits/moteur";
import { CIRCUIT_AMM_EXEMPLE } from "@/modules/homologation/circuit-exemple";
import {
  doublons,
  enregistrerDemande,
  enregistrerQuittance,
  etatDemande,
  ouvrirDemande,
  payerEtDeposer,
  reglagePaiement,
  representationsDuCompte,
  typesAuDepot,
  type Contexte,
} from "@/modules/homologation/depot";
import {
  circuitPretAuDepot,
  cleComposition,
  controlerFormulaire,
  controlerProduit,
  manquesAuDepot,
  normaliserNom,
  objetDeLaDemande,
  piecesAttendues,
  referencePaiement,
  ressemble,
} from "@/modules/homologation/depot-regles";
import { PARAMETRE_EXEMPLE } from "@/modules/homologation/exemple";
import { enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/homologation/parametrage";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Dépôt d'une demande d'homologation : le demandeur agit pour le titulaire
// sous une représentation, joint les pièces attendues, complète le
// formulaire, paie et dépose ; SIRI fait alors franchir l'étape initiale du
// circuit (déclencheur « demande_deposee »). Une demande reçue sur papier
// suit le même chemin, la redevance réglée à l'agence (quittance).

const PRODUIT = {
  nom: "Amlodipine Essai 5 mg",
  forme: "comprimé",
  voie: "orale",
  substances: [{ dci: "Amlodipine", dosage: 5, unite: "mg" }],
  presentations: ["Boîte de 30"],
  code_atc: "c08ca01",
  fabricant: { raison_sociale: "Fabricant d'essai", pays: "in", site: "Site 1" },
};

describe("règles du dépôt", () => {
  it("le circuit d'exemple est valide et se prête au dépôt", () => {
    const c = controlerDefinition(CIRCUIT_AMM_EXEMPLE);
    expect(c.ok ? [] : c.erreurs).toEqual([]);
    expect(circuitPretAuDepot(CIRCUIT_AMM_EXEMPLE, "rs")).toBeNull();
    expect(circuitPretAuDepot(CIRCUIT_AMM_EXEMPLE, "ri")).toBe("son circuit n'est pas un circuit de l'homologation");
    const agence: Definition = structuredClone(CIRCUIT_AMM_EXEMPLE);
    agence.initiale = "completude";
    expect(circuitPretAuDepot(agence, "rs")).toBe("l'étape initiale de son circuit n'est pas à la main du demandeur");
    const manuel: Definition = structuredClone(CIRCUIT_AMM_EXEMPLE);
    delete manuel.transitions[0]!.declencheur;
    expect(circuitPretAuDepot(manuel, "rs")).toBe("aucune suite de l'étape initiale ne suit le déclencheur « Demande déposée »");
  });

  it("contrôle l'identification du produit, champ par champ", () => {
    const r = controlerProduit(PRODUIT);
    expect(r.ok && r.produit).toMatchObject({ code_atc: "C08CA01", fabricant: { pays: "IN" } });
    const e = controlerProduit({ ...PRODUIT, nom: "A", substances: [], fabricant: { raison_sociale: "F", pays: "Inde" } });
    expect(e.ok ? {} : e.erreurs).toEqual({
      nom: "Au moins 2 caractères.",
      substances: "Au moins une substance active.",
      "fabricant.raison_sociale": "Au moins 2 caractères.",
      "fabricant.pays": "Pays : code à deux lettres (FR, IN, BJ…).",
    });
  });

  it("contrôle le formulaire du type : brouillon libre, dépôt complet", () => {
    const t = {
      champs: [
        { code: "resp", libelle: "Responsable", nature: "texte" as const, liste: null, obligatoire: true, aide: "" },
        { code: "nb", libelle: "Nombre de lots", nature: "nombre" as const, liste: null, obligatoire: false, aide: "" },
        { code: "le", libelle: "Date", nature: "date" as const, liste: null, obligatoire: false, aide: "" },
        { code: "gen", libelle: "Générique", nature: "oui_non" as const, liste: null, obligatoire: false, aide: "" },
        { code: "voie", libelle: "Voie", nature: "liste" as const, liste: "voies", obligatoire: false, aide: "" },
      ],
    };
    const listes = new Map([["voies", new Set(["orale"])]]);
    expect(controlerFormulaire(t, {}, listes, false)).toEqual({ valeurs: { resp: null, nb: null, le: null, gen: false, voie: null }, erreurs: {} });
    expect(controlerFormulaire(t, {}, listes, true).erreurs).toEqual({ resp: "« Responsable » est obligatoire." });
    expect(controlerFormulaire(t, { resp: " A ", nb: "1 200,5", le: "2027-01-11", gen: "on", voie: "orale", inconnu: "x" }, listes, true)).toEqual({
      valeurs: { resp: "A", nb: 1200.5, le: "2027-01-11", gen: true, voie: "orale" },
      erreurs: {},
    });
    expect(controlerFormulaire(t, { nb: "beaucoup", le: "11/01/2027", voie: "rectale" }, listes, false).erreurs).toEqual({
      nb: "« Nombre de lots » : un nombre.",
      le: "« Date » : une date.",
      voie: "« Voie » : choisir dans la liste.",
    });
  });

  it("dit ce qui manque pour déposer, pièces et session comprises", () => {
    const amm = PARAMETRE_EXEMPLE.types[0]!;
    const pieces = piecesAttendues(amm, [
      { libelle: "Lettre de demande", saine_ou_en_attente: true, infectee: false },
      { libelle: "Formulaire de demande", saine_ou_en_attente: false, infectee: true },
      { libelle: "RCP, notice et étiquetage", saine_ou_en_attente: true, infectee: false },
      { libelle: "Certificat BPF du site de fabrication", saine_ou_en_attente: true, infectee: false },
    ]);
    expect(pieces.map((p) => [p.code, p.deposee, p.infectee])).toEqual([
      ["lettre", true, false],
      ["formulaire", false, true],
      ["rcp_notice", true, false],
      ["bpf", true, false],
      ["module3", false, false],
      ["module5", false, false],
    ]);
    const m = (jour: string) =>
      manquesAuDepot({ type: amm, parametre: PARAMETRE_EXEMPLE, jour, pieces, erreursFormulaire: { resp: "« Responsable » est obligatoire." }, produitValide: false });
    expect(m("2026-12-09")).toEqual([
      "Compléter l'identification du produit.",
      "« Responsable » est obligatoire.",
      "« Formulaire de demande » : le fichier a été refusé par l'antivirus, en déposer un autre.",
      "Joindre « Module 3 — qualité ».",
      "Ce type de demande se dépose pendant une session : la prochaine (Session de janvier 2027) ouvre le 04/01/2027.",
    ]);
    expect(m("2027-01-11")).toHaveLength(4);
  });

  it("rapproche un produit déjà connu : même nom, ou même composition et même forme", () => {
    expect(normaliserNom("  Amlodipine-ÉSSAI  5mg ")).toBe("amlodipine essai 5mg");
    expect(cleComposition([{ dci: "Valsartan", dosage: 80, unite: "mg" }, { dci: "Amlodipine", dosage: 5, unite: "MG" }])).toBe("amlodipine 5 mg + valsartan 80 mg");
    const p = controlerProduit(PRODUIT);
    if (!p.ok) throw new Error("produit d'essai invalide");
    expect(ressemble(p.produit, { nom: "AMLODIPINE essai 5 MG", forme: null, substances: [] })).toBe(true);
    expect(ressemble(p.produit, { nom: "Amlo-Bénin", forme: "Comprimé", substances: [{ dci: "amlodipine", dosage: 5, unite: "mg" }] })).toBe(true);
    expect(ressemble(p.produit, { nom: "Amlo-Bénin", forme: "gélule", substances: [{ dci: "amlodipine", dosage: 5, unite: "mg" }] })).toBe(false);
    expect(ressemble(p.produit, { nom: "Amlo-Bénin", forme: "comprimé", substances: [{ dci: "amlodipine", dosage: 10, unite: "mg" }] })).toBe(false);
    expect(objetDeLaDemande({ libelle: "Autorisation de mise sur le marché" }, p.produit)).toBe("Autorisation de mise sur le marché — Amlodipine Essai 5 mg, comprimé");
    expect(referencePaiement("RS-2027-00042", "redevance", 1)).toBe("RS-2027-00042-R1");
    expect(referencePaiement("RS-2027-00042", "penalite", 2)).toBe("RS-2027-00042-P2");
  });

  it("le paiement simulé n'existe jamais en production", () => {
    expect(reglagePaiement({ SIRI_PAIEMENT_SIMULATION: "1", NODE_ENV: "development" }).simulation).toBe(true);
    expect(reglagePaiement({ SIRI_PAIEMENT_SIMULATION: "1", NODE_ENV: "production" }).simulation).toBe(false);
    expect(reglagePaiement({}).simulation).toBe(false);
  });
});

describe("droits du dépôt", () => {
  const compte = (id: string, espace: "agents" | "usagers", droits: Droit[] = []): Compte => ({
    id, pays: "bj", espace, courriel: `${id}@x.invalid`, nom: id, prenom: null, roles: [], supplee: [], droits: new Set(droits), profils: new Set(),
  });
  const maintenant = new Date("2027-01-11T10:00:00Z");
  const rep = { compte_id: "col", qualite: "collaborateur" as const, debut: new Date("2027-01-01T00:00:00Z"), fin: null };

  it("on agit pour un titulaire sous sa propre représentation, en cours", () => {
    const col = compte("col", "usagers");
    expect(peutDeposerPourTitulaire(col, rep, maintenant)).toBe(true);
    expect(peutDeposerPourTitulaire(compte("autre", "usagers"), rep, maintenant)).toBe(false);
    expect(peutDeposerPourTitulaire(col, { ...rep, fin: new Date("2027-01-11T09:00:00Z") }, maintenant)).toBe(false);
    expect(peutDeposerPourTitulaire(col, { ...rep, debut: new Date("2027-02-01T00:00:00Z") }, maintenant)).toBe(false);
    expect(peutDeposerPourTitulaire(compte("col", "agents"), rep, maintenant)).toBe(false);
    expect(peutGererCollaborateurs(col, rep, maintenant)).toBe(false);
    expect(peutGererCollaborateurs(col, { ...rep, qualite: "responsable" }, maintenant)).toBe(true);
  });

  it("les représentants suivent le dossier comme son demandeur ; un agent ne prépare que ce qu'il a reçu hors plateforme", () => {
    const d: PorteeDossier = { demandeur_id: "dem", statut: "en_cours", rolesCircuit: new Set(), intervenants: new Set(["ag"]), fonction: "rs", representants: new Set(["col"]) };
    expect(peutLireDossier(compte("col", "usagers"), d)).toBe(true);
    expect(peutLireDossier(compte("autre", "usagers"), d)).toBe(false);
    // Le demandeur dont la représentation a pris fin ne suit plus le dossier du titulaire.
    expect(peutLireDossier(compte("dem", "usagers"), d)).toBe(false);
    expect(peutLireDossier(compte("dem", "usagers"), { ...d, representants: undefined })).toBe(true);
    expect(peutPreparerDemande(compte("col", "usagers"), d, "portail")).toBe(true);
    expect(peutPreparerDemande(compte("col", "usagers"), { ...d, statut: "clos" }, "portail")).toBe(false);
    const ag = compte("ag", "agents", ["dossiers.ouvrir"]);
    expect(peutPreparerDemande(ag, d, "hors_plateforme")).toBe(true);
    expect(peutPreparerDemande(ag, d, "portail")).toBe(false);
    expect(peutPreparerDemande(compte("ag", "agents"), d, "hors_plateforme")).toBe(false);
  });
});

describe.skipIf(!ESSAI_PG_URL)("dépôt d'une demande en base", () => {
  const JOUR = "2027-01-11"; // pendant la session de janvier 2027 de l'exemple
  let sql: Sql;
  let agent: Compte;
  let lecteur: Compte;
  let resp: Compte;
  let collab: Compte;
  let autre: Compte;
  let titulaire: string;
  let concurrent: string;
  let repResp: string;
  let repCollab: string;
  let produitConnu: string;
  let ammConnue: string;

  const ctx = (compte: Compte): Contexte => ({ sql, compte, jour: JOUR, adresseIp: "192.0.2.20" });

  async function creerCompte(espace: "agents" | "usagers", nom: string, droits: Droit[] = []): Promise<Compte> {
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values (${espace}, ${`${nom}@essai.invalid`}, ${nom}, 'Essai') returning id`;
    if (droits.length) {
      const [r] = await sql<{ id: string }[]>`
        insert into role (code, libelle, profil, espace) values (${`role_${nom}`}, ${`Rôle ${nom}`}, 'agent', ${espace}) returning id`;
      await sql`insert into role_droit ${sql(droits.map((droit) => ({ role_id: r!.id, droit })))}`;
      await sql`insert into affectation (compte_id, role_id) values (${c!.id}, ${r!.id})`;
    }
    return (await chargerCompte(sql, "bj", c!.id, JOUR))!;
  }

  async function joindre(numero: string, par: Compte, libelles: string[], etat: "saine" | "infectee" = "saine") {
    const [d] = await sql<{ id: string }[]>`select id from dossier where numero = ${numero}`;
    for (const libelle of libelles) {
      const [p] = await sql<{ id: string }[]>`
        insert into piece (objet_type, objet_id, libelle, origine, visibilite, cree_par)
        values ('dossier', ${d!.id}, ${libelle}, ${par.espace}, 'dossier', ${par.id}) returning id`;
      await sql`
        insert into piece_version (piece_id, numero, nom_fichier, type_mime, taille, sha256, cle_stockage, deposee_par, etat_analyse)
        values (${p!.id}, 1, 'piece.pdf', 'application/pdf', 1024, ${randomBytes(32).toString("hex")}, ${`essai/${randomBytes(8).toString("hex")}`}, ${par.id}, ${etat})`;
    }
  }

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_homologation_depot");
    agent = await creerCompte("agents", "guichet", ["dossiers.ouvrir", "homologation.quittances", "homologation.representants"]);
    lecteur = await creerCompte("agents", "lecteur", ["dossiers.ouvrir"]);
    resp = await creerCompte("usagers", "responsable");
    collab = await creerCompte("usagers", "collaborateur");
    autre = await creerCompte("usagers", "autre");

    [titulaire, concurrent] = (await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle)
      values (array['titulaire'], 'Laboratoire d''essai', 'LABESSAI'), (array['titulaire'], 'Concurrent d''essai', 'CONC')
      returning id`).map((x) => x.id) as [string, string];
    const [p] = await sql<{ id: string }[]>`
      insert into produit (nom, forme, titulaire_id) values ('Paracétamol Essai 500 mg', 'comprimé', ${titulaire}) returning id`;
    produitConnu = p!.id;
    await sql`insert into produit_substance (produit_id, rang, dci, dosage, unite) values (${produitConnu}, 1, 'Paracétamol', 500, 'mg')`;
    const [a] = await sql<{ id: string }[]>`
      insert into autorisation (type, numero, organisation_id, produit_id, statut)
      values ('amm', 'AMM-ESSAI-001', ${titulaire}, ${produitConnu}, 'valide') returning id`;
    ammConnue = a!.id;

    // Le responsable représente tout le titulaire ; le collaborateur, ce seul produit.
    [repResp, repCollab] = (await sql<{ id: string }[]>`
      insert into representation (organisation_id, compte_id, qualite, produits, reference, cree_par)
      values (${titulaire}, ${resp.id}, 'responsable', null, 'Mandat 2027-01', ${agent.id}),
             (${titulaire}, ${collab.id}, 'collaborateur', ${[produitConnu]}::uuid[], null, ${agent.id})
      returning id`).map((x) => x.id) as [string, string];

    // Circuit d'exemple, publié, puis réglages qui le citent.
    await publierCircuit(sql, { code: "homologation-amm", fonction: "rs", libelle: "Homologation : AMM", definition: CIRCUIT_AMM_EXEMPLE, compteId: agent.id });
    const qui = { compteId: agent.id, adresseIp: "192.0.2.20" };
    await ouvrirBrouillon(sql, qui);
    const reglages = structuredClone(PARAMETRE_EXEMPLE);
    reglages.types[0]!.circuit = "homologation-amm";
    reglages.types[1]!.circuit = "homologation-amm";
    await enregistrerBrouillon(sql, 1, reglages);
    await publierBrouillon(sql, qui, 1);
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("dit quels types s'ouvrent, et pourquoi les autres non", async () => {
    const { version, types } = await typesAuDepot(sql, JOUR, "portail");
    expect(version?.numero).toBe(1);
    expect(types.map((t) => [t.type.code, t.ferme])).toEqual([
      ["amm", null],
      ["renouvellement", null],
      ["variation", "l'agence n'a pas fini de le régler (aucun circuit)"],
      ["prix", "l'agence n'a pas fini de le régler (aucun circuit)"],
      ["eua", "l'agence n'a pas fini de le régler (aucun circuit)"],
      // Seule mesure que le titulaire demande lui-même ; les autres se prennent d'office.
      ["arret_commercialisation", "l'agence n'a pas fini de le régler (aucun circuit)"],
    ]);
    expect(types[0]!.session?.ouverte?.libelle).toBe("Session de janvier 2027");
    expect((await representationsDuCompte(sql, resp.id)).map((r) => [r.organisation, r.qualite])).toEqual([["LABESSAI", "responsable"]]);
    expect(await representationsDuCompte(sql, autre.id)).toEqual([]);
  });

  it("le demandeur ouvre une demande pour le titulaire, la complète, paie et dépose", async () => {
    // Personne n'agit sous la représentation d'un autre.
    await expect(ouvrirDemande(ctx(autre), { typeCode: "amm", representationId: repResp, produit: PRODUIT })).rejects.toThrow("Introuvable");
    await expect(ouvrirDemande(ctx(resp), { typeCode: "amm", representationId: repResp, produit: { ...PRODUIT, substances: [] } })).rejects.toThrow(
      "Identification du produit : Au moins une substance active.",
    );

    const { numero } = await ouvrirDemande(ctx(resp), { typeCode: "amm", representationId: repResp, produit: PRODUIT, formulaire: { responsable: "Dr Essai" } });
    expect(numero).toBe("RS-2027-00001");
    const [d] = await sql<{ etape_code: string; demandeur_id: string; organisation_id: string; objet: string }[]>`
      select etape_code, demandeur_id, organisation_id, objet from dossier where numero = ${numero}`;
    expect(d).toEqual({ etape_code: "soumission", demandeur_id: resp.id, organisation_id: titulaire, objet: "Autorisation de mise sur le marché — Amlodipine Essai 5 mg, comprimé" });

    let e = await etatDemande(sql, resp, numero, JOUR);
    expect(e).toMatchObject({ modifiable: true, regle: false, deposeLe: null, redevance: 1_000_000, canal: "portail", titulaire: { nom: "LABESSAI" } });
    expect(e.manques).toEqual([
      "« Site de fabrication » est obligatoire.",
      "Joindre « Lettre de demande ».",
      "Joindre « Formulaire de demande ».",
      "Joindre « RCP, notice et étiquetage ».",
      "Joindre « Certificat BPF du site de fabrication ».",
      "Joindre « Module 3 — qualité ».",
    ]);
    // Ni un autre compte du portail, ni le collaborateur limité à un autre produit, ne la voient.
    await expect(etatDemande(sql, autre, numero, JOUR)).rejects.toThrow("Introuvable");
    await expect(etatDemande(sql, collab, numero, JOUR)).rejects.toThrow("Introuvable");

    // Un produit semblable, déclaré ensuite, est signalé comme doublon.
    const sem = controlerProduit({ ...PRODUIT, nom: "Amlo Autre" });
    expect(sem.ok && (await doublons(sql, sem.produit)).demandes).toEqual([{ numero, objet: d!.objet }]);
    expect(sem.ok && (await doublons(sql, sem.produit, (await etatDemande(sql, resp, numero, JOUR)).dossierId)).demandes).toEqual([]);

    await enregistrerDemande(ctx(resp), numero, { formulaire: { responsable: "Dr Essai", site_fabrication: "Site 1, Hyderabad" } });
    await joindre(numero, resp, ["Lettre de demande", "RCP, notice et étiquetage", "Certificat BPF du site de fabrication", "Module 3 — qualité"]);
    await joindre(numero, resp, ["Formulaire de demande"], "infectee");
    e = await etatDemande(sql, resp, numero, JOUR);
    expect(e.manques).toEqual(["« Formulaire de demande » : le fichier a été refusé par l'antivirus, en déposer un autre."]);
    await expect(payerEtDeposer(ctx(resp), numero, { simulation: true })).rejects.toThrow("refusé par l'antivirus");
    await joindre(numero, resp, ["Formulaire de demande"]);
    expect((await etatDemande(sql, resp, numero, JOUR)).manques).toEqual([]);

    // Sans plateforme de paiement raccordée : la quittance de l'agence, ou la simulation en développement.
    await expect(payerEtDeposer(ctx(resp), numero, { simulation: false })).rejects.toThrow("plateforme nationale des services publics");
    expect(await payerEtDeposer(ctx(resp), numero, { simulation: true })).toEqual({ deposee: true, reference: "RS-2027-00001-R1" });

    e = await etatDemande(sql, resp, numero, JOUR);
    expect(e).toMatchObject({ deposeLe: JOUR, regle: true, modifiable: false });
    expect(e.fiche.etapeCode).toBe("completude");
    expect(e.paiements.map((p) => [p.reference, p.canal, p.statut, p.montant])).toEqual([["RS-2027-00001-R1", "simulation", "paye", 1_000_000]]);
    await expect(payerEtDeposer(ctx(resp), numero, { simulation: true })).rejects.toThrow("déjà déposée");
    await expect(enregistrerDemande(ctx(resp), numero, { formulaire: {} })).rejects.toThrow("déjà déposée");

    // La demande figure dans « Mes demandes » du demandeur, à la main de l'agence désormais.
    const l = await dossiersDuDemandeur(sql, resp);
    expect(l.map((x) => [x.numero, x.etapeLibelle, x.chezMoi])).toEqual([[numero, "Examen de complétude", false]]);

    const j = await sql<{ action: string; details: Record<string, unknown> }[]>`
      select action, details from evenement where entite = 'dossier' and entite_id = ${e.dossierId} order by id`;
    expect(j.map((x) => (x.action === "homologation" ? `homologation:${x.details.operation}` : x.action))).toEqual([
      "creation",
      "homologation:ouverture",
      "homologation:formulaire",
      "paiement",
      "homologation:depot",
      "transition",
    ]);
    expect(j.at(-1)!.details).toMatchObject({ de: "soumission", vers: "completude", action: "deposer", declencheur: "demande_deposee" });
  });

  it("un renouvellement porte sur une AMM du titulaire, dans le périmètre du représentant", async () => {
    await expect(ouvrirDemande(ctx(collab), { typeCode: "renouvellement", representationId: repCollab })).rejects.toThrow("Choisir l'AMM du titulaire");
    const [aConc] = await sql<{ id: string }[]>`
      insert into autorisation (type, numero, organisation_id, statut) values ('amm', 'AMM-CONC-001', ${concurrent}, 'valide') returning id`;
    await expect(ouvrirDemande(ctx(collab), { typeCode: "renouvellement", representationId: repCollab, autorisationId: aConc!.id })).rejects.toThrow(
      "Choisir l'AMM du titulaire",
    );

    const { numero } = await ouvrirDemande(ctx(collab), { typeCode: "renouvellement", representationId: repCollab, autorisationId: ammConnue });
    expect(numero).toBe("RS-2027-00002");
    await expect(ouvrirDemande(ctx(resp), { typeCode: "renouvellement", representationId: repResp, autorisationId: ammConnue })).rejects.toThrow(
      `Une demande « Renouvellement d'AMM » est déjà en cours pour l'AMM AMM-ESSAI-001 (${numero}).`,
    );
    // Le responsable suit le dossier ouvert par son collaborateur ; un autre compte non.
    const e = await etatDemande(sql, resp, numero, JOUR);
    expect(e).toMatchObject({ modifiable: true, autorisation: { numero: "AMM-ESSAI-001" }, produit: null, famille: "renouvellement" });
    expect(e.fiche.objet).toBe("Renouvellement d'AMM — Paracétamol Essai 500 mg, comprimé");
    await expect(etatDemande(sql, autre, numero, JOUR)).rejects.toThrow("Introuvable");
    expect((await dossiersDuDemandeur(sql, collab)).map((x) => x.numero)).toEqual([numero]);

    // Fin de la représentation : le collaborateur ne suit plus le dossier ni n'ouvre de demande.
    await sql`update representation set fin = now() where id = ${repCollab}`;
    await expect(etatDemande(sql, collab, numero, JOUR)).rejects.toThrow("Introuvable");
    await expect(ouvrirDemande(ctx(collab), { typeCode: "renouvellement", representationId: repCollab, autorisationId: ammConnue })).rejects.toThrow("Introuvable");
    expect(await dossiersDuDemandeur(sql, collab)).toEqual([]);
  });

  it("une demande reçue sur papier : l'agent l'ouvre et enregistre la quittance, la demande part d'elle-même", async () => {
    await expect(ouvrirDemande(ctx(autre), { typeCode: "amm", organisationId: titulaire, produit: PRODUIT })).rejects.toThrow("Introuvable");
    const { numero } = await ouvrirDemande(ctx(agent), {
      typeCode: "amm",
      organisationId: titulaire,
      produit: { ...PRODUIT, nom: "Losartan Essai 50 mg", substances: [{ dci: "Losartan", dosage: 50, unite: "mg" }] },
      formulaire: { responsable: "Dr Papier", site_fabrication: "Site 2" },
    });
    let e = await etatDemande(sql, agent, numero, JOUR);
    expect(e).toMatchObject({ canal: "hors_plateforme", modifiable: true });
    expect(e.fiche.portee.demandeur_id).toBeNull();
    // Le titulaire, représenté, la suit au portail ; il ne la prépare pas.
    expect((await etatDemande(sql, resp, numero, JOUR)).modifiable).toBe(false);

    // Quittance avant les pièces : la redevance est réglée, la demande attend ses pièces.
    await expect(enregistrerQuittance(ctx(lecteur), numero, { quittance: "Q-2027-0001" })).rejects.toThrow("Introuvable");
    expect(await enregistrerQuittance(ctx(agent), numero, { quittance: "Q-2027-0001" })).toEqual({ reference: `${numero}-R1`, deposee: false });
    await expect(enregistrerQuittance(ctx(agent), numero, { quittance: "Q-2027-0002" })).rejects.toThrow("déjà réglée");
    await joindre(numero, agent, ["Lettre de demande", "Formulaire de demande", "RCP, notice et étiquetage", "Certificat BPF du site de fabrication", "Module 3 — qualité"]);
    expect(await payerEtDeposer(ctx(agent), numero, { simulation: false })).toEqual({ deposee: true, reference: null });
    e = await etatDemande(sql, agent, numero, JOUR);
    expect(e).toMatchObject({ deposeLe: JOUR, regle: true });
    expect(e.fiche.etapeCode).toBe("completude");
    expect(e.paiements.map((p) => [p.canal, p.transaction])).toEqual([["hors_plateforme", "Q-2027-0001"]]);
  });

  it("représentations, demandes et paiements ne se réécrivent pas", async () => {
    const [h] = await sql<{ dossier_id: string }[]>`select dossier_id from demande_homologation where depose_le is not null limit 1`;
    await expect(sql`update demande_homologation set produit = '{}'::jsonb where dossier_id = ${h!.dossier_id}`).rejects.toThrow("ne se modifie plus");
    await expect(sql`update demande_homologation set redevance = 1 where dossier_id = ${h!.dossier_id}`).rejects.toThrow("ne changent pas");
    await expect(sql`delete from demande_homologation where dossier_id = ${h!.dossier_id}`).rejects.toThrow("ne s'efface pas");
    await expect(sql`update paiement set montant = 1 where statut = 'paye'`).rejects.toThrow();
    await expect(sql`update paiement set statut = 'annule' where statut = 'paye'`).rejects.toThrow("ne change plus");
    await expect(sql`delete from paiement`).rejects.toThrow("ne s'efface pas");
    await expect(sql`update representation set qualite = 'mandataire' where id = ${repResp}`).rejects.toThrow("ne se modifie pas");
    await expect(sql`update representation set fin = null where id = ${repCollab}`).rejects.toThrow("ne se repousse pas");
    await expect(sql`delete from representation where id = ${repResp}`).rejects.toThrow("ne s'efface pas");
    await expect(sql`insert into representation (organisation_id, compte_id, qualite, cree_par) values (${titulaire}, ${agent.id}, 'mandataire', ${agent.id})`).rejects.toThrow(
      "Seul un compte du portail",
    );
    await expect(sql`truncate paiement`).rejects.toThrow("ne s'effacent pas");
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
