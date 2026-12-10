import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, peutEchangerE2B, peutVoirVigilance, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import { lireXml, XmlIllisible } from "@/lib/xml";
import { schemaContenu, type Contenu } from "@/modules/vigilance/cas-regles";
import { enregistrerCas, evaluerCas, ficheCas, trierCas, type ContexteVigilance } from "@/modules/vigilance/cas";
import {
  casATransmettre,
  e2bDuCas,
  ficheMessage,
  fichierMessage,
  importerFichierE2B,
  listeMessages,
  preparerEnvoi,
} from "@/modules/vigilance/e2b";
import { ecrireAccuse, ecrireLot, lireAccuse, lireLot, natureDuFichier, type AccuseE2B, type LotE2B, type RapportE2B } from "@/modules/vigilance/e2b-xml";
import {
  accuseDuLot,
  casDuRapport,
  controlerEnvoi,
  dateDeE2B,
  ecrireCommentaire,
  lireCommentaire,
  numeroMessage,
  numeroMessageDeSaisie,
  rapportDuCas,
  slugMessage,
  type CasAEnvoyer,
  type Emetteur,
  type EvaluationAEnvoyer,
} from "@/modules/vigilance/e2b-regles";
import { PARAMETRE_EXEMPLE } from "@/modules/vigilance/regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Échanges ICH E2B(R3) avec VigiFlow (VIG-08) : lecteur XML sûr, écriture
// et relecture d'un lot et d'un accusé sans perte, traduction d'un cas SIRI
// en rapport E2B et retour (critère de sortie du lot 4 : « un fichier E2B
// relu sans perte »), ce qui empêche un envoi, ce qu'un rapport reçu ne peut
// pas porter.

const JOUR = "2026-12-10";
const AMM = "11111111-1111-4111-8111-111111111111";
const EMETTEUR: Emetteur = {
  expediteur: "BJ-ABMED",
  destinataire: "VIGIFLOW-BJ",
  meddra: "29.0",
  pays: "BJ",
  organisation: "Agence Béninoise du Médicament et des autres produits de santé",
  fuseau: "Africa/Porto-Novo",
};

/** Un cas qui remplit chaque rubrique, y compris celles sans équivalent E2B. */
const CONTENU: Contenu = schemaContenu.parse({
  patient: { initiales: "A.K.", sexe: "F", age: 34, unite_age: "annee", naissance: "1992-03-14", poids_kg: 61.5, grossesse: true, antecedents: "Asthme depuis l'enfance.\r\nAllergie à la pénicilline < 2010 & « traitée »." },
  produits: [
    {
      role: "suspect", nom: "Amoxicilline Essai 500 mg", autorisation_id: AMM, substance: "amoxicilline", lot: "B2311", voie: "orale", posologie: "500 mg trois fois par jour",
      debut: "2026-11-02", fin: "2026-11-05", indication: "Angine", action: "arret", dose: null,
    },
    { role: "concomitant", nom: "Paracétamol 1 g", substance: null, lot: null, voie: null, posologie: null, debut: null, fin: null, indication: null, action: null, dose: null },
    { role: "interaction", nom: "Vaccin Essai", substance: "anatoxine", lot: "V-07", voie: "intramusculaire", posologie: null, debut: "2026-11-01", fin: null, indication: "Rappel", action: "sans_objet", dose: 2 },
  ],
  effets: [
    { description: "Éruption cutanée généralisée avec prurit", debut: "2026-11-04", fin: "2026-11-09", issue: "retabli", criteres: ["vie", "hospitalisation"] },
    { description: "Œdème des lèvres", debut: "2026-11-04", fin: null, issue: "en_cours", criteres: [] },
  ],
  recit: "Patiente vue aux urgences le 04/11.\nAmélioration après arrêt.",
  lieu: "Cotonou ; CHU \"HKM\"",
});

const EVALUATION: EvaluationAEnvoyer = {
  codage: [
    { effet: 0, terme: "Éruption généralisée", code: "10018061" },
    { effet: 1, terme: "Œdème des lèvres", code: "10024558" },
  ],
  imputabilite: [
    { produit: 0, effet: 0, categorie: "probable" },
    { produit: 0, effet: 1, categorie: "possible" },
    { produit: 2, effet: 0, categorie: "improbable" },
    { produit: 2, effet: 1, categorie: "improbable" },
  ],
  methode: "OMS-UMC",
  avis: "Réaction d'hypersensibilité probable à l'amoxicilline.\nSurveillance renforcée du lot.",
};

const CAS: CasAEnvoyer & { evaluation: EvaluationAEnvoyer } = {
  numero: "VIG 2026-0412",
  recuLe: new Date("2026-11-06T09:00:00Z"),
  declarant: "autre",
  nature: "mapi",
  mondial: null,
  version: { numero: 2, recuLe: new Date("2026-11-08T23:30:00Z"), contenu: CONTENU },
  evaluation: EVALUATION,
};
const CATEGORIES = new Map([["probable", "Probable"], ["possible", "Possible"], ["improbable", "Improbable"]]);
const AUTORISATIONS = new Map([[AMM, { numero: "BJ-AMM-2024-0001", titulaire: "Laboratoire Essai Atlantique" }]]);

const rapport = (message = "BJ-ABMED-E2B-2026-0001-1") => rapportDuCas(CAS, EMETTEUR, { message, creation: "20261210120000+0000", autorisations: AUTORISATIONS, categories: CATEGORIES });
const lot = (): LotE2B => ({ lot: "BJ-ABMED-E2B-2026-0001", creation: "20261210120000+0000", expediteur: "BJ-ABMED", destinataire: "VIGIFLOW-BJ", rapports: [rapport()] });

