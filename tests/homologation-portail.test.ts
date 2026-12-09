import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import type { Droit } from "@/lib/droits";
import { verifierJournal } from "@/lib/journal";
import { publierCircuit } from "@/modules/circuits/moteur";
import { CIRCUIT_AMM_EXEMPLE } from "@/modules/homologation/circuit-exemple";
import { ouvrirDemande, representationsDuCompte, type Contexte } from "@/modules/homologation/depot";
import { controlerProduit } from "@/modules/homologation/depot-regles";
import { PARAMETRE_EXEMPLE } from "@/modules/homologation/exemple";
import { enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/homologation/parametrage";
import {
  finirRepresentation,
  inviterRepresentant,
  mandatsDuCompte,
  paiementsDuCompte,
  produitsDuCompte,
  resumePortail,
} from "@/modules/homologation/portail";
import { enregistrerRepresentation, finirRepresentationParAgent, representantsDe } from "@/modules/homologation/representants";
import { lignesSubstances, lireFormulaire, lireProduit, valeursFormulaire, valeursProduit } from "@/modules/homologation/saisie";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Portail du titulaire : la saisie d'une demande dans un formulaire HTML, et
// ce que le compte voit et règle pour les titulaires qu'il représente
// (produits, paiements, utilisateurs), toujours dans son périmètre.

function envoi(champs: Record<string, string | string[]>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(champs)) for (const x of Array.isArray(v) ? v : [v]) fd.append(k, x);
  return fd;
}

describe("saisie d'une demande", () => {
  const SAISIE = {
    nom: " Amlodipine Essai 5 mg ",
    forme: "comprimé",
    voie: "orale",
    dci_1: "Amlodipine",
    dosage_1: "0,5",
    unite_1: "mg",
    dci_2: "",
    dosage_2: "",
    unite_2: "",
    dci_3: "Excipient actif",
    dosage_3: "1 000",
    unite_3: "µg",
    presentations: "Boîte de 30\r\n\r\nBoîte de 90 ",
    code_atc: "c08ca01",
    fab_raison_sociale: "Fabricant d'essai",
    fab_pays: "in",
    fab_site: "",
    f_numero_lot: "L-1",
    f_urgence: "on",
    autre: "ignoré",
  };

  it("relit le produit et les champs du type, lignes vides écartées", () => {
    const fd = envoi(SAISIE);
    const r = controlerProduit(lireProduit(fd));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.produit.nom).toBe("Amlodipine Essai 5 mg");
    expect(r.produit.substances).toEqual([
      { dci: "Amlodipine", dosage: 0.5, unite: "mg" },
      { dci: "Excipient actif", dosage: 1000, unite: "µg" },
    ]);
    expect(r.produit.presentations).toEqual(["Boîte de 30", "Boîte de 90"]);
    expect(r.produit.code_atc).toBe("C08CA01");
    expect(r.produit.fabricant.pays).toBe("IN");
    expect(lireFormulaire(fd)).toEqual({ numero_lot: "L-1", urgence: "on" });
  });

  it("un dosage illisible est refusé avec la phrase du contrôle", () => {
    const r = controlerProduit(lireProduit(envoi({ ...SAISIE, dosage_1: "cinq" })));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.erreurs["substances.0.dosage"]).toBe("Dosage : un nombre positif.");
  });

  it("préremplit le formulaire depuis ce qui est enregistré", () => {
    const r = controlerProduit(lireProduit(envoi(SAISIE)));
    if (!r.ok) throw new Error("saisie refusée");
    const v = valeursProduit(r.produit);
    expect(v).toMatchObject({ nom: "Amlodipine Essai 5 mg", dci_1: "Amlodipine", dosage_1: "0,5", dci_2: "Excipient actif", dosage_2: "1000" });
    expect(v.presentations).toBe("Boîte de 30\nBoîte de 90");
    // Relire le formulaire prérempli rend le même produit.
    const r2 = controlerProduit(lireProduit(envoi(v)));
    expect(r2.ok && r2.produit).toEqual(r.produit);
    expect(lignesSubstances(r.produit)).toBe(3);
    expect(lignesSubstances({ substances: [1, 2, 3, 4] })).toBe(5);
    expect(valeursProduit(null).nom).toBe("");
    expect(valeursFormulaire({ urgence: true, absent: false, lot: "L-1", n: 2.5, vide: null })).toEqual({
      f_urgence: "on",
      f_absent: "",
      f_lot: "L-1",
      f_n: "2,5",
      f_vide: "",
    });
  });
});

