import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, peutAgirSurEtape, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { verifierJournal } from "@/lib/journal";
import type { Stockage } from "@/lib/stockage";
import { franchir, publierCircuit } from "@/modules/circuits/moteur";
import { produireDocument, publierModele } from "@/modules/documents/documents";
import type { Convertisseur } from "@/modules/documents/gotenberg";
import { designesDuDossier, representantsDuDossier } from "@/modules/dossiers/fiche";
import { preparerActe, publierActe, signerActe, type ContexteActes } from "@/modules/homologation/actes";
import { CIRCUIT_AMM_EXEMPLE, ROLES_HOMOLOGATION_EXEMPLE } from "@/modules/homologation/circuit-exemple";
import {
  ajouterMandat,
  arreterAvis,
  cloturerSeance,
  creerSeance,
  enregistrerInstance,
  envoyerConvocations,
  inscrireDossier,
  ouvrirSeance,
  procesVerbal,
  signerDeclaration,
} from "@/modules/homologation/commission";
import { ouvrirDemande, payerEtDeposer } from "@/modules/homologation/depot";
import { PARAMETRE_EXEMPLE } from "@/modules/homologation/exemple";
import {
  affecterExperts,
  declarerInterets,
  enregistrerExamen,
  enregistrerRapport,
  prendreRendezVous,
  receptionnerEchantillons,
} from "@/modules/homologation/instruction";
import { enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/homologation/parametrage";
import { chercherMedicaments, medicamentPublic } from "@/modules/homologation/repertoire";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Critère de sortie du lot 3 : une AMM du dépôt au répertoire public, le
// renouvellement d'une AMM du stock, puis une variation de l'AMM délivrée.
// Chaque geste passe par la fonction que l'écran appelle, avec le compte qui
// le fait ; aucune étape n'est franchie d'office. Le parcours se joue aussi
// dans le navigateur, sur la base de développement.

const P = PARAMETRE_EXEMPLE;

describe.skipIf(!ESSAI_PG_URL)("homologation : parcours de bout en bout", () => {
  let sql: Sql;
  let admin: Compte;
  let collab: Compte;
  let suivi: Compte;
  let secretariat: Compte;
  let expert: Compte;
  let signataire: Compte;
  let resp: Compte;
  const membres: Compte[] = [];
  let repResp: string;
  let instanceId: string;
  let stock: string;
  let amm: string;
  let renouvellement: string;
  let variation: string;
  let numeroAmm: string;
  const rendus: string[] = [];

  const ctx = (compte: Compte, jour: string): ContexteActes => ({ sql, compte, jour, adresseIp: "192.0.2.70", pays: "bj", origine: "https://siri.essai.invalid" });
  const stockage = { ecrire: async () => undefined, supprimer: async () => undefined } as unknown as Stockage;
  const convertir: Convertisseur = async (x) => {
    rendus.push(x.html);
    return new TextEncoder().encode("%PDF-1.7\n%%EOF\n");
  };

  async function creerCompte(espace: "agents" | "usagers", nom: string, role?: string): Promise<Compte> {
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values (${espace}, ${`${nom}@essai.invalid`}, ${nom}, 'Essai') returning id`;
    if (role) await sql`insert into affectation (compte_id, role_id) select ${c!.id}, id from role where code = ${role}`;
    return (await chargerCompte(sql, "bj", c!.id, "2027-01-04"))!;
  }

  /** Le déposant joint ses pièces (le dépôt réel des fichiers est éprouvé par les tests de la GED). */
  async function joindre(numero: string, libelles: string[]) {
    const [d] = await sql<{ id: string }[]>`select id from dossier where numero = ${numero}`;
    for (const libelle of libelles) {
      const [p] = await sql<{ id: string }[]>`
        insert into piece (objet_type, objet_id, libelle, origine, visibilite, cree_par)
        values ('dossier', ${d!.id}, ${libelle}, 'usagers', 'dossier', ${resp.id}) returning id`;
      await sql`
        insert into piece_version (piece_id, numero, nom_fichier, type_mime, taille, sha256, cle_stockage, deposee_par, etat_analyse)
        values (${p!.id}, 1, 'piece.pdf', 'application/pdf', 1024, ${randomBytes(32).toString("hex")}, ${`essai/${randomBytes(8).toString("hex")}`}, ${resp.id}, 'saine')`;
    }
  }

  const etape = async (numero: string) => (await sql<{ etape_code: string; statut: string }[]>`select etape_code, statut from dossier where numero = ${numero}`)[0]!;
  const conformes = (codes: readonly string[]) => ({ verdicts: Object.fromEntries(codes.map((c) => [c, { statut: "conforme" }])) });
  const piecesDu = (type: string) => P.types.find((t) => t.code === type)!.pieces.filter((p) => p.obligatoire);

  /** Instruction, de la complétude à la transmission à la commission, aux dates données. */
  async function instruire(numero: string, type: string, j: { completude: string; rdv?: [string, string]; admin: string; affectation: string; rapport: string; transmission: string }) {
    expect(await enregistrerExamen(ctx(collab, j.completude), numero, "completude", conformes(piecesDu(type).map((p) => p.code)), true)).toMatchObject({ ok: true, conclusion: "conforme" });
    if (j.rdv) {
      const [le, recu] = j.rdv;
      expect(await prendreRendezVous(ctx(resp, le), numero, "echantillons_rdv", { rendez_vous: recu, lots: "L2701, L2702, L2703" })).toEqual({ ok: true, documents: [] });
      const controles = Object.fromEntries(P.instruction.controles_echantillons.map((c) => [c.code, true]));
      expect(await receptionnerEchantillons(ctx(collab, recu), numero, "reception_echantillons", { recu_le: recu, controles, emplacement: "Échantillothèque B2" })).toMatchObject({ ok: true });
    }
    expect((await etape(numero)).etape_code).toBe("evaluation_admin");
    const admin_ = { ...conformes(P.instruction.criteres.map((c) => c.code)), voie: "normale" };
    expect(await enregistrerExamen(ctx(collab, j.admin), numero, "evaluation_admin", admin_, true)).toMatchObject({ ok: true, conclusion: "conforme" });
    expect(await affecterExperts(ctx(suivi, j.affectation), numero, "affectation", { experts: [expert.id] })).toEqual({ ok: true, documents: [] });
    expect(await declarerInterets(ctx(expert, j.rapport), numero, { lien: false })).toMatchObject({ ok: true, recuse: false });
    const sections = Object.fromEntries(P.instruction.sections_rapport.map((s) => [s.code, { appreciation: "satisfaisant" }]));
    expect(await enregistrerRapport(ctx(expert, j.rapport), numero, { sections, conclusion: "favorable", synthese: "Dossier complet, rapport bénéfice/risque favorable." }, true)).toEqual({
      ok: true,
      documents: [],
    });
    expect((await etape(numero)).etape_code).toBe("rapports");
    // Transmission à la commission : la suite du circuit, par le bouton de l'étape.
    const [d] = await sql<{ id: string }[]>`select id from dossier where numero = ${numero}`;
    const [representants, designes] = await Promise.all([representantsDuDossier(sql, d!.id), designesDuDossier(sql, d!.id)]);
    await franchir(sql, {
      dossierId: d!.id,
      etapeLue: "rapports",
      action: "transmettre",
      compteId: suivi.id,
      jour: j.transmission,
      adresseIp: "192.0.2.70",
      autoriser: ({ dossier, etape: e, ouverte }) => peutAgirSurEtape(suivi, { ...dossier, representants, designes }, e, ouverte),
      pays: "bj",
      origine: "https://siri.essai.invalid",
    });
    expect((await etape(numero)).etape_code).toBe("commission");
  }

  /** Séance du comité : création, ordre du jour, convocations, déclarations, ouverture, avis favorables, clôture. */
  async function tenirSeance(date: string, preparation: string, numeros: string[]) {
    const c = await creerSeance(ctx(secretariat, preparation), "cte", { libelle: `Séance du ${date}`, date, debut: "09:00", fin: "12:00", forme: "sur_place", salle: "Salle du conseil", adresse: "Siège de l'agence, Cotonou" });
    expect(c).toMatchObject({ ok: true });
    const seanceId = (c as { id: string }).id;
    for (const n of numeros) expect(await inscrireDossier(ctx(secretariat, preparation), seanceId, n)).toEqual({ ok: true, documents: [] });
    // Les trois membres et le rapporteur (l'agent qui a transmis).
    expect(await envoyerConvocations(ctx(secretariat, preparation), seanceId)).toMatchObject({ ok: true, envoyees: 4 });
    for (const m of membres) expect(await signerDeclaration(ctx(m, preparation), seanceId, { conflits: [] })).toMatchObject({ ok: true, conflits: 0 });
    const mandats = (await sql<{ id: string }[]>`select id from mandat_instance where instance_id = ${instanceId} order by cree_le`).map((x) => x.id);
    expect(await ouvrirSeance(ctx(secretariat, date), seanceId, { presents: mandats })).toEqual({ ok: true, documents: [], dossiers: numeros.length });
    const points = await sql<{ id: string }[]>`select id from point_seance where seance_id = ${seanceId} and retire_le is null order by rang`;
    for (const p of points) expect(await arreterAvis(ctx(secretariat, date), p.id, { avis: "accepte" })).toEqual({ ok: true, documents: [] });
    expect(await cloturerSeance(ctx(secretariat, date), seanceId)).toMatchObject({ ok: true, appliques: numeros.length, reportes: 0 });
    const pv = await procesVerbal(sql, secretariat, seanceId);
    expect(pv).toMatchObject({ statut: "close", intact: true });
    for (const n of numeros) expect((await etape(n)).etape_code).toBe("edition");
  }

  /** Acte : préparé, produit, signé au parapheur, notifié et publié. */
  async function delivrer(numero: string, saisie: Record<string, unknown>, j: { edition: string; signature: string; publication: string }) {
    expect(await preparerActe(ctx(collab, j.edition), numero, "edition", saisie)).toMatchObject({ ok: true });
    const [a] = await sql<{ document_id: string }[]>`
      select a.document_id from acte_homologation a join dossier d on d.id = a.dossier_id where d.numero = ${numero} and a.statut <> 'retire'`;
    expect(await produireDocument(sql, stockage, convertir, "bj", a!.document_id)).toBe("pret");
    expect(await signerActe(ctx(signataire, j.signature), numero, "signatures", { le: j.signature })).toEqual({ ok: true, documents: [] });
    expect(await publierActe(ctx(collab, j.publication), numero, "publication", { le: j.publication })).toEqual({ ok: true, documents: [] });
    expect(await etape(numero)).toEqual({ etape_code: "autorisee", statut: "clos" });
  }

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_homologation_parcours");
    await sql`insert into role ${sql(ROLES_HOMOLOGATION_EXEMPLE.map((r) => ({ code: r.code, libelle: r.libelle, profil: r.profil, espace: "agents" })))}`;
    await sql`insert into role (code, libelle, profil, espace) values ('admin_instances', 'Administration des instances', 'administration', 'agents')`;
    await sql`insert into role_droit (role_id, droit) select id, 'administration.instances' from role where code = 'admin_instances'`;
    await sql`insert into role_droit (role_id, droit) select id, 'homologation.signer' from role where code = 'signataire'`;
    admin = await creerCompte("agents", "admin", "admin_instances");
    collab = await creerCompte("agents", "collab", "collaborateur_homologation");
    suivi = await creerCompte("agents", "suivi", "charge_suivi_homologation");
    secretariat = await creerCompte("agents", "secretariat", "secretariat_commission");
    expert = await creerCompte("agents", "expert", "expert_evaluateur");
    signataire = await creerCompte("agents", "dg", "signataire");
    for (const n of ["presidence", "membre1", "membre2"]) membres.push(await creerCompte("agents", n));
    resp = await creerCompte("usagers", "responsable");
    const [o] = await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle) values (array['titulaire'], 'Laboratoire du parcours', 'LABPAR') returning id`;
    const [r] = await sql<{ id: string }[]>`
      insert into representation (organisation_id, compte_id, qualite, produits, reference, cree_par)
      values (${o!.id}, ${resp.id}, 'responsable', null, 'Mandat 2027-01', ${suivi.id}) returning id`;
    repResp = r!.id;
    // Une AMM du stock (reprise), qui arrive à échéance fin avril.
    const [p] = await sql<{ id: string }[]>`insert into produit (nom, titulaire_id, forme) values ('Cotrimoxazole Parcours 960 mg', ${o!.id}, 'comprimé') returning id`;
    const [a] = await sql<{ id: string }[]>`
      insert into autorisation (type, numero, organisation_id, produit_id, statut, delivree_le, expire_le, publiee_le)
      values ('amm', 'AMM-BJ-2022-0188', ${o!.id}, ${p!.id}, 'valide', '2022-05-01', '2027-04-30', '2022-05-02') returning id`;
    stock = a!.id;

    // L'agence publie son circuit, ses réglages et ses modèles d'actes (ceux d'infra/modeles).
    await publierCircuit(sql, { code: "homologation-amm", fonction: "rs", libelle: "Homologation : AMM", definition: CIRCUIT_AMM_EXEMPLE, compteId: suivi.id });
    const qui = { compteId: suivi.id, adresseIp: "192.0.2.70" };
    await ouvrirBrouillon(sql, qui);
    const reglages = structuredClone(P);
    for (const t of reglages.types) if (t.famille !== "mesure") t.circuit = "homologation-amm";
    await enregistrerBrouillon(sql, 1, reglages);
    await publierBrouillon(sql, qui, 1);
    for (const code of ["decision_amm", "decision_renouvellement", "decision_variation"]) {
      const gabarit = readFileSync(`infra/modeles/${code}.html`, "utf8");
      await publierModele(sql, { code, libelle: code, fonction: "rs", visibilite: "dossier", gabarit, compteId: null });
    }
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("l'administration crée le comité et nomme ses trois membres", async () => {
    const r = await enregistrerInstance(ctx(admin, "2027-01-04"), null, {
      code: "cte",
      libelle: "Comité technique d'experts",
      sigle: "CTE",
      role_secretariat: "secretariat_commission",
      quorum: 2,
    });
    expect(r).toMatchObject({ ok: true, code: "cte" });
    instanceId = (await sql<{ id: string }[]>`select id from instance where code = 'cte'`)[0]!.id;
    for (const [i, m] of membres.entries()) {
      const mandat = { compte_id: m.id, qualite: i === 0 ? "president" : "membre", discipline: "Pharmacologie", debut: "2027-01-01", fin: "2029-12-31" };
      expect(await ajouterMandat(ctx(admin, "2027-01-04"), instanceId, mandat)).toEqual({ ok: true, documents: [] });
    }
  });

  it("le déposant dépose une AMM pendant la session de janvier, et le renouvellement de son AMM du stock", async () => {
    const depot = { sql, compte: resp, jour: "2027-01-11", adresseIp: "192.0.2.70" };
    amm = (
      await ouvrirDemande(depot, {
        typeCode: "amm",
        representationId: repResp,
        produit: {
          nom: "Metformine Parcours 850 mg",
          forme: "comprimé pelliculé",
          voie: "orale",
          substances: [{ dci: "Metformine (chlorhydrate)", dosage: 850, unite: "mg" }],
          presentations: ["Boîte de 30"],
          code_atc: "A10BA02",
          fabricant: { raison_sociale: "Fabricant du parcours", pays: "in", site: "Unité 1, Ahmedabad" },
        },
        formulaire: { responsable: "Dr Parcours", site_fabrication: "Unité 1, Ahmedabad" },
      })
    ).numero;
    await joindre(amm, piecesDu("amm").map((p) => p.libelle));
    expect(await payerEtDeposer(depot, amm, { simulation: true })).toMatchObject({ deposee: true });
    renouvellement = (await ouvrirDemande(depot, { typeCode: "renouvellement", representationId: repResp, autorisationId: stock })).numero;
    await joindre(renouvellement, piecesDu("renouvellement").map((p) => p.libelle));
    expect(await payerEtDeposer(depot, renouvellement, { simulation: true })).toMatchObject({ deposee: true });
    expect(await etape(amm)).toEqual({ etape_code: "completude", statut: "en_cours" });
    expect(await etape(renouvellement)).toEqual({ etape_code: "completude", statut: "en_cours" });
  });

  it("instruction : complétude, échantillons, recevabilité, expertise, transmission", async () => {
    for (const n of [amm, renouvellement]) {
      await instruire(n, n === amm ? "amm" : "renouvellement", {
        completude: "2027-01-13",
        rdv: ["2027-01-14", "2027-01-18"],
        admin: "2027-01-19",
        affectation: "2027-01-20",
        rapport: "2027-01-22",
        transmission: "2027-01-25",
      });
    }
  });

  it("le comité rend ses avis en séance ; le procès-verbal est scellé", async () => {
    await tenirSeance("2027-02-04", "2027-01-26", [amm, renouvellement]);
  });

  it("l'AMM est délivrée, signée, notifiée et inscrite au répertoire public", async () => {
    await delivrer(amm, { observations: "Conserver à une température ne dépassant pas 30 °C." }, { edition: "2027-02-08", signature: "2027-02-10", publication: "2027-02-11" });
    const [a] = await sql<{ numero: string; statut: string; delivree_le: string; expire_le: string }[]>`
      select a.numero, a.statut, a.delivree_le::text, a.expire_le::text from autorisation a join dossier d on d.produit_id = a.produit_id
      where d.numero = ${amm} and a.type = 'amm'`;
    expect(a).toEqual({ numero: "BJ-AMM-2027-0001", statut: "valide", delivree_le: "2027-02-10", expire_le: "2032-02-09" });
    numeroAmm = a!.numero;
    expect(rendus.at(-1)).toContain("BJ-AMM-2027-0001");
    expect(await medicamentPublic(sql, numeroAmm, "2027-02-11")).toMatchObject({ produit: "Metformine Parcours 850 mg", statut: "valide", expire_le: "2032-02-09" });
    expect((await chercherMedicaments(sql, "metformine", "courants", "2027-02-11")).map((m) => m.numero)).toEqual([numeroAmm]);
  });

  it("le renouvellement prolonge l'AMM du stock sans interruption", async () => {
    await delivrer(renouvellement, {}, { edition: "2027-02-08", signature: "2027-02-10", publication: "2027-02-11" });
    expect(await sql`select statut, expire_le::text from autorisation where id = ${stock}`).toEqual([{ statut: "valide", expire_le: "2032-04-30" }]);
    expect(await medicamentPublic(sql, "AMM-BJ-2022-0188", "2027-02-11")).toMatchObject({ statut: "valide", expire_le: "2032-04-30" });
  });

  it("une variation de l'AMM délivrée suit le même circuit, sans échantillons, et laisse la validité intacte", async () => {
    const depot = { sql, compte: resp, jour: "2027-02-15", adresseIp: "192.0.2.70" };
    const [a] = await sql<{ id: string }[]>`select id from autorisation where numero = ${numeroAmm}`;
    variation = (
      await ouvrirDemande(depot, { typeCode: "variation", representationId: repResp, autorisationId: a!.id, formulaire: { objet_variation: "Ajout d'un second site de conditionnement secondaire." } })
    ).numero;
    await joindre(variation, piecesDu("variation").map((p) => p.libelle));
    expect(await payerEtDeposer(depot, variation, { simulation: true })).toMatchObject({ deposee: true });
    await instruire(variation, "variation", { completude: "2027-02-16", admin: "2027-02-17", affectation: "2027-02-18", rapport: "2027-02-19", transmission: "2027-02-22" });
    await tenirSeance("2027-03-04", "2027-02-23", [variation]);
    await delivrer(variation, { nature_variation: "IB" }, { edition: "2027-03-08", signature: "2027-03-09", publication: "2027-03-10" });
    expect(rendus.at(-1)?.replace(/&#39;/g, "'")).toContain("Ajout d'un second site de conditionnement secondaire.");
    const vie = await sql<{ nature: string }[]>`select nature from vie_autorisation where autorisation_id = ${a!.id} order by cree_le`;
    expect(vie.map((v) => v.nature)).toEqual(["delivrance", "variation"]);
    expect(await sql`select statut, expire_le::text from autorisation where id = ${a!.id}`).toEqual([{ statut: "valide", expire_le: "2032-02-09" }]);
  });

  it("le journal reste intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