describe("lecteur XML", () => {
  it("lit éléments, attributs, entités, CDATA ; garde le nom local", () => {
    const n = lireXml(`<?xml version="1.0"?>\n<!-- note --><hl7:a xmlns:hl7="urn:x" b='1 &amp; 2'><c>x &lt; y&#233;&#x41;</c><![CDATA[<brut>]]><d/></hl7:a>`);
    expect(n.nom).toBe("a");
    expect(n.attributs.b).toBe("1 & 2");
    expect(n.enfants.map((e) => e.nom)).toEqual(["c", "d"]);
    expect(n.enfants[0]!.texte).toBe("x < yéA");
    expect(n.texte).toBe("<brut>");
  });

  it("refuse les DTD, les entités inconnues et les documents mal formés", () => {
    const refus = (x: string) => () => lireXml(x);
    expect(refus(`<!DOCTYPE a [<!ENTITY e SYSTEM "file:///etc/passwd">]><a>&e;</a>`)).toThrow(/DOCTYPE/);
    expect(refus(`<a>&e;</a>`)).toThrow(XmlIllisible);
    expect(refus(`<a>1 & 2</a>`)).toThrow(/isolé/);
    expect(refus(`<a><b></a>`)).toThrow(XmlIllisible);
    expect(refus(`<a x="1" x="2"/>`)).toThrow(/répété/);
    expect(refus(`<a/><b/>`)).toThrow(/après/);
    expect(refus(`<a>&#0;</a>`)).toThrow(XmlIllisible);
    expect(refus(`pas du xml`)).toThrow(XmlIllisible);
  });
});