describe.skipIf(!ESSAI_PG_URL)("portail du titulaire en base", () => {
  const JOUR = "2027-01-11";
  let sql: Sql;
  let agent: Compte;
  let resp: Compte;
  let collab: Compte;
  let limite: Compte;
  let autre: Compte;
  let titulaire: string;
  let repResp: string;
  let repCollab: string;
  let repLimite: string;
  let p1: string;
  let p2: string;
  let amm2: string;

  const ctx = (compte: Compte): Contexte => ({ sql, compte, jour: JOUR, adresseIp: "192.0.2.30" });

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

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_homologation_portail");
    agent = await creerCompte("agents", "guichet", ["dossiers.ouvrir", "homologation.representants"]);
    resp = await creerCompte("usagers", "responsable");
    collab = await creerCompte("usagers", "collaborateur");
    limite = await creerCompte("usagers", "limite");
    autre = await creerCompte("usagers", "autre");
    const [o] = await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle) values (array['titulaire'], 'Laboratoire d''essai', 'LABESSAI') returning id`;
    titulaire = o!.id;
    [p1, p2] = (await sql<{ id: string }[]>`
      insert into produit (nom, forme, titulaire_id) values ('Produit Un', 'comprimé', ${titulaire}), ('Produit Deux', 'sirop', ${titulaire})
      returning id`).map((x) => x.id) as [string, string];
    const [, a2] = await sql<{ id: string }[]>`
      insert into autorisation (type, numero, organisation_id, produit_id, statut, expire_le)
      values ('amm', 'AMM-P-001', ${titulaire}, ${p1}, 'valide', '2028-06-30'), ('amm', 'AMM-P-002', ${titulaire}, ${p2}, 'valide', '2027-03-31')
      returning id`;
    amm2 = a2!.id;
    [repResp, repCollab, repLimite] = (await sql<{ id: string }[]>`
      insert into representation (organisation_id, compte_id, qualite, produits, reference, cree_par)
      values (${titulaire}, ${resp.id}, 'responsable', null, 'Mandat 1', ${agent.id}),
             (${titulaire}, ${collab.id}, 'collaborateur', ${[p1]}::uuid[], null, ${agent.id}),
             (${titulaire}, ${limite.id}, 'responsable', ${[p1]}::uuid[], 'Mandat 2', ${agent.id})
      returning id`).map((x) => x.id) as [string, string, string];

    await publierCircuit(sql, { code: "homologation-amm", fonction: "rs", libelle: "Homologation : AMM", definition: CIRCUIT_AMM_EXEMPLE, compteId: agent.id });
    const qui = { compteId: agent.id, adresseIp: "192.0.2.30" };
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

  it("le responsable invite un utilisateur, dans son propre périmètre", async () => {
    const invitation = { courriel: "Nouveau@Essai.invalid", nom: "Nouveau", prenom: "", qualite: "collaborateur", produits: [p1] };
    // Seul un responsable invite, et seulement pour un titulaire qu'il représente.
    await expect(inviterRepresentant(ctx(collab), repCollab, invitation)).rejects.toThrow("Introuvable");
    await expect(inviterRepresentant(ctx(autre), repResp, invitation)).rejects.toThrow("Introuvable");
    await expect(inviterRepresentant(ctx(resp), repResp, { ...invitation, courriel: "pas une adresse" })).rejects.toThrow(
      "Indiquer une adresse électronique valide.",
    );

    await inviterRepresentant(ctx(resp), repResp, invitation);
    const [nv] = await sql<{ id: string; oidc_sub: string | null; cree_par: string }[]>`
      select id, oidc_sub, cree_par from compte where courriel = 'nouveau@essai.invalid'`;
    expect(nv).toMatchObject({ oidc_sub: null, cree_par: resp.id });
    expect((await representationsDuCompte(sql, nv!.id)).map((r) => [r.organisation, r.qualite, r.produits])).toEqual([["LABESSAI", "collaborateur", [p1]]]);
    expect(await sql`select type, lien from notification where compte_id = ${nv!.id}`).toEqual([{ type: "representation", lien: "/mon-espace" }]);
    await expect(inviterRepresentant(ctx(resp), repResp, invitation)).rejects.toThrow("nouveau@essai.invalid représente déjà LABESSAI.");

    // Un responsable limité à un produit ne confie que ce produit ; le responsable qu'il invite reçoit son périmètre.
    await expect(inviterRepresentant(ctx(limite), repLimite, { ...invitation, courriel: "x@essai.invalid", produits: [p2] })).rejects.toThrow(
      "Vous ne pouvez confier que les produits que vous représentez vous-même.",
    );
    await expect(inviterRepresentant(ctx(limite), repLimite, { ...invitation, courriel: "x@essai.invalid", produits: [] })).rejects.toThrow(
      "Vous ne pouvez confier que les produits que vous représentez vous-même.",
    );
    await inviterRepresentant(ctx(limite), repLimite, { ...invitation, courriel: "adjoint@essai.invalid", qualite: "responsable", produits: [] });
    const [adj] = await sql<{ id: string }[]>`select id from compte where courriel = 'adjoint@essai.invalid'`;
    expect((await representationsDuCompte(sql, adj!.id)).map((r) => [r.qualite, r.produits])).toEqual([["responsable", [p1]]]);

    const [m] = await mandatsDuCompte(sql, resp);
    expect(m!.gere).toBe(true);
    expect(m!.representants.map((x) => [x.courriel, x.qualite, x.jamais_connecte])).toEqual([
      ["limite@essai.invalid", "responsable", true],
      ["adjoint@essai.invalid", "responsable", true],
      ["responsable@essai.invalid", "responsable", true],
      ["collaborateur@essai.invalid", "collaborateur", true],
      ["nouveau@essai.invalid", "collaborateur", true],
    ]);
    expect(m!.produits.map((p) => p.nom)).toEqual(["Produit Deux", "Produit Un"]);
    expect((await mandatsDuCompte(sql, collab))[0]!.gere).toBe(false);
    expect(await mandatsDuCompte(sql, autre)).toEqual([]);
  });

  it("le responsable met fin à la représentation d'un autre, jamais à la sienne", async () => {
    const [nv] = await sql<{ id: string }[]>`select id from compte where courriel = 'nouveau@essai.invalid'`;
    const [rep] = await sql<{ id: string }[]>`select id from representation where compte_id = ${nv!.id}`;
    await expect(finirRepresentation(ctx(collab), repCollab, rep!.id)).rejects.toThrow("Introuvable");
    await expect(finirRepresentation(ctx(resp), repResp, repResp)).rejects.toThrow(
      "Vous ne pouvez pas mettre fin à votre propre représentation : adressez-vous à l'agence.",
    );
    await finirRepresentation(ctx(resp), repResp, rep!.id);
    expect(await representationsDuCompte(sql, nv!.id)).toEqual([]);
    await expect(finirRepresentation(ctx(resp), repResp, rep!.id)).rejects.toThrow("Introuvable");
    // Invité de nouveau : une nouvelle représentation, le même compte.
    await inviterRepresentant(ctx(resp), repResp, { courriel: "nouveau@essai.invalid", nom: "Nouveau", prenom: "", qualite: "collaborateur", produits: [p2] });
    expect((await representationsDuCompte(sql, nv!.id)).map((r) => r.produits)).toEqual([[p2]]);
    const journal = await sql<{ operation: string }[]>`
      select details->>'operation' as operation from evenement where action = 'representation' order by id`;
    expect(journal.map((x) => x.operation)).toEqual(["invitation", "invitation", "fin", "invitation"]);
  });

  it("produits, paiements et demandes à faire suivent le périmètre", async () => {
    const { numero } = await ouvrirDemande(ctx(resp), { typeCode: "renouvellement", representationId: repResp, autorisationId: amm2 });
    const [d] = await sql<{ id: string }[]>`select id from dossier where numero = ${numero}`;
    await sql`
      insert into paiement (dossier_id, objet, montant, reference, canal, statut, cree_par, paye_le, transaction)
      values (${d!.id}, 'redevance', 500000, 'ESSAI-PORTAIL-1', 'simulation', 'paye', ${resp.id}, now(), 'SIMULATION-1')`;

    const [pr] = await produitsDuCompte(sql, resp.id);
    expect(pr!.autorisations.map((a) => [a.numero, a.renouvellement])).toEqual([
      ["AMM-P-002", numero],
      ["AMM-P-001", null],
    ]);
    const [pc] = await produitsDuCompte(sql, collab.id);
    expect(pc!.autorisations.map((a) => a.numero)).toEqual(["AMM-P-001"]);

    expect((await paiementsDuCompte(sql, resp.id)).map((p) => [p.numero, p.montant, p.titulaire])).toEqual([[numero, 500000, "LABESSAI"]]);
    expect(await paiementsDuCompte(sql, collab.id)).toEqual([]);
    expect(await paiementsDuCompte(sql, autre.id)).toEqual([]);

    // La demande ouverte, pas encore déposée, attend son auteur.
    expect(await resumePortail(sql, resp)).toEqual({ aFaire: 1, titulaire: true });
    expect(await resumePortail(sql, collab)).toEqual({ aFaire: 0, titulaire: true });
    expect(await resumePortail(sql, autre)).toEqual({ aFaire: 0, titulaire: false });
  });

  it("l'agence enregistre un représentant sur la foi d'un mandat, et y met fin", async () => {
    const guichet = await creerCompte("agents", "sansdroit", ["dossiers.ouvrir"]);
    const mandat = { courriel: "Cabinet@Essai.invalid", nom: "Cabinet", prenom: "Conseil", qualite: "mandataire", produits: [p1], reference: "Mandat du 02/01/2027" };
    // Le droit homologation.representants, un titulaire existant et actif, un mandat cité.
    await expect(enregistrerRepresentation(ctx(guichet), titulaire, mandat)).rejects.toThrow("Introuvable");
    await expect(enregistrerRepresentation(ctx(resp), titulaire, mandat)).rejects.toThrow("Introuvable");
    await expect(enregistrerRepresentation(ctx(agent), "pas-un-identifiant", mandat)).rejects.toThrow("Introuvable");
    await expect(enregistrerRepresentation(ctx(agent), titulaire, { ...mandat, reference: " " })).rejects.toThrow(
      "Indiquer le mandat ou la lettre qui fonde la représentation (référence, date).",
    );
    await expect(enregistrerRepresentation(ctx(agent), titulaire, { ...mandat, produits: [crypto.randomUUID()] })).rejects.toThrow(
      "Choisir des produits du titulaire.",
    );
    const [ferme] = await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, actif) values (array['titulaire'], 'Titulaire fermé', false) returning id`;
    await expect(enregistrerRepresentation(ctx(agent), ferme!.id, mandat)).rejects.toThrow("Cette organisation est désactivée");

    await enregistrerRepresentation(ctx(agent), titulaire, mandat);
    const [cab] = await sql<{ id: string; cree_par: string }[]>`select id, cree_par from compte where courriel = 'cabinet@essai.invalid'`;
    expect(cab!.cree_par).toBe(agent.id);
    expect((await representationsDuCompte(sql, cab!.id)).map((r) => [r.organisation, r.qualite, r.produits])).toEqual([["LABESSAI", "mandataire", [p1]]]);
    await expect(enregistrerRepresentation(ctx(agent), titulaire, mandat)).rejects.toThrow("cabinet@essai.invalid représente déjà LABESSAI.");

    let reps = await representantsDe(sql, titulaire);
    const vu = reps.enCours.find((x) => x.courriel === "cabinet@essai.invalid");
    expect(vu).toMatchObject({ qualite: "mandataire", reference: "Mandat du 02/01/2027", produits: [p1], par: "Essai guichet", jamais_connecte: true });
    // Responsables d'abord, puis mandataires, puis collaborateurs.
    const rangs = reps.enCours.map((x) => ({ responsable: 0, mandataire: 1, collaborateur: 2 })[x.qualite]);
    expect(rangs).toEqual([...rangs].sort());
    expect(reps.produits.map((x) => x.nom)).toEqual(["Produit Deux", "Produit Un"]);

    // L'agence met fin, y compris à la représentation d'un responsable, avec un motif.
    await expect(finirRepresentationParAgent(ctx(agent), repResp, "")).rejects.toThrow("Indiquer le motif");
    await expect(finirRepresentationParAgent(ctx(guichet), repResp, "Mandat révoqué")).rejects.toThrow("Introuvable");
    expect(await finirRepresentationParAgent(ctx(agent), repResp, "Mandat révoqué le 05/01/2027")).toEqual({ organisationId: titulaire });
    expect(await representationsDuCompte(sql, resp.id)).toEqual([]);
    await expect(finirRepresentationParAgent(ctx(agent), repResp, "Encore")).rejects.toThrow("Introuvable");
    reps = await representantsDe(sql, titulaire);
    expect(reps.enCours.some((x) => x.id === repResp)).toBe(false);
    expect(reps.termines.map((x) => x.courriel)).toContain("responsable@essai.invalid");

    const journal = await sql<{ operation: string; details: Record<string, unknown> }[]>`
      select details->>'operation' as operation, details from evenement where action = 'representation' order by id desc limit 2`;
    expect(journal.map((x) => x.operation)).toEqual(["fin", "mandat"]);
    expect(journal[0]!.details).toMatchObject({ par: "agence", motif: "Mandat révoqué le 05/01/2027", compte: resp.id });
    expect(journal[1]!.details).toMatchObject({ reference: "Mandat du 02/01/2027", qualite: "mandataire", nouveau_compte: true });
  });

  it("le journal reste intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
