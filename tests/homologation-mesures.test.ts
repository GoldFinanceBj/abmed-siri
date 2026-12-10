import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { journaliser, verifierJournal } from "@/lib/journal";
import type { Stockage } from "@/lib/stockage";
import { controlerDefinition } from "@/modules/circuits/definition";
import { franchirTx, publierCircuit } from "@/modules/circuits/moteur";
import { produireDocument, publierModele } from "@/modules/documents/documents";
import type { Convertisseur } from "@/modules/documents/gotenberg";
import { chargerFiche } from "@/modules/dossiers/fiche";
import { etatActes, preparerActe, publierActe, signerActe, type ContexteActes } from "@/modules/homologation/actes";
import { controlerPreparation, dureeSuspensionEnClair, natureDeLaDemande, resumeVie } from "@/modules/homologation/actes-regles";
import { CIRCUIT_MESURE_EXEMPLE, ROLES_HOMOLOGATION_EXEMPLE } from "@/modules/homologation/circuit-exemple";
import { mesuresPossibles, ouvrirMesure, typesAuDepot } from "@/modules/homologation/depot";
import { statutsVises } from "@/modules/homologation/depot-regles";
import { traiterEcheancesAutorisations } from "@/modules/homologation/echeances";
import { PARAMETRE_EXEMPLE } from "@/modules/homologation/exemple";
import { gesteDeLEtape } from "@/modules/homologation/instruction-regles";
import { enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/homologation/parametrage";
import { controlerParametre } from "@/modules/homologation/regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Mesures sur une AMM (HO-PC-0011) : suspension, retrait, levée de la
// suspension, ouvertes d'office depuis la fiche de l'autorisation, puis
// l'acte (édition, signature qui prend effet, notification et publication).
// L'échéancier met fin aux suspensions à leur terme, fait échoir les AMM
// arrivées à leur terme et prévient le titulaire avant l'échéance.

const P = PARAMETRE_EXEMPLE;
const type = (code: string) => P.types.find((t) => t.code === code)!;

describe("règles des mesures", () => {
  it("chaque mesure vise ses statuts ; la nature de l'acte vient du type", () => {
    expect(statutsVises(type("suspension"))).toEqual(["valide"]);
    expect(statutsVises(type("retrait"))).toEqual(["valide", "suspendue", "expiree"]);
    expect(statutsVises(type("levee"))).toEqual(["suspendue"]);
    expect(statutsVises(type("renouvellement"))).toEqual(["valide", "expiree"]);
    expect(statutsVises(type("variation"))).toEqual(["valide"]);
    expect(natureDeLaDemande("mesure", "suspension")).toBe("suspension");
    expect(natureDeLaDemande("mesure", "levee")).toBe("levee");
    expect(() => natureDeLaDemande("mesure")).toThrow();
  });

  it("les réglages d'exemple sont valides ; une mesure dit ce qu'elle décide, et elle seule", () => {
    expect(controlerParametre(P).ok).toBe(true);
    const sansMesure = structuredClone(P);
    sansMesure.types.find((t) => t.code === "retrait")!.mesure = null;
    expect(controlerParametre(sansMesure)).toMatchObject({ ok: false, erreurs: [expect.stringContaining("mesure décidée")] });
    const intrus = structuredClone(P);
    intrus.types[0]!.mesure = "retrait";
    expect(controlerParametre(intrus)).toMatchObject({ ok: false, erreurs: [expect.stringContaining("seule une mesure")] });
  });

  it("préparation : la suspension et le retrait sont motivés ; seule la suspension a une durée", () => {
    const sans = { nature_variation: null, prix_demande: null };
    expect(controlerPreparation("suspension", P, { duree_mois: "3" }, sans)).toEqual({
      ok: false,
      erreur: "Indiquez la motivation de la suspension : elle figure dans l'acte.",
    });
    expect(controlerPreparation("suspension", P, { duree_mois: "3", observations: "Lots non conformes." }, sans)).toMatchObject({
      ok: true,
      saisie: { duree_mois: 3, observations: "Lots non conformes." },
    });
    expect(controlerPreparation("suspension", P, { duree_mois: "", observations: "Lots non conformes." }, sans)).toMatchObject({ ok: true, saisie: { duree_mois: null } });
    expect(controlerPreparation("suspension", P, { duree_mois: "0", observations: "Lots non conformes." }, sans)).toMatchObject({ ok: false });
    expect(controlerPreparation("retrait", P, {}, sans)).toEqual({ ok: false, erreur: "Indiquez la motivation du retrait : elle figure dans l'acte." });
    expect(controlerPreparation("retrait", P, { duree_mois: "3", observations: "Balance bénéfice-risque défavorable." }, sans)).toMatchObject({
      ok: true,
      saisie: { duree_mois: null },
    });
    expect(controlerPreparation("levee", P, {}, sans)).toMatchObject({ ok: true, saisie: { duree_mois: null, observations: "" } });
    expect([dureeSuspensionEnClair(3), dureeSuspensionEnClair(12), dureeSuspensionEnClair(null)]).toEqual(["3 mois", "1 an", "jusqu'à sa levée"]);
  });

  it("l'histoire dit la suspension, sa fin et l'expiration", () => {
    expect(resumeVie("suspension", { du: "2027-03-15", jusquau: "2027-06-14" })).toBe("Suspendue jusqu'au 14/06/2027");
    expect(resumeVie("suspension", { du: "2027-03-15", jusquau: null })).toBe("Suspendue jusqu'à sa levée");
    expect(resumeVie("expiration", { echeance: "2027-12-31" })).toBe("Arrivée à échéance le 31/12/2027");
    expect(resumeVie("expiration", {})).toBe("Arrivée à échéance");
  });

  it("le circuit d'exemple : examen, puis édition, signature (ou renvoi), publication", () => {
    expect(controlerDefinition(CIRCUIT_MESURE_EXEMPLE).ok).toBe(true);
    expect(gesteDeLEtape(CIRCUIT_MESURE_EXEMPLE, "examen")).toBeNull();
    expect(gesteDeLEtape(CIRCUIT_MESURE_EXEMPLE, "edition")).toBe("edition");
    expect(gesteDeLEtape(CIRCUIT_MESURE_EXEMPLE, "signatures")).toBe("signature");
    expect(gesteDeLEtape(CIRCUIT_MESURE_EXEMPLE, "publication")).toBe("publication");
  });
});

describe.skipIf(!ESSAI_PG_URL)("mesures en base", () => {
  const JOUR = "2027-03-01";
  let sql: Sql;
  let collab: Compte;
  let suivi: Compte;
  let signataire: Compte;
  let resp: Compte;
  let titulaire: string;
  /** AMM en vigueur : suspendue trois mois, puis retirée. */
  let ammA: string;
  /** AMM suspendue jusqu'au 31/07/2027 : sa levée devient sans objet à ce terme. */
  let ammC: string;
  /** AMM suspendue sans terme : levée. */
  let ammF: string;
  /** AMM qui arrive à échéance le 31/12/2027 : alertes, puis expiration. */
  let ammB: string;
  /** AMM dont l'échéance est déjà proche au premier passage : une seule alerte. */
  let ammG: string;
  let suspension: string;
  const rendus: string[] = [];

  const ctxDepot = (compte: Compte, jour = JOUR) => ({ sql, compte, jour, adresseIp: "192.0.2.70" });
  const ctx = (compte: Compte, jour: string): ContexteActes => ({ sql, compte, jour, adresseIp: "192.0.2.70", pays: "bj", origine: "https://siri.essai.invalid" });
  const stockage = { ecrire: async () => undefined, supprimer: async () => undefined } as unknown as Stockage;
  const convertir: Convertisseur = async (x) => {
    rendus.push(x.html);
    return new TextEncoder().encode("%PDF-1.7\n%%EOF\n");
  };
  const dernier = () =>
    (rendus.at(-1)!.match(/<main>([\s\S]*)<\/main>/)?.[1] ?? "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim();

  async function creerCompte(espace: "agents" | "usagers", nom: string, role?: string): Promise<Compte> {
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values (${espace}, ${`${nom}@essai.invalid`}, ${nom}, 'Essai') returning id`;
    if (role) await sql`insert into affectation (compte_id, role_id) select ${c!.id}, id from role where code = ${role}`;
    return (await chargerCompte(sql, "bj", c!.id, JOUR))!;
  }

  async function amm(numero: string, nom: string, statut: string, expire: string, suspensionFin: string | null = null): Promise<string> {
    const [p] = await sql<{ id: string }[]>`insert into produit (nom, titulaire_id, forme) values (${nom}, ${titulaire}, 'comprimé') returning id`;
    const [a] = await sql<{ id: string }[]>`
      insert into autorisation (type, numero, organisation_id, produit_id, statut, delivree_le, expire_le, suspension_fin, publiee_le)
      values ('amm', ${numero}, ${titulaire}, ${p!.id}, ${statut}, '2024-01-10', ${expire}, ${suspensionFin}, '2024-01-15') returning id`;
    return a!.id;
  }

  async function suite(numero: string, action: string, jour: string, o: { declencheur?: string; motif?: string } = {}) {
    const [d] = await sql<{ id: string }[]>`select id from dossier where numero = ${numero}`;
    await sql.begin(async (tx) => {
      const r = await franchirTx(tx, { dossierId: d!.id, action, compteId: collab.id, jour, autoriser: () => true, ...o });
      await journaliser(tx, r.evenements);
    });
  }

  const etat = async (id: string) =>
    (await sql<{ statut: string; suspension_fin: string | null; expire_le: string }[]>`
      select statut, suspension_fin::text, expire_le::text from autorisation where id = ${id}`)[0]!;
  const vie = (id: string) =>
    sql<{ nature: string; le: string; statut: string; details: Record<string, unknown> }[]>`
      select nature, le::text, statut, details from vie_autorisation where autorisation_id = ${id} order by cree_le`;
  const dossier = async (numero: string) =>
    (await sql<{ etape_code: string; statut: string }[]>`select etape_code, statut from dossier where numero = ${numero}`)[0]!;
  const acte = async (numero: string) =>
    (await sql<{ id: string; document_id: string; statut: string }[]>`
      select a.id, a.document_id, a.statut from acte_homologation a join dossier d on d.id = a.dossier_id
      where d.numero = ${numero} and a.statut <> 'retire'`)[0]!;
  const pret = async (numero: string) => expect(await produireDocument(sql, stockage, convertir, "bj", (await acte(numero)).document_id)).toBe("pret");
  const alertes = () =>
    sql<{ titre: string }[]>`select titre from notification where compte_id = ${resp.id} and type = 'echeance_amm' order by cree_le, titre`;

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_homologation_mesures");
    await sql`insert into role ${sql(ROLES_HOMOLOGATION_EXEMPLE.map((r) => ({ code: r.code, libelle: r.libelle, profil: r.profil, espace: "agents" })))}`;
    await sql`insert into role_droit (role_id, droit) select id, 'homologation.signer' from role where code = 'signataire'`;
    await sql`insert into role_droit (role_id, droit) select id, 'homologation.mesures' from role where code = 'collaborateur_homologation'`;
    collab = await creerCompte("agents", "collab", "collaborateur_homologation");
    suivi = await creerCompte("agents", "suivi", "charge_suivi_homologation");
    signataire = await creerCompte("agents", "dg", "signataire");
    resp = await creerCompte("usagers", "responsable");
    const [o] = await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle) values (array['titulaire'], 'Laboratoire des mesures', 'LABMES') returning id`;
    titulaire = o!.id;
    await sql`
      insert into representation (organisation_id, compte_id, qualite, produits, reference, cree_par)
      values (${titulaire}, ${resp.id}, 'responsable', null, 'Mandat 2027-07', ${suivi.id})`;
    ammA = await amm("AMM-BJ-2024-0001", "Amoxi Mesure 500 mg", "valide", "2029-01-09");
    ammC = await amm("AMM-BJ-2024-0003", "Cipro Mesure 250 mg", "suspendue", "2029-01-09", "2027-07-31");
    ammF = await amm("AMM-BJ-2024-0006", "Fluco Mesure 150 mg", "suspendue", "2029-01-09");
    ammB = await amm("AMM-BJ-2022-0002", "Bétaméthasone Mesure", "valide", "2027-12-31");
    ammG = await amm("AMM-BJ-2022-0007", "Gliclazide Mesure 80 mg", "valide", "2027-08-10");

    await publierCircuit(sql, { code: "homologation-mesure", fonction: "rs", libelle: "Homologation : mesures", definition: CIRCUIT_MESURE_EXEMPLE, compteId: suivi.id });
    const qui = { compteId: suivi.id, adresseIp: "192.0.2.70" };
    await ouvrirBrouillon(sql, qui);
    const reglages = structuredClone(PARAMETRE_EXEMPLE);
    for (const t of reglages.types) if (t.famille === "mesure") t.circuit = "homologation-mesure";
    await enregistrerBrouillon(sql, 1, reglages);
    await publierBrouillon(sql, qui, 1);
    for (const [code, corps] of [
      ["decision_suspension", "<h1>Suspension de l'{{acte.sigle}} n° {{acte.numero}}</h1><p>Origine : {{acte.origine}}. Faits : {{acte.objet}}</p><p>Durée : {{acte.mesure_duree}}. Motivation : {{acte.observations}}</p>"],
      ["decision_retrait", "<h1>Retrait de l'{{acte.sigle}} n° {{acte.numero}}</h1><p>Motivation : {{acte.observations}}</p>"],
      ["decision_levee", "<h1>Levée de la suspension de l'{{acte.sigle}} n° {{acte.numero}}</h1><p>Valable jusqu'au {{acte.expire_le}}.</p>"],
    ] as const) {
      await publierModele(sql, { code, libelle: `Modèle d'essai (${code})`, fonction: "rs", visibilite: "dossier", gabarit: corps, compteId: null });
    }
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("une mesure s'ouvre d'office depuis l'AMM, par l'agent qui en a le droit ; une seule à la fois", async () => {
    const o = { typeCode: "suspension", autorisationId: ammA, origine: "Direction de la pharmacovigilance", formulaire: { faits: "Signal n° 12 : lots non conformes." } };
    await expect(ouvrirMesure(ctxDepot(suivi), o)).rejects.toThrow("Introuvable");
    await expect(ouvrirMesure(ctxDepot(resp), o)).rejects.toThrow("Introuvable");
    await expect(ouvrirMesure(ctxDepot(collab), { ...o, origine: "x" })).rejects.toThrow("Indiquez d'où vient la mesure");
    await expect(ouvrirMesure(ctxDepot(collab), { ...o, formulaire: {} })).rejects.toThrow(/obligatoire/);
    await expect(ouvrirMesure(ctxDepot(collab), { ...o, typeCode: "levee" })).rejects.toThrow("ne s'y applique pas");

    const avant = (await mesuresPossibles(sql, ammA, JOUR))!;
    expect(avant.enCours).toBeNull();
    expect(avant.types.map((t) => [t.type.code, t.ferme === null])).toEqual([
      ["suspension", true],
      ["retrait", true],
      ["levee", false],
      ["arret_commercialisation", true],
    ]);
    expect(await mesuresPossibles(sql, "pas-un-uuid", JOUR)).toBeNull();

    suspension = (await ouvrirMesure(ctxDepot(collab), o)).numero;
    expect(await dossier(suspension)).toEqual({ etape_code: "examen", statut: "en_cours" });
    expect(
      await sql`select h.canal, h.famille, h.redevance, h.origine, h.depose_le::text, d.demandeur_id from demande_homologation h join dossier d on d.id = h.dossier_id where d.numero = ${suspension}`,
    ).toEqual([{ canal: "office", famille: "mesure", redevance: 0, origine: "Direction de la pharmacovigilance", depose_le: JOUR, demandeur_id: null }]);
    // Deux décisions contraires ne s'instruisent pas en même temps.
    await expect(ouvrirMesure(ctxDepot(collab), { ...o, typeCode: "retrait" })).rejects.toThrow(/déjà en cours/);
    expect((await mesuresPossibles(sql, ammA, JOUR))!.enCours).toEqual({ numero: suspension, libelle: expect.any(String) });
    // Au portail, seule la mesure que le titulaire demande lui-même apparaît.
    const portail = await typesAuDepot(sql, JOUR, "portail");
    expect(portail.types.filter((t) => t.type.famille === "mesure").map((t) => t.type.code)).toEqual(["arret_commercialisation"]);
  });

  it("la suspension, motivée et datée, prend effet à la signature ; le titulaire en est notifié", async () => {
    await suite(suspension, "proposer", "2027-03-02");
    const f = (await chargerFiche(sql, suspension))!;
    expect(await etatActes(sql, collab, f, "2027-03-02")).toMatchObject({ nature: "suspension", geste: "edition", peutAgir: true, origine: "Direction de la pharmacovigilance", mesureCaduque: null });
    expect(await preparerActe(ctx(collab, "2027-03-02"), suspension, "edition", { duree_mois: "3" })).toEqual({
      ok: false,
      erreurs: { _: "Indiquez la motivation de la suspension : elle figure dans l'acte." },
    });
    expect(await preparerActe(ctx(collab, "2027-03-02"), suspension, "edition", { duree_mois: "3", observations: "Risque pour les patients." })).toMatchObject({ ok: true });
    await pret(suspension);
    expect(dernier()).toContain("n° AMM-BJ-2024-0001 Origine : Direction de la pharmacovigilance. Faits : Signal n° 12 : lots non conformes. Durée : 3 mois. Motivation : Risque pour les patients.");
    expect(await signerActe(ctx(signataire, "2027-03-15"), suspension, "signatures", { le: "2027-03-15" })).toEqual({ ok: true, documents: [] });
    expect(await etat(ammA)).toMatchObject({ statut: "suspendue", suspension_fin: "2027-06-14" });
    expect(await vie(ammA)).toEqual([
      { nature: "suspension", le: "2027-03-15", statut: "suspendue", details: expect.objectContaining({ du: "2027-03-15", jusquau: "2027-06-14", duree_mois: 3 }) },
    ]);
    expect(await publierActe(ctx(collab, "2027-03-16"), suspension, "publication", { le: "2027-03-16" })).toEqual({ ok: true, documents: [] });
    expect(await dossier(suspension)).toEqual({ etape_code: "prise", statut: "clos" });
    expect(await sql`select titre from notification where compte_id = ${resp.id} and type = 'document'`).toEqual([{ titre: expect.stringContaining(suspension) }]);
    expect(await sql`select statut from repertoire_public where id = ${ammA}`).toEqual([{ statut: "suspendue" }]);
  });

  it("la suspension prend fin d'elle-même le lendemain de son terme", async () => {
    expect(await traiterEcheancesAutorisations(sql, "2027-06-14")).toMatchObject({ finsSuspension: 0, expirations: 0 });
    expect(await etat(ammA)).toMatchObject({ statut: "suspendue" });
    expect(await traiterEcheancesAutorisations(sql, "2027-06-15")).toMatchObject({ finsSuspension: 1, expirations: 0 });
    expect(await etat(ammA)).toEqual({ statut: "valide", suspension_fin: null, expire_le: "2029-01-09" });
    expect((await vie(ammA)).at(-1)).toEqual({ nature: "fin_suspension", le: "2027-06-15", statut: "valide", details: { fin: "2027-06-14" } });
    expect(await traiterEcheancesAutorisations(sql, "2027-06-15")).toMatchObject({ finsSuspension: 0 });
  });

  it("une levée devient sans objet quand la suspension arrive à son terme ; une autre est signée", async () => {
    const { numero } = await ouvrirMesure(ctxDepot(collab, "2027-07-01"), { typeCode: "levee", autorisationId: ammC, origine: "Demande du titulaire", formulaire: { faits: "Lots rappelés et détruits." } });
    await suite(numero, "proposer", "2027-07-02");
    expect(await traiterEcheancesAutorisations(sql, "2027-08-01")).toMatchObject({ finsSuspension: 1 });
    expect(await etat(ammC)).toMatchObject({ statut: "valide" });
    const e = (await etatActes(sql, collab, (await chargerFiche(sql, numero))!, "2027-08-01"))!;
    expect(e.mesureCaduque).toContain("ne s'y applique plus");
    await expect(preparerActe(ctx(collab, "2027-08-01"), numero, "edition", {})).rejects.toThrow("ne s'y applique plus");
    await suite(numero, "classer", "2027-08-01", { motif: "Suspension arrivée à son terme." });
    expect(await dossier(numero)).toEqual({ etape_code: "sans_suite", statut: "clos" });

    const levee = (await ouvrirMesure(ctxDepot(collab, "2027-08-02"), { typeCode: "levee", autorisationId: ammF, origine: "Direction de l'inspection", formulaire: { faits: "CAPA soldées." } })).numero;
    await suite(levee, "proposer", "2027-08-02");
    expect(await preparerActe(ctx(collab, "2027-08-02"), levee, "edition", {})).toMatchObject({ ok: true });
    await pret(levee);
    expect(dernier()).toContain("Valable jusqu'au 09/01/2029.");
    expect(await signerActe(ctx(signataire, "2027-08-03"), levee, "signatures", { le: "2027-08-03" })).toEqual({ ok: true, documents: [] });
    expect(await etat(ammF)).toEqual({ statut: "valide", suspension_fin: null, expire_le: "2029-01-09" });
    expect((await vie(ammF)).map((v) => [v.nature, v.statut])).toEqual([["levee", "valide"]]);
  });

  it("le retrait, motivé, est définitif", async () => {
    const { numero } = await ouvrirMesure(ctxDepot(collab, "2027-08-04"), { typeCode: "retrait", autorisationId: ammA, origine: "Commission nationale", formulaire: { faits: "Rapport bénéfice-risque défavorable." } });
    await suite(numero, "proposer", "2027-08-04");
    expect(await preparerActe(ctx(collab, "2027-08-04"), numero, "edition", {})).toEqual({ ok: false, erreurs: { _: "Indiquez la motivation du retrait : elle figure dans l'acte." } });
    expect(await preparerActe(ctx(collab, "2027-08-04"), numero, "edition", { observations: "Rapport bénéfice-risque défavorable." })).toMatchObject({ ok: true });
    await pret(numero);
    expect(dernier()).toContain("Motivation : Rapport bénéfice-risque défavorable.");
    expect(await signerActe(ctx(signataire, "2027-08-05"), numero, "signatures", { le: "2027-08-05" })).toEqual({ ok: true, documents: [] });
    expect(await etat(ammA)).toMatchObject({ statut: "retiree", suspension_fin: null });
    expect((await vie(ammA)).map((v) => v.nature)).toEqual(["suspension", "fin_suspension", "retrait"]);
    // Le retrait est définitif : plus aucune mesure ne s'y applique.
    expect((await mesuresPossibles(sql, ammA, "2027-08-05"))!.types.every((t) => t.ferme !== null)).toBe(true);
  });

  it("le titulaire est prévenu avant l'échéance, une fois par seuil ; l'AMM échoit à son terme", async () => {
    // Réglages : alertes à 180, 90 et 30 jours. Passages déjà faits : 14/06, 15/06 et 01/08/2027.
    const titres = async (numero: string) => (await alertes()).map((x) => x.titre).filter((t) => t.includes(numero));
    const texte = (numero: string, produit: string, echeance: string, reste: string) =>
      `AMM ${numero} (${produit}) : échéance le ${echeance}, dans ${reste}. Pensez à demander son renouvellement.`;
    // G (échéance le 10/08/2027) : au premier passage, à 57 jours, une seule alerte pour les seuils de 180 et 90 jours ; puis celle de 30 jours.
    expect(await titres("AMM-BJ-2022-0007")).toEqual([
      texte("AMM-BJ-2022-0007", "Gliclazide Mesure 80 mg", "10/08/2027", "57 jours"),
      texte("AMM-BJ-2022-0007", "Gliclazide Mesure 80 mg", "10/08/2027", "9 jours"),
    ]);
    expect(await sql`select jours, le::text, prevenus from alerte_expiration where autorisation_id = ${ammG} order by jours desc`).toEqual([
      { jours: 180, le: "2027-06-14", prevenus: 1 },
      { jours: 90, le: "2027-06-14", prevenus: 1 },
      { jours: 30, le: "2027-08-01", prevenus: 1 },
    ]);
    expect(await traiterEcheancesAutorisations(sql, "2027-08-02")).toEqual({ finsSuspension: 0, expirations: 0, alertes: 0 });
    // B (échéance le 31/12/2027) : 152, 90 et 11 jours avant ; G échoit entre-temps.
    expect(await traiterEcheancesAutorisations(sql, "2027-10-02")).toEqual({ finsSuspension: 0, expirations: 1, alertes: 1 });
    expect(await traiterEcheancesAutorisations(sql, "2027-12-20")).toEqual({ finsSuspension: 0, expirations: 0, alertes: 1 });
    expect(await titres("AMM-BJ-2022-0002")).toEqual(
      ["152 jours", "90 jours", "11 jours"].map((r) => texte("AMM-BJ-2022-0002", "Bétaméthasone Mesure", "31/12/2027", r)),
    );
    expect(await sql`select jours, le::text from alerte_expiration where autorisation_id = ${ammB} order by jours desc`).toEqual([
      { jours: 180, le: "2027-08-01" },
      { jours: 90, le: "2027-10-02" },
      { jours: 30, le: "2027-12-20" },
    ]);
    expect(await etat(ammG)).toMatchObject({ statut: "expiree" });
    expect((await vie(ammG)).at(-1)).toEqual({ nature: "expiration", le: "2027-08-11", statut: "expiree", details: { echeance: "2027-08-10" } });
    expect(await traiterEcheancesAutorisations(sql, "2027-12-31")).toEqual({ finsSuspension: 0, expirations: 0, alertes: 0 });
    expect(await traiterEcheancesAutorisations(sql, "2028-01-01")).toEqual({ finsSuspension: 0, expirations: 1, alertes: 0 });
    expect(await etat(ammB)).toMatchObject({ statut: "expiree" });
    expect(await sql`select statut from repertoire_public where id = ${ammB}`).toEqual([{ statut: "expiree" }]);
    // Les alertes ne se réécrivent pas.
    await expect(sql`update alerte_expiration set prevenus = 0 where autorisation_id = ${ammB}`).rejects.toThrow();
    await expect(sql`delete from alerte_expiration where autorisation_id = ${ammB}`).rejects.toThrow();
  });

  it("le journal reste intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