describe("règles des échanges E2B", () => {
  it("numéros, dates, commentaires", () => {
    expect(numeroMessage(2026, 7)).toBe("E2B 2026-0007");
    expect(slugMessage("E2B 2026-0007")).toBe("2026-0007");
    expect(["2026-0007", "e2b 2026-0007", " E2B-2026-0007 "].map(numeroMessageDeSaisie)).toEqual(Array(3).fill("E2B 2026-0007"));
    expect(numeroMessageDeSaisie("VIG 2026-0007")).toBeNull();
    expect(dateDeE2B("20261104")).toEqual({ date: "2026-11-04", partielle: false });
    expect(dateDeE2B("20261104103000+0100")).toEqual({ date: "2026-11-04", partielle: false });
    expect(dateDeE2B("202611")).toEqual({ date: null, partielle: true });
    expect(dateDeE2B("20261340")).toEqual({ date: null, partielle: false });
    const c = ecrireCommentaire("Avis.\nSuite.", { grossesse: false, lieu: "Parakou" });
    expect(c).toBe('Avis.\nSuite.\n\nSIRI : {"grossesse":false,"lieu":"Parakou"}');
    expect(lireCommentaire(c)).toEqual({ avis: "Avis.\nSuite.", complement: { grossesse: false, lieu: "Parakou" }, illisible: false });
    expect(lireCommentaire(ecrireCommentaire(null, { nature: "mapi" }))).toEqual({ avis: null, complement: { nature: "mapi" }, illisible: false });
    expect(ecrireCommentaire("Avis.", {})).toBe("Avis.");
    expect(lireCommentaire("Avis.\nSIRI : {cassé").illisible).toBe(true);
    expect(lireCommentaire('Avis.\nSIRI : {"inconnu":1}').illisible).toBe(true);
  });

  it("ce qui empêche un envoi : évaluation, codes MedDRA, longueurs de l'ICH", () => {
    expect(controlerEnvoi(CAS)).toEqual([]);
    expect(controlerEnvoi({ ...CAS, evaluation: null })).toEqual(["Évaluez la version 2 du cas avant de l'envoyer."]);
    const sansCode = { ...EVALUATION, codage: [EVALUATION.codage[0]!, { effet: 1, terme: "Œdème", code: null }] };
    expect(controlerEnvoi({ ...CAS, evaluation: sansCode })).toEqual(["Effet 2 : code MedDRA manquant (E.i.2.1b) ; complétez l'évaluation."]);
    const long = { ...CONTENU, effets: [{ ...CONTENU.effets[0]!, description: "x".repeat(300) }, CONTENU.effets[1]!], produits: [{ ...CONTENU.produits[0]!, lot: "L".repeat(40) }, ...CONTENU.produits.slice(1)] };
    expect(controlerEnvoi({ ...CAS, version: { ...CAS.version, contenu: long } })).toEqual([
      "Effet 1 : 300 caractères, 250 au plus en E2B (E.i.1.1a ; ajoutez une information qui le résume, le récit garde le détail).",
      "Amoxicilline Essai 500 mg, lot : 40 caractères, 35 au plus en E2B (G.k.4.r.7).",
    ]);
  });

  it("un cas devient un rapport : identifiants, source sans identité, autorisation, imputabilité, ligne SIRI", () => {
    const r = rapport();
    expect(r).toMatchObject({
      identifiant: "BJ-ABMED-2026-0412",
      mondial: "BJ-ABMED-2026-0412",
      premiereReception: "20261106",
      // Reçue à 00:30 à Porto-Novo : le jour de l'agence.
      derniereInformation: "20261109",
      source: { qualification: "5", pays: "BJ" },
      expediteur: { type: "2" },
      patient: { nom: "A.K.", sexe: "2", naissance: "19920314", age: { valeur: "34", unite: "a" }, poids: "61.5" },
    });
    expect(r.produits[0]).toMatchObject({ role: "1", autorisation: "BJ-AMM-2024-0001", paysAutorisation: "BJ", titulaire: "Laboratoire Essai Atlantique", action: "1" });
    expect(r.produits[1]).toMatchObject({ role: "2", posologies: [], indications: [], substances: [] });
    expect(r.effets[0]).toMatchObject({ meddra: "10018061", version: "29.0", gravite: ["vie", "hospitalisation"], issue: "1", traduction: "Éruption généralisée" });
    expect(r.imputabilite).toHaveLength(4);
    expect(r.imputabilite[0]).toMatchObject({ methode: "OMS-UMC", resultat: "Probable", produit: r.produits[0]!.id, effet: r.effets[0]!.id });
    expect(lireCommentaire(r.commentaire)).toEqual({
      avis: EVALUATION.avis,
      complement: { nature: "mapi", declarant: "autre", grossesse: true, lieu: "Cotonou ; CHU \"HKM\"", doses: { "3": 2 } },
      illisible: false,
    });
    // Mêmes identifiants pour le même cas, la même version : un renvoi décrit les mêmes objets.
    expect(rapport("autre").effets.map((e) => e.id)).toEqual(r.effets.map((e) => e.id));
  });

  it("un lot écrit puis relu rend les mêmes rapports, sans perte", () => {
    const xml = ecrireLot(lot());
    expect(xml).not.toContain("Cotonou ; CHU \"HKM\"<");
    const racine = lireXml(xml);
    expect(natureDuFichier(racine)).toBe("lot");
    const lu = lireLot(racine);
    expect(lu).toMatchObject({ lot: "BJ-ABMED-E2B-2026-0001", expediteur: "BJ-ABMED", destinataire: "VIGIFLOW-BJ", creation: "20261210120000+0000" });
    expect(lu.rapports).toEqual([{ ok: true, rapport: rapport() }]);
    // Et réécrit, il donne le même fichier.
    expect(ecrireLot({ ...lu, rapports: lu.rapports.map((x) => (x.ok ? x.rapport : null)!) })).toBe(xml);
  });

  it("un cas envoyé puis relu revient à l'identique (contenu, qualité, nature, codage)", () => {
    const [lu] = lireLot(lireXml(ecrireLot(lot()))).rapports;
    const r = casDuRapport(lu!.ok ? lu!.rapport : rapport(), { jour: JOUR, pays: "BJ", autorisations: new Map([["BJ-AMM-2024-0001", AMM]]) });
    expect(r).toEqual({
      ok: true,
      cas: {
        contenu: CONTENU,
        declarant: "autre",
        nature: "mapi",
        codage: [
          { effet: 0, terme: "Éruption généralisée", code: "10018061" },
          { effet: 1, terme: "Œdème des lèvres", code: "10024558" },
        ],
        commentaire: EVALUATION.avis,
        remarques: [],
      },
    });
  });

  it("chaque qualité de déclarant fait l'aller-retour", () => {
    for (const declarant of ["medecin", "pharmacien", "autre_professionnel", "patient", "titulaire", "autre"] as const) {
      const r = rapportDuCas({ ...CAS, declarant, nature: "effet_indesirable" }, EMETTEUR, { message: "m", creation: "20261210", autorisations: AUTORISATIONS, categories: CATEGORIES });
      const c = casDuRapport(r, { jour: JOUR, pays: "BJ", autorisations: new Map([["BJ-AMM-2024-0001", AMM]]) });
      expect(c.ok && [c.cas.declarant, c.cas.nature]).toEqual([declarant, "effet_indesirable"]);
    }
  });

  it("un rapport reçu d'un titulaire : ce qu'un cas ne peut pas porter est dit, rien n'est inventé", () => {
    const r = rapport();
    const recu = {
      ...r,
      commentaire: "Commentaire du titulaire.",
      source: { qualification: null, pays: "BJ" },
      expediteur: { type: "1", organisation: "Laboratoire Essai Atlantique" },
      patient: { ...r.patient, nom: "Afiavi Kossou", naissance: "1992", age: { valeur: "3", unite: "{decade}" } },
      produits: [
        { ...r.produits[0]!, autorisation: "BJ-AMM-INCONNUE", posologies: [...r.produits[0]!.posologies, { texte: "1 g", debut: null, fin: null, voie: null, lot: null }], indications: ["Angine", "Fièvre"] },
        { ...r.produits[1]!, role: "4" },
      ],
      effets: [{ ...r.effets[0]!, debut: "202611" }],
      imputabilite: [],
    };
    const c = casDuRapport(recu, { jour: JOUR, pays: "BJ", autorisations: new Map() });
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(c.cas.declarant).toBe("titulaire");
    expect(c.cas.nature).toBe("effet_indesirable");
    expect(c.cas.commentaire).toBe("Commentaire du titulaire.");
    expect(c.cas.contenu.patient).toMatchObject({ initiales: null, naissance: null, age: null, unite_age: null, grossesse: null });
    expect(c.cas.contenu.produits[0]).toMatchObject({ autorisation_id: null, posologie: "500 mg trois fois par jour", indication: "Angine ; Fièvre" });
    expect(c.cas.contenu.produits[1]!.role).toBe("suspect");
    expect(c.cas.contenu.effets[0]!.debut).toBeNull();
    expect(c.cas.remarques).toEqual([
      "D.1 : le nom du patient n'est pas repris ; seules des initiales (10 lettres au plus) le sont.",
      "D.2.2 : âge « 3 {decade} » non repris (unités admises : années, mois, semaines, jours).",
      "Médicament 1 (G.k.3.1) : autorisation « BJ-AMM-INCONNUE » inconnue du référentiel ; le médicament n'y est pas rattaché.",
      "Médicament 1 (G.k.4.r) : 2 posologies ; la première est reprise, toutes restent dans le fichier.",
      "Médicament 2 (G.k.1) : médicament non administré, lu comme suspect.",
      "Effet 1 (E.i.4) : date partielle (11/2026), non reprise dans le cas.",
      "D.2.1 : date partielle (1992), non reprise dans le cas.",
    ]);
    // Le nom du patient n'apparaît nulle part dans ce qui est gardé du cas.
    expect(JSON.stringify(c.cas)).not.toContain("Kossou");
  });

  it("un rapport qui ne tient pas dans un cas est refusé, avec la raison", () => {
    const r = rapport();
    expect(casDuRapport({ ...r, effets: [] }, { jour: JOUR, pays: "BJ", autorisations: new Map() })).toEqual({ ok: false, erreur: "Effets : Décrivez au moins un effet." });
    expect(casDuRapport({ ...r, produits: [{ ...r.produits[0]!, nom: null }] }, { jour: JOUR, pays: "BJ", autorisations: new Map() })).toEqual({
      ok: false,
      erreur: "Médicament 1 (nom) : 2 caractères au moins.",
    });
    expect(casDuRapport({ ...r, effets: [{ ...r.effets[0]!, debut: "20301231" }] }, { jour: JOUR, pays: "BJ", autorisations: new Map() })).toEqual({
      ok: false,
      erreur: "Le début de l'effet 1 ne peut pas être dans le futur.",
    });
  });

  it("un lot dont un rapport ne se lit pas : les autres se lisent", () => {
    const xml = ecrireLot({ ...lot(), rapports: [rapport("m-1"), rapport("m-2")] }).replace('<id extension="BJ-ABMED-2026-0412" root="2.16.840.1.113883.3.989.2.1.3.1"/>', "");
    const lu = lireLot(lireXml(xml));
    expect(lu.rapports.map((x) => x.ok)).toEqual([false, true]);
    expect(lu.rapports[0]).toEqual({ ok: false, message: "m-1", identifiant: null, erreur: "Rapport sans identifiant (C.1.1)." });
    expect(() => lireLot(lireXml("<MCCI_IN200100UV01/>"))).toThrow(/N.1.2/);
    expect(() => lireLot(lireXml('<MCCI_IN200101UV01 xmlns="urn:hl7-org:v3"/>'))).toThrow(/n'est pas un lot/);
  });

  it("accusé : écrit puis relu à l'identique ; AE dès qu'un rapport est refusé", () => {
    const l = lireLot(lireXml(ecrireLot({ ...lot(), rapports: [rapport("m-1"), rapport("m-2")] })));
    const a = accuseDuLot(
      l,
      [
        { message: "m-1", identifiant: "BJ-ABMED-2026-0412", local: "VIG 2026-0420", accepte: true, erreur: null },
        { message: "m-2", identifiant: "BJ-ABMED-2026-0412", local: null, accepte: false, erreur: "Effets : Décrivez au moins un effet." },
      ],
      { lot: "BJ-ABMED-ACK-2026-0002", creation: "20261210130000+0000", expediteur: "BJ-ABMED" },
    );
    expect(a).toMatchObject({ code: "AE", cible: "BJ-ABMED-E2B-2026-0001", destinataire: "BJ-ABMED", detail: "1 rapport sur 2 non accepté." });
    const racine = lireXml(ecrireAccuse(a));
    expect(natureDuFichier(racine)).toBe("accuse");
    expect(lireAccuse(racine)).toEqual(a);
    expect(accuseDuLot(l, [{ message: "m-1", identifiant: null, local: null, accepte: true, erreur: null }], { lot: "x", creation: "y", expediteur: "z" }).code).toBe("AA");
    expect(() => lireAccuse(lireXml("<MCCI_IN200101UV01><acknowledgement typeCode=\"ZZ\"/></MCCI_IN200101UV01>"))).toThrow(/AA, AE ou AR/);
  });
});

describe.skipIf(!ESSAI_PG_URL)("échanges E2B (base réelle)", () => {
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  let casId = "";
  const ctx = (k: string): ContexteVigilance => ({ sql, compte: c[k]!, jour: JOUR, adresseIp: "192.0.2.81" });
  const notifs = async (k: string) =>
    (await sql<{ titre: string; lien: string | null }[]>`select titre, lien from notification where compte_id = ${id[k]!} order by cree_le, titre`).map((x) => [x.titre, x.lien]);
  const evaluation = (code: string | null) => ({
    version: 1,
    criteres: ["vie", "hospitalisation"],
    avis: EVALUATION.avis,
    codage: [{ effet: 0, terme: "Éruption généralisée", code }, { effet: 1, terme: "Œdème des lèvres", code: "10024558" }],
    imputabilite: EVALUATION.imputabilite,
  });
  const contenuMessage = async (numero: string) => (await sql<{ contenu: string }[]>`select contenu from message_e2b where numero = ${numero}`)[0]!.contenu;
  const accuse = (cible: string, x: Partial<AccuseE2B> = {}): string =>
    ecrireAccuse({ lot: `VIGIFLOW-ACK-${cible}`, cible, creation: "20261210150000+0000", expediteur: "VIGIFLOW-BJ", destinataire: "BJ-ABMED", code: "AA", detail: null, rapports: [], ...x });

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_vigilance_e2b");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('trieur', 'Responsable de la vigilance', 'agent', 'agents'), ('evaluateur', 'Évaluateur', 'agent', 'agents'),
        ('e2b', 'Gestionnaire des échanges VigiFlow', 'agent', 'agents'), ('lecteur', 'Lecteur', 'agent', 'agents'),
        ('autre', 'Agent de l''homologation', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.trieur!}, 'vigilance.trier'), (${r.evaluateur!}, 'vigilance.evaluer'), (${r.e2b!}, 'vigilance.echanges'),
      (${r.lecteur!}, 'vigilance.lire'), (${r.autre!}, 'dossiers.ouvrir')`;
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'bea@essai.invalid', 'Akpovi', 'Béa'), ('agents', 'eli@essai.invalid', 'Houngbo', 'Éli'),
        ('agents', 'ana@essai.invalid', 'Dossou', 'Ana'), ('agents', 'lou@essai.invalid', 'Kiki', 'Lou'),
        ('agents', 'paul@essai.invalid', 'Zinsou', 'Paul')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.bea!}, ${r.trieur!}, '2026-01-01'), (${id.eli!}, ${r.evaluateur!}, '2026-01-01'), (${id.ana!}, ${r.e2b!}, '2026-01-01'),
      (${id.lou!}, ${r.lecteur!}, '2026-01-01'), (${id.paul!}, ${r.autre!}, '2026-01-01')`;
    const [o] = await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle) values (array['titulaire'], 'Laboratoire Essai Atlantique', 'LEA') returning id`;
    const [p] = await sql<{ id: string }[]>`insert into produit (nom, titulaire_id, forme) values ('Amoxicilline Essai 500 mg', ${o!.id}, 'gélule') returning id`;
    await sql`
      insert into autorisation (id, type, numero, organisation_id, produit_id, statut, delivree_le, expire_le, publiee_le)
      values (${AMM}, 'amm', 'BJ-AMM-2024-0001', ${o!.id}, ${p!.id}, 'valide', '2024-03-01', '2029-02-28', '2024-03-02')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;
    await sql`insert into parametre_vigilance (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(PARAMETRE_EXEMPLE)}, now())`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("les droits : échanger est un droit à part ; qui lit la vigilance voit les messages, pas les fichiers", async () => {
    expect([peutEchangerE2B(c.ana!), peutEchangerE2B(c.bea!), peutEchangerE2B(c.lou!)]).toEqual([true, false, false]);
    expect([peutVoirVigilance(c.ana!), peutVoirVigilance(c.paul!)]).toEqual([true, false]);
    await expect(casATransmettre(sql, c.lou!)).rejects.toBeInstanceOf(Introuvable);
    await expect(listeMessages(sql, c.paul!)).rejects.toBeInstanceOf(Introuvable);
    await expect(importerFichierE2B(ctx("bea"), "lot.xml", ecrireLot(lot()))).rejects.toBeInstanceOf(Introuvable);
    expect(await listeMessages(sql, c.lou!)).toEqual([]);
  });

  it("un cas part une fois évalué et codé ; le lot ne porte ni le nom ni les coordonnées du déclarant", async () => {
    const { numero } = await enregistrerCas(ctx("bea"), {
      canal: "fiche", declarant: "medecin", nature: "effet_indesirable", declarant_nom: "Dr Essai Tchibozo", declarant_contact: "dr.essai@essai.invalid", contenu: CONTENU,
    });
    expect(numero).toBe("VIG 2026-0001");
    casId = (await sql<{ id: string }[]>`select id from cas_vigilance where numero = ${numero}`)[0]!.id;
    expect(await casATransmettre(sql, c.ana!)).toEqual([]);
    expect((await e2bDuCas(sql, c.ana!, casId)).envoi).toEqual({ version: 1, possible: false, blocages: ["Évaluez la version 1 du cas avant de l'envoyer."] });
    expect((await e2bDuCas(sql, c.lou!, casId)).envoi).toBeNull();
    await trierCas(ctx("bea"), "2026-0001", { decision: "valide", nature: "effet_indesirable", grave: "oui", evaluateur: id.eli! });
    await evaluerCas(ctx("eli"), "2026-0001", evaluation(null));
    expect((await casATransmettre(sql, c.ana!)).map((x) => [x.numero, x.version, x.blocages])).toEqual([
      ["VIG 2026-0001", 1, ["Effet 1 : code MedDRA manquant (E.i.2.1b) ; complétez l'évaluation."]],
    ]);
    await expect(preparerEnvoi(ctx("ana"), ["2026-0001"])).rejects.toThrow(/MedDRA manquant/);
    await evaluerCas(ctx("eli"), "2026-0001", evaluation("10018061"));
    await expect(preparerEnvoi(ctx("lou"), ["2026-0001"])).rejects.toBeInstanceOf(Introuvable);
    await expect(preparerEnvoi(ctx("ana"), [])).rejects.toThrow(/Cochez/);
    await expect(preparerEnvoi(ctx("ana"), ["2026-0999"])).rejects.toBeInstanceOf(Introuvable);

    expect(await preparerEnvoi(ctx("ana"), ["VIG 2026-0001"])).toEqual({ numero: "E2B 2026-0001" });
    const [m] = await sql<{ sens: string; lot: string; nom_fichier: string; sha256: Buffer; taille: number; contenu: string; accuse: string | null }[]>`
      select sens, lot, nom_fichier, sha256, taille, contenu, accuse from message_e2b where numero = 'E2B 2026-0001'`;
    expect(m).toMatchObject({ sens: "envoi", lot: "BJ-ABMED-E2B-2026-0001", nom_fichier: "BJ-ABMED-E2B-2026-0001.xml", accuse: null });
    expect(m!.sha256.toString("hex")).toBe(createHash("sha256").update(m!.contenu).digest("hex"));
    expect(m!.taille).toBe(Buffer.byteLength(m!.contenu));
    expect(m!.contenu).not.toMatch(/Tchibozo|dr\.essai/);
    const lu = lireLot(lireXml(m!.contenu));
    expect(lu).toMatchObject({ lot: "BJ-ABMED-E2B-2026-0001", expediteur: "BJ-ABMED", destinataire: "VIGIFLOW-BJ" });
    const r = lu.rapports[0]!;
    expect(r.ok && [r.rapport.message, r.rapport.identifiant, r.rapport.mondial]).toEqual(["BJ-ABMED-E2B-2026-0001-1", "BJ-ABMED-2026-0001", "BJ-ABMED-2026-0001"]);
    const retour = r.ok ? casDuRapport(r.rapport, { jour: JOUR, pays: "BJ", autorisations: new Map([["BJ-AMM-2024-0001", AMM]]) }) : null;
    expect(retour?.ok && retour.cas.contenu).toEqual(CONTENU);

    // Tant que VigiFlow n'a pas répondu, le cas ne repart pas.
    expect(await casATransmettre(sql, c.ana!)).toEqual([]);
    await expect(preparerEnvoi(ctx("ana"), ["2026-0001"])).rejects.toThrow(/importez l'accusé/);
    const f = await ficheCas(sql, c.lou!, "2026-0001");
    expect(f.gestes.filter((g) => g.nature === "e2b").map((g) => g.details)).toEqual([{ operation: "envoi", message: "E2B 2026-0001", version: 1 }]);
    const [ev] = await sql<{ details: Record<string, unknown> }[]>`select details from evenement where entite = 'message_e2b' and entite_id = 'E2B 2026-0001'`;
    expect(ev!.details).toMatchObject({ operation: "e2b_envoi", cas: ["VIG 2026-0001"], sha256: m!.sha256.toString("hex") });
    expect(JSON.stringify(ev!.details)).not.toMatch(/Amoxi|ruption|Tchibozo/);
  });

  it("l'accusé de VigiFlow : un refus prévient l'évaluateur ; le cas corrigé repart dans un nouveau lot, puis est accepté", async () => {
    const erreur = "E.i.2.1b : terme MedDRA non reconnu dans la version 29.0.";
    const ack = accuse("BJ-ABMED-E2B-2026-0001", {
      code: "AE", detail: "1 rapport refusé.",
      rapports: [{ message: "BJ-ABMED-E2B-2026-0001-1", identifiant: "BJ-ABMED-2026-0001", local: "VF-BJ-0001", code: "CR", erreur }],
    });
    await expect(importerFichierE2B(ctx("lou"), "ack.xml", ack)).rejects.toBeInstanceOf(Introuvable);
    expect(await importerFichierE2B(ctx("ana"), "ack.xml", ack)).toEqual({ nature: "accuse", numero: "E2B 2026-0001", code: "AE", refuses: 1 });
    await expect(importerFichierE2B(ctx("ana"), "ack.xml", ack)).rejects.toThrow(/déjà importé/);
    await expect(importerFichierE2B(ctx("ana"), "ack.xml", accuse("BJ-ABMED-E2B-2026-0001", { code: "AA" }))).rejects.toThrow(/déjà inscrit/);
    await expect(importerFichierE2B(ctx("ana"), "ack.xml", accuse("BJ-ABMED-E2B-2099-0001"))).rejects.toThrow(/aucun envoi/);
    expect(await notifs("eli")).toContainEqual(["Cas VIG 2026-0001 : VigiFlow refuse le rapport (E2B 2026-0001) ; corrigez puis renvoyez", "/vigilance/e2b/2026-0001"]);

    const fiche = await ficheMessage(sql, c.ana!, "2026-0001");
    expect(fiche.accuse).toMatchObject({ code: "AE", lot: "VIGIFLOW-ACK-BJ-ABMED-E2B-2026-0001", detail: "1 rapport refusé.", par: "Ana Dossou" });
    expect(fiche.rapports.map((r) => [r.cas, r.version, r.resultat, r.accuse, r.accuseErreur, r.produit])).toEqual([
      ["VIG 2026-0001", 1, "transmis", "CR", erreur, "Amoxicilline Essai 500 mg"],
    ]);
    expect(fiche.droits).toEqual({ telecharger: true, importerAccuse: false, renvoyer: [{ numero: "VIG 2026-0001", evalueLe: expect.any(Date) }] });
    expect((await ficheMessage(sql, c.lou!, "2026-0001")).droits).toEqual({ telecharger: false, importerAccuse: false, renvoyer: [] });
    expect((await casATransmettre(sql, c.ana!)).map((x) => [x.numero, x.dernierEnvoi, x.blocages])).toEqual([
      ["VIG 2026-0001", { version: 1, accuse: "CR", message: "E2B 2026-0001" }, []],
    ]);

    expect(await preparerEnvoi(ctx("ana"), fiche.droits.renvoyer.map((r) => r.numero))).toEqual({ numero: "E2B 2026-0002" });
    expect(await importerFichierE2B(ctx("ana"), "ack2.xml", accuse("BJ-ABMED-E2B-2026-0002"))).toEqual({ nature: "accuse", numero: "E2B 2026-0002", code: "AA", refuses: 0 });
    expect((await ficheMessage(sql, c.ana!, "2026-0002")).rapports.map((r) => r.accuse)).toEqual(["CA"]);
    expect(await casATransmettre(sql, c.ana!)).toEqual([]);
    expect((await e2bDuCas(sql, c.ana!, casId)).envoi).toEqual({ version: 1, possible: false, blocages: ["La version 1 est déjà transmise et acceptée (E2B 2026-0002)."] });
    expect((await e2bDuCas(sql, c.lou!, casId)).echanges.map((e) => [e.message, e.sens, e.resultat, e.accuse])).toEqual([
      ["E2B 2026-0002", "envoi", "transmis", "CA"],
      ["E2B 2026-0001", "envoi", "transmis", "CR"],
    ]);
  });

  it("notre propre lot réimporté : rien de nouveau ; un même lot ne s'importe pas deux fois", async () => {
    const xml = await contenuMessage("E2B 2026-0002");
    const r = await importerFichierE2B(ctx("ana"), "BJ-ABMED-E2B-2026-0002.xml", xml);
    expect(r).toEqual({ nature: "lot", numero: "E2B 2026-0003", bilan: { cree: 0, complete: 0, inchange: 1, annulation: 0, refuse: 0 } });
    expect((await sql<{ n: number }[]>`select count(*)::int as n from cas_version where cas_id = ${casId}`)[0]!.n).toBe(1);
    await expect(importerFichierE2B(ctx("ana"), "copie.xml", xml)).rejects.toThrow(/déjà importé \(E2B 2026-0003\)/);
    const f = await ficheMessage(sql, c.ana!, "2026-0003");
    expect(f).toMatchObject({ sens: "reception", expediteur: "BJ-ABMED", accuse: { code: "AA" } });
    expect(f.rapports.map((x) => [x.cas, x.resultat, x.accuse])).toEqual([["VIG 2026-0001", "inchange", "CA"]]);
  });

  const titulaire = (x: Partial<RapportE2B> = {}): RapportE2B => {
    const r = rapport("LEA-2026-12-1");
    return {
      ...r,
      identifiant: "LEA-PV-2026-0042",
      mondial: "LEA-PV-2026-0042",
      commentaire: "Évaluation du titulaire : lien possible.",
      source: { qualification: "1", pays: "BJ" },
      expediteur: { type: "1", organisation: "Laboratoire Essai Atlantique" },
      patient: { ...r.patient, nom: "Afiavi Kossou" },
      imputabilite: [],
      ...x,
    };
  };
  const lotTitulaire = (n: string, rapports: RapportE2B[]): string =>
    ecrireLot({ lot: `LEA-PV-LOT-${n}`, creation: "20261210100000+0000", expediteur: "LEA-PV", destinataire: "BJ-ABMED", rapports });

  it("un lot d'un titulaire : un cas créé, à trier ; un rapport refusé avec sa raison ; l'accusé à renvoyer", async () => {
    const xml = lotTitulaire("1", [titulaire(), titulaire({ message: "LEA-2026-12-2", identifiant: "LEA-PV-2026-0043", mondial: null, effets: [] })]);
    const r = await importerFichierE2B(ctx("ana"), "Lot titulaire (déc.).xml", xml);
    expect(r).toEqual({ nature: "lot", numero: "E2B 2026-0004", bilan: { cree: 1, complete: 0, inchange: 0, annulation: 0, refuse: 1 } });
    const [k] = await sql<{ numero: string; canal: string; declarant: string; etat: string; saisi_par: string }[]>`
      select numero, canal, declarant, etat, saisi_par from cas_vigilance where numero = 'VIG 2026-0002'`;
    expect(k).toEqual({ numero: "VIG 2026-0002", canal: "e2b", declarant: "medecin", etat: "a_trier", saisi_par: id.ana });
    expect(await notifs("bea")).toContainEqual(["Nouveau cas VIG 2026-0002 (grave selon le déclarant) : à trier sous 2 j", "/vigilance/cas/2026-0002"]);
    const f = await ficheMessage(sql, c.lou!, "2026-0004");
    expect(f).toMatchObject({ nomFichier: "Lot_titulaire_dec._.xml", expediteur: "LEA-PV", accuse: { code: "AE", detail: "1 rapport sur 2 non accepté." } });
    expect(f.rapports.map((x) => [x.cas, x.resultat, x.erreur, x.accuse])).toEqual([
      ["VIG 2026-0002", "cree", null, "CA"],
      [null, "refuse", "Effets : Décrivez au moins un effet.", "CR"],
    ]);
    expect(f.rapports[0]!.remarques).toEqual(["D.1 : le nom du patient n'est pas repris ; seules des initiales (10 lettres au plus) le sont."]);
    expect(f.rapports[0]!.codage).toEqual([{ terme: "Éruption généralisée", code: "10018061" }, { terme: "Œdème des lèvres", code: "10024558" }]);
    expect(f.rapports[0]!.commentaire).toBe("Évaluation du titulaire : lien possible.");
    // Le nom du patient reste dans le fichier reçu (tel quel), jamais dans ce que SIRI en a lu.
    const lus = await sql<{ lu: unknown }[]>`select lu from rapport_e2b r join message_e2b m on m.id = r.message_id where m.numero = 'E2B 2026-0004'`;
    expect(JSON.stringify(lus)).not.toContain("Kossou");
    await expect(fichierMessage(ctx("lou"), "2026-0004", "lot")).rejects.toBeInstanceOf(Introuvable);
    expect((await fichierMessage(ctx("ana"), "2026-0004", "lot")).contenu).toContain("Kossou");
    const a = await fichierMessage(ctx("ana"), "2026-0004", "accuse");
    expect(a.nom).toBe("BJ-ABMED-ACK-2026-0004.xml");
    const ack = lireAccuse(lireXml(a.contenu));
    expect(ack).toMatchObject({ cible: "LEA-PV-LOT-1", destinataire: "LEA-PV", code: "AE" });
    expect(ack.rapports.map((x) => [x.message, x.local, x.code, x.erreur])).toEqual([
      ["LEA-2026-12-1", "VIG 2026-0002", "CA", null],
      ["LEA-2026-12-2", null, "CR", "Effets : Décrivez au moins un effet."],
    ]);
    const [t] = await sql<{ n: number }[]>`select count(*)::int as n from evenement where action = 'telechargement' and entite = 'message_e2b' and entite_id = 'E2B 2026-0004'`;
    expect(t!.n).toBe(2);
  });

  it("le suivi du titulaire complète le cas ; son annulation prévient les trieurs, le cas ne bouge pas", async () => {
    const suivi = titulaire({ message: "LEA-2026-12-3", recit: "Suivi : guérison complète au 15/11, sans séquelle." });
    expect(await importerFichierE2B(ctx("ana"), "suivi.xml", lotTitulaire("2", [suivi]))).toMatchObject({ nature: "lot", bilan: { complete: 1 } });
    const v = await sql<{ numero: number; origine: string }[]>`
      select v.numero, v.origine from cas_version v join cas_vigilance c on c.id = v.cas_id where c.numero = 'VIG 2026-0002' order by v.numero`;
    expect(v).toEqual([{ numero: 1, origine: "e2b" }, { numero: 2, origine: "e2b" }]);
    const annul = titulaire({ message: "LEA-2026-12-4", modification: { code: "1", motif: "Déclaration en double chez le titulaire." } });
    expect(await importerFichierE2B(ctx("ana"), "annulation.xml", lotTitulaire("3", [annul]))).toMatchObject({ nature: "lot", bilan: { annulation: 1 } });
    expect(await notifs("bea")).toContainEqual(["Cas VIG 2026-0002 : l'expéditeur annule son rapport (E2B 2026-0006) ; revoyez le cas", "/vigilance/cas/2026-0002"]);
    expect((await sql<{ etat: string }[]>`select etat from cas_vigilance where numero = 'VIG 2026-0002'`)[0]!.etat).toBe("a_trier");
  });

  it("un fichier qui n'est pas E2B, ou dangereux, est refusé sans rien inscrire", async () => {
    await expect(importerFichierE2B(ctx("ana"), "page.xml", "<html><body/></html>")).rejects.toThrow(/ni un lot/);
    await expect(importerFichierE2B(ctx("ana"), "xxe.xml", '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><MCCI_IN200100UV01/>')).rejects.toThrow(/ne se lit pas/);
    await expect(importerFichierE2B(ctx("ana"), "vide.xml", "  ")).rejects.toBeInstanceOf(ErreurMetier);
    expect((await listeMessages(sql, c.lou!)).map((m) => [m.numero, m.sens, m.accuse, m.rapports, m.refuses])).toEqual([
      ["E2B 2026-0006", "reception", "AA", 1, 0],
      ["E2B 2026-0005", "reception", "AA", 1, 0],
      ["E2B 2026-0004", "reception", "AE", 2, 1],
      ["E2B 2026-0003", "reception", "AA", 1, 0],
      ["E2B 2026-0002", "envoi", "AA", 1, 0],
      ["E2B 2026-0001", "envoi", "AE", 1, 1],
    ]);
  });

  it("rien ne s'efface ni ne change ; le journal reste intact et ne reprend aucun contenu", async () => {
    await expect(sql`update message_e2b set contenu = 'x' where numero = 'E2B 2026-0001'`).rejects.toThrow(/ne change plus/);
    await expect(sql`update message_e2b set accuse = 'AA' where numero = 'E2B 2026-0001'`).rejects.toThrow(/déjà inscrit/);
    await expect(sql`delete from message_e2b where numero = 'E2B 2026-0003'`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`update rapport_e2b set accuse = 'CA'`).rejects.toThrow(/déjà inscrit/);
    await expect(sql`update rapport_e2b set mondial = 'AUTRE'`).rejects.toThrow(/ne change plus/);
    await expect(sql`delete from rapport_e2b`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`truncate rapport_e2b`).rejects.toThrow();
    expect(await verifierJournal(sql)).toEqual([]);
    const ev = await sql<{ details: unknown }[]>`select details from evenement where entite = 'message_e2b'`;
    expect(ev.length).toBeGreaterThan(8);
    expect(JSON.stringify(ev)).not.toMatch(/Kossou|Tchibozo|ruption|Amoxi|guérison/);
  });
});
