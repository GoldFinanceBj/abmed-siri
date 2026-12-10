import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, peutVoirDocument, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { journaliser, verifierJournal } from "@/lib/journal";
import type { Stockage } from "@/lib/stockage";
import { controlerDefinition } from "@/modules/circuits/definition";
import { franchirTx, publierCircuit } from "@/modules/circuits/moteur";
import { documentsDeLObjet, produireDocument, publierModele } from "@/modules/documents/documents";
import type { Convertisseur } from "@/modules/documents/gotenberg";
import { chargerFiche } from "@/modules/dossiers/fiche";
import { actesAuParapheur, etatActes, preparerActe, prixEnVigueur, publierActe, renvoyerActe, signerActe, type ContexteActes } from "@/modules/homologation/actes";
import {
  controlerPreparation,
  finSuspension,
  natureDeLaDemande,
  numeroAutorisation,
  periodeDelivrance,
  periodeRenouvellement,
  resumeVie,
  validiteEnClair,
} from "@/modules/homologation/actes-regles";
import { CIRCUIT_AMM_EXEMPLE, ROLES_HOMOLOGATION_EXEMPLE } from "@/modules/homologation/circuit-exemple";
import { ouvrirDemande, payerEtDeposer } from "@/modules/homologation/depot";
import { PARAMETRE_EXEMPLE } from "@/modules/homologation/exemple";
import { gesteDeLEtape } from "@/modules/homologation/instruction-regles";
import { enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/homologation/parametrage";
import { chercherMedicaments, medicamentDuCode, medicamentPublic } from "@/modules/homologation/repertoire";
import { histoires } from "@/modules/homologation/vie";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Actes de l'homologation : après l'avis favorable, l'acte est préparé depuis
// le dossier (numéro réservé, rien de ressaisi), signé par le signataire
// habilité (effet à la signature : l'AMM naît, est renouvelée, voit sa
// variation ou son prix inscrits), ou renvoyé au rédacteur ; puis notifié au
// titulaire et inscrit au répertoire public. Le demandeur ne lit l'acte
// qu'une fois publié.

const P = PARAMETRE_EXEMPLE;

describe("règles des actes", () => {
  it("numéro, validité en clair, nature de l'acte selon la demande", () => {
    expect(numeroAutorisation("bj", "AMM", 2026, 7)).toBe("BJ-AMM-2026-0007");
    expect(numeroAutorisation("bj", "EUA", 2027, 1234)).toBe("BJ-EUA-2027-1234");
    expect([60, 12, 18, 24].map(validiteEnClair)).toEqual(["5 ans", "1 an", "18 mois", "2 ans"]);
    expect(["initiale", "temporaire", "renouvellement", "variation", "prix"].map((f) => natureDeLaDemande(f as never))).toEqual([
      "delivrance",
      "delivrance",
      "renouvellement",
      "variation",
      "prix",
    ]);
  });

  it("périodes : délivrance à la signature, renouvellement sans interruption avant l'échéance, suspension datée", () => {
    expect(periodeDelivrance("2027-03-05", 60)).toEqual({ du: "2027-03-05", au: "2032-03-04" });
    expect(periodeDelivrance("2027-03-01", 60)).toEqual({ du: "2027-03-01", au: "2032-02-29" });
    expect(periodeRenouvellement("2027-05-10", "2027-06-30", 60)).toEqual({ du: "2027-07-01", au: "2032-06-30" });
    expect(periodeRenouvellement("2027-06-30", "2027-06-30", 60)).toEqual({ du: "2027-07-01", au: "2032-06-30" });
    expect(periodeRenouvellement("2027-08-01", "2027-06-30", 60)).toEqual({ du: "2027-08-01", au: "2032-07-31" });
    expect(periodeRenouvellement("2027-08-01", null, 12)).toEqual({ du: "2027-08-01", au: "2028-07-31" });
    expect(finSuspension("2027-03-15", 3)).toBe("2027-06-14");
    expect(finSuspension("2027-03-15", null)).toBeNull();
  });

  it("préparation : nature de variation connue des réglages, prix retenu, rien d'autre", () => {
    const sans = { nature_variation: null, prix_demande: null };
    expect(controlerPreparation("variation", P, {}, sans)).toEqual({ ok: false, erreur: "Indiquez la nature de la variation retenue." });
    expect(controlerPreparation("variation", P, { nature_variation: "III" }, sans)).toMatchObject({ ok: false, erreur: expect.stringContaining("inconnue") });
    expect(controlerPreparation("variation", P, { nature_variation: "IB" }, sans)).toMatchObject({ ok: true, saisie: { nature_variation: "IB", prix: null } });
    // La nature fixée à la complétude l'emporte sur la saisie.
    expect(controlerPreparation("variation", P, { nature_variation: "IB" }, { ...sans, nature_variation: "II" })).toMatchObject({ ok: true, saisie: { nature_variation: "II" } });
    expect(controlerPreparation("prix", P, {}, sans)).toEqual({ ok: false, erreur: "Indiquez le prix grossiste hors taxe retenu." });
    expect(controlerPreparation("prix", P, {}, { ...sans, prix_demande: 2500 })).toMatchObject({ ok: true, saisie: { prix: 2500 } });
    expect(controlerPreparation("prix", P, { prix: "2300" }, { ...sans, prix_demande: 2500 })).toMatchObject({ ok: true, saisie: { prix: 2300 } });
    expect(controlerPreparation("prix", P, { prix: "-5" }, sans)).toMatchObject({ ok: false, erreur: "Prix : un montant positif." });
    expect(controlerPreparation("delivrance", P, { prix: "2300", nature_variation: "IB", observations: "  RAS  " }, sans)).toEqual({
      ok: true,
      saisie: { prix: null, nature_variation: null, observations: "RAS", duree_mois: null },
    });
  });

  it("l'histoire d'une autorisation se lit en clair, même avec des détails incomplets", () => {
    expect(resumeVie("delivrance", { du: "2027-03-05", au: "2032-03-04" })).toBe("Délivrée, valable du 05/03/2027 au 04/03/2032");
    expect(resumeVie("renouvellement", { au: "2033-03-04", precedente: "2028-03-04" })).toBe("Renouvelée jusqu'au 04/03/2033 (échéance précédente : 04/03/2028)");
    expect(resumeVie("variation", { libelle: "Mineure de type IB", objet: "Second site." })).toBe("Variation approuvée : Mineure de type IB — Second site.");
    expect(resumeVie("variation", {})).toBe("Variation approuvée");
    expect(resumeVie("prix", { montant: 2300, precedent: 2500 })).toMatch(/^Prix grossiste hors taxe : 2\s300 FCFA \(précédent : 2\s500 FCFA\)$/u);
    expect(resumeVie("prix", { montant: 2300, precedent: null })).toMatch(/^Prix grossiste hors taxe : 2\s300 FCFA$/u);
    expect(resumeVie("saisie", { avant: "valide", apres: "suspendue" })).toBe("Statut changé au référentiel : en vigueur → suspendue");
    expect(resumeVie("fin_suspension", {})).toBe("Fin de la suspension à son terme");
  });

  it("le circuit d'exemple : édition, signature (ou renvoi), publication", () => {
    expect(controlerDefinition(CIRCUIT_AMM_EXEMPLE).ok).toBe(true);
    expect(gesteDeLEtape(CIRCUIT_AMM_EXEMPLE, "edition")).toBe("edition");
    expect(gesteDeLEtape(CIRCUIT_AMM_EXEMPLE, "signatures")).toBe("signature");
    expect(gesteDeLEtape(CIRCUIT_AMM_EXEMPLE, "publication")).toBe("publication");
  });
});

describe.skipIf(!ESSAI_PG_URL)("actes en base", () => {
  const DEPOT = "2027-01-11";
  let sql: Sql;
  let collab: Compte;
  let suivi: Compte;
  let signataire: Compte;
  let sansDroit: Compte;
  let resp: Compte;
  let titulaire: string;
  let repResp: string;
  let amm: string;
  let ammAncienne: string;
  let renouvellement: string;
  let variation: string;
  let prix: string;
  let autorisationId: string;
  const rendus: string[] = [];

  const PRODUIT = {
    nom: "Artésunate Actes 100 mg",
    forme: "comprimé",
    voie: "orale",
    substances: [{ dci: "Artésunate", dosage: 100, unite: "mg" }],
    presentations: ["Boîte de 12", "Boîte de 24"],
    code_atc: "P01BE03",
    fabricant: { raison_sociale: "Fabricant des actes", pays: "in", site: "Unité 2, Hyderabad" },
  };

  const ctx = (compte: Compte, jour: string): ContexteActes => ({ sql, compte, jour, adresseIp: "192.0.2.60", pays: "bj", origine: "https://siri.essai.invalid" });
  const stockage = { ecrire: async () => undefined, supprimer: async () => undefined } as unknown as Stockage;
  const convertir: Convertisseur = async (x) => {
    rendus.push(x.html);
    return new TextEncoder().encode("%PDF-1.7\n%%EOF\n");
  };

  async function creerCompte(espace: "agents" | "usagers", nom: string, role?: string): Promise<Compte> {
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values (${espace}, ${`${nom}@essai.invalid`}, ${nom}, 'Essai') returning id`;
    if (role) await sql`insert into affectation (compte_id, role_id) select ${c!.id}, id from role where code = ${role}`;
    return (await chargerCompte(sql, "bj", c!.id, DEPOT))!;
  }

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

  /** Amène une demande déposée jusqu'à l'édition des actes, par les suites du circuit (avis favorable compris). */
  async function jusquALEdition(numero: string) {
    const [d] = await sql<{ id: string }[]>`select id from dossier where numero = ${numero}`;
    const suites: [string, string | undefined][] = [
      ["dossier_complet", "dossier_complet"],
      ["rendez_vous_pris", "rendez_vous_pris"],
      ["echantillons_conformes", "echantillons_conformes"],
      ["recevable", "recevable"],
      ["experts_affectes", "experts_affectes"],
      ["evaluations_rendues", "evaluations_rendues"],
      ["transmettre", undefined],
      ["avis_favorable", "avis_favorable"],
    ];
    for (const [action, declencheur] of suites) {
      await sql.begin(async (tx) => {
        const r = await franchirTx(tx, { dossierId: d!.id, action, declencheur, compteId: suivi.id, jour: DEPOT, autoriser: () => true });
        await journaliser(tx, r.evenements);
      });
    }
  }

  async function deposer(typeCode: string, o: { produit?: typeof PRODUIT; autorisationId?: string; formulaire?: Record<string, unknown> }, pieces: string[]) {
    const { numero } = await ouvrirDemande({ sql, compte: resp, jour: DEPOT, adresseIp: "192.0.2.60" }, { typeCode, representationId: repResp, ...o });
    await joindre(numero, pieces);
    await payerEtDeposer({ sql, compte: resp, jour: DEPOT, adresseIp: "192.0.2.60" }, numero, { simulation: true });
    await jusquALEdition(numero);
    return numero;
  }

  const etape = async (numero: string) =>
    (await sql<{ etape_code: string; statut: string; produit_id: string | null }[]>`select etape_code, statut, produit_id from dossier where numero = ${numero}`)[0]!;
  const fiche = async (numero: string) => (await chargerFiche(sql, numero))!;
  const acteDe = async (numero: string) =>
    (
      await sql<{ id: string; statut: string; numero: string | null; document_id: string; effet_du: string | null; effet_au: string | null }[]>`
        select a.id, a.statut, a.numero, a.document_id, a.effet_du::text, a.effet_au::text
        from acte_homologation a join dossier d on d.id = a.dossier_id
        where d.numero = ${numero} and a.statut <> 'retire'`
    )[0];
  /** Le corps du dernier document produit, en texte. */
  const dernier = () =>
    (rendus.at(-1)!.match(/<main>([\s\S]*)<\/main>/)?.[1] ?? "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim();
  const pret = async (numero: string) => {
    const a = (await acteDe(numero))!;
    expect(await produireDocument(sql, stockage, convertir, "bj", a.document_id)).toBe("pret");
    return a;
  };

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_homologation_actes");
    await sql`insert into role ${sql(ROLES_HOMOLOGATION_EXEMPLE.map((r) => ({ code: r.code, libelle: r.libelle, profil: r.profil, espace: "agents" })))}`;
    await sql`insert into role_droit (role_id, droit) select id, 'homologation.signer' from role where code = 'signataire'`;
    collab = await creerCompte("agents", "collab", "collaborateur_homologation");
    suivi = await creerCompte("agents", "suivi", "charge_suivi_homologation");
    signataire = await creerCompte("agents", "dg", "signataire");
    sansDroit = await creerCompte("agents", "interim", "collaborateur_homologation");
    resp = await creerCompte("usagers", "responsable");
    const [o] = await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle) values (array['titulaire'], 'Laboratoire des actes', 'LABACT') returning id`;
    titulaire = o!.id;
    const [r] = await sql<{ id: string }[]>`
      insert into representation (organisation_id, compte_id, qualite, produits, reference, cree_par)
      values (${titulaire}, ${resp.id}, 'responsable', null, 'Mandat 2027-03', ${suivi.id}) returning id`;
    repResp = r!.id;
    // Une AMM du stock, expirée fin février : son renouvellement la remet en vigueur.
    const [p] = await sql<{ id: string }[]>`insert into produit (nom, titulaire_id, forme) values ('Paracétamol Stock 500 mg', ${titulaire}, 'comprimé') returning id`;
    const [a] = await sql<{ id: string }[]>`
      insert into autorisation (type, numero, organisation_id, produit_id, statut, delivree_le, expire_le, publiee_le)
      values ('amm', 'AMM-BJ-2022-0100', ${titulaire}, ${p!.id}, 'expiree', '2022-02-28', '2027-02-27', '2022-03-01') returning id`;
    ammAncienne = a!.id;

    await publierCircuit(sql, { code: "homologation-amm", fonction: "rs", libelle: "Homologation : AMM", definition: CIRCUIT_AMM_EXEMPLE, compteId: suivi.id });
    const qui = { compteId: suivi.id, adresseIp: "192.0.2.60" };
    await ouvrirBrouillon(sql, qui);
    const reglages = structuredClone(PARAMETRE_EXEMPLE);
    for (const t of reglages.types) t.circuit = "homologation-amm";
    await enregistrerBrouillon(sql, 1, reglages);
    await publierBrouillon(sql, qui, 1);

    amm = await deposer("amm", { produit: PRODUIT, formulaire: { responsable: "Dr Essai", site_fabrication: "Unité 2" } }, [
      "Lettre de demande",
      "Formulaire de demande",
      "RCP, notice et étiquetage",
      "Certificat BPF du site de fabrication",
      "Module 3 — qualité",
    ]);
    renouvellement = await deposer("renouvellement", { autorisationId: ammAncienne }, [
      "Lettre de demande",
      "Dernier rapport périodique de sécurité (PSUR)",
      "RCP, notice et étiquetage en vigueur",
      "Certificat BPF à jour",
    ]);
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("à l'édition, l'agent voit l'acte à préparer ; le demandeur et un autre rôle, rien", async () => {
    const f = await fiche(amm);
    expect(f.etapeCode).toBe("edition");
    const e = await etatActes(sql, collab, f, "2027-03-01");
    expect(e).toMatchObject({
      nature: "delivrance",
      geste: "edition",
      peutAgir: true,
      courant: null,
      autorisation: null,
      delivre: { libelle: "Autorisation de mise sur le marché", sigle: "AMM", validite: "5 ans" },
      numeroReserve: null,
      modeleManquant: "decision_amm",
    });
    expect(await etatActes(sql, resp, f, "2027-03-01")).toBeNull();
    expect((await etatActes(sql, suivi, f, "2027-03-01"))?.peutAgir).toBe(false);
    // Sans modèle publié, rien ne part au parapheur.
    await expect(preparerActe(ctx(collab, "2027-03-01"), amm, "edition", {})).rejects.toThrow("Modèle de document manquant (decision_amm)");
    for (const [code, corps] of [
      ["decision_amm", "<h1>{{acte.autorisation}} n° {{acte.numero}}</h1><p>{{produit.nom}} — {{produit.substances}} — {{produit.fabricant}}</p><p>{{produit.presentations}}</p><p>Valable {{acte.validite}} à compter de la signature.</p>"],
      ["decision_renouvellement", "<h1>Renouvellement de l'{{acte.sigle}} n° {{acte.numero}}</h1><p>Délivrée le {{acte.delivree_le}}, échue le {{acte.expire_le}} ; renouvelée pour {{acte.validite}}.</p>"],
      ["decision_variation", "<h1>Variation de l'{{acte.sigle}} n° {{acte.numero}}</h1><p>{{acte.variation}} : {{acte.objet}}</p>"],
      ["decision_prix", "<h1>Prix de l'{{acte.sigle}} n° {{acte.numero}}</h1><p>{{acte.prix}} (précédent : {{acte.prix_precedent}})</p>"],
    ] as const) {
      await publierModele(sql, { code, libelle: `Modèle d'essai (${code})`, fonction: "rs", visibilite: "dossier", gabarit: corps, compteId: null });
    }
  });

  it("l'acte se prépare depuis le dossier : numéro réservé, document retenu jusqu'à la publication", async () => {
    await expect(preparerActe(ctx(suivi, "2027-03-01"), amm, "edition", {})).rejects.toThrow("Introuvable");
    await expect(preparerActe(ctx(resp, "2027-03-01"), amm, "edition", {})).rejects.toThrow("Introuvable");
    await expect(preparerActe(ctx(collab, "2027-03-01"), amm, "signatures", {})).rejects.toThrow(/rechargez/);
    const r = await preparerActe(ctx(collab, "2027-03-01"), amm, "edition", { observations: "Conditionnement conforme à l'avis." });
    expect(r).toMatchObject({ ok: true, acte: expect.any(String) });
    expect(await etape(amm)).toMatchObject({ etape_code: "signatures", produit_id: null });
    const a = (await acteDe(amm))!;
    expect(a).toMatchObject({ statut: "prepare", numero: "BJ-AMM-2027-0001" });
    // Le document est rempli depuis le dossier, sans ressaisie.
    await pret(amm);
    const html = dernier();
    expect(html).toContain("Autorisation de mise sur le marché n° BJ-AMM-2027-0001");
    expect(html).toContain("Artésunate 100 mg");
    expect(html).toContain("Fabricant des actes (IN), Unité 2, Hyderabad");
    expect(html).toContain("Valable 5 ans à compter de la signature.");
    // Le demandeur n'en sait rien : ni le document, ni la notification « Nouveau document ».
    const f = await fiche(amm);
    const docs = await documentsDeLObjet(sql, f.id);
    expect(docs.map((d) => [d.etat, d.acte])).toEqual([["pret", "retenu"]]);
    const respRelu = (await chargerCompte(sql, "bj", resp.id, "2027-03-01"))!;
    expect(peutVoirDocument(respRelu, f.portee, { visibilite: docs[0]!.visibilite, etat: "pret", annule: false, acte: "retenu" })).toBe(false);
    expect(peutVoirDocument(collab, f.portee, { visibilite: docs[0]!.visibilite, etat: "pret", annule: false, acte: "retenu" })).toBe(true);
    expect(await sql`select titre from notification where compte_id = ${resp.id} and type = 'document'`).toEqual([]);
    // Un seul acte vivant par dossier.
    await expect(sql`insert into acte_homologation (dossier_id, nature, document_id, statut, prepare_le, cree_par) select dossier_id, 'delivrance', document_id, 'prepare', prepare_le, cree_par from acte_homologation where id = ${a.id}`).rejects.toThrow();
  });

  it("seul le signataire habilité signe, à une date vraisemblable ; l'AMM naît à la signature", async () => {
    // L'acte est au parapheur du signataire, et de lui seul.
    expect(await actesAuParapheur(sql, signataire, "2027-02-01")).toMatchObject([{ dossier: amm, etape: "signatures", nature: "delivrance", autorisation: "BJ-AMM-2027-0001", signe: null }]);
    expect(await actesAuParapheur(sql, collab, "2027-02-01")).toEqual([]);
    await expect(signerActe(ctx(sansDroit, "2027-03-05"), amm, "signatures", { le: "2027-03-05" })).rejects.toThrow("Introuvable");
    await expect(signerActe(ctx(collab, "2027-03-05"), amm, "signatures", { le: "2027-03-05" })).rejects.toThrow("Introuvable");
    expect(await signerActe(ctx(signataire, "2027-03-05"), amm, "signatures", { le: "2027-03-06" })).toMatchObject({ ok: false, erreurs: { le: expect.stringContaining("futur") } });
    expect(await signerActe(ctx(signataire, "2027-03-05"), amm, "signatures", { le: "2027-02-27" })).toMatchObject({ ok: false, erreurs: { le: expect.stringContaining("précéder") } });
    expect(await signerActe(ctx(signataire, "2027-03-05"), amm, "signatures", { le: "05/03/2027" })).toMatchObject({ ok: false });
    expect(await signerActe(ctx(signataire, "2027-03-05"), amm, "signatures", { le: "2027-03-05" })).toEqual({ ok: true, documents: [] });
    expect(await etape(amm)).toMatchObject({ etape_code: "publication", produit_id: expect.any(String) });
    expect(await actesAuParapheur(sql, signataire, "2027-02-01")).toMatchObject([{ dossier: amm, signe: { le: "2027-03-05" } }]);
    expect(await acteDe(amm)).toMatchObject({ statut: "signe", effet_du: "2027-03-05", effet_au: "2032-03-04" });
    const [aut] = await sql<{ id: string; numero: string; statut: string; delivree_le: string; expire_le: string; publiee_le: string | null; sigle: string; produit_id: string }[]>`
      select a.id, a.numero, a.statut, a.delivree_le::text, a.expire_le::text, a.publiee_le::text, a.sigle, a.produit_id
      from autorisation a join dossier d on d.id = a.dossier_id where d.numero = ${amm}`;
    expect(aut).toMatchObject({ numero: "BJ-AMM-2027-0001", statut: "valide", delivree_le: "2027-03-05", expire_le: "2032-03-04", publiee_le: null, sigle: "AMM" });
    autorisationId = aut!.id;
    // Le produit déclaré entre au référentiel, avec ses substances, son fabricant et ses présentations.
    const [prod] = await sql<{ nom: string; code_atc: string; substances: string; fabricant: string; presentations: string }[]>`
      select p.nom, p.code_atc,
        (select string_agg(dci || ' ' || dosage::text || ' ' || unite, ', ') from produit_substance where produit_id = p.id) as substances,
        (select string_agg(o.raison_sociale, ', ') from produit_fabricant f join organisation o on o.id = f.organisation_id where f.produit_id = p.id) as fabricant,
        (select string_agg(libelle, ', ' order by libelle) from presentation where produit_id = p.id) as presentations
      from produit p where p.id = ${aut!.produit_id}`;
    expect(prod).toEqual({ nom: PRODUIT.nom, code_atc: "P01BE03", substances: "Artésunate 100 mg", fabricant: "Fabricant des actes", presentations: "Boîte de 12, Boîte de 24" });
    expect(await sql`select nature, statut, expire_le::text from vie_autorisation where autorisation_id = ${autorisationId}`).toEqual([
      { nature: "delivrance", statut: "valide", expire_le: "2032-03-04" },
    ]);
    // Pas encore au répertoire public.
    expect(await sql`select 1 from repertoire_public where id = ${autorisationId}`).toEqual([]);
    // Une seconde autorisation pour le même dossier est refusée par la base (HOM-07).
    await expect(sql`insert into autorisation (type, numero, dossier_id) select 'amm', 'BJ-AMM-2027-9999', dossier_id from autorisation where id = ${autorisationId}`).rejects.toThrow();
  });

  it("la notification au titulaire inscrit l'AMM au répertoire public ; le demandeur lit alors l'acte", async () => {
    expect(await publierActe(ctx(collab, "2027-03-08"), amm, "publication", { le: "2027-03-04" })).toMatchObject({ ok: false, erreurs: { le: expect.stringContaining("précéder") } });
    await expect(publierActe(ctx(signataire, "2027-03-08"), amm, "publication", { le: "2027-03-08" })).rejects.toThrow("Introuvable");
    expect(await publierActe(ctx(collab, "2027-03-08"), amm, "publication", { le: "2027-03-08" })).toEqual({ ok: true, documents: [] });
    expect(await etape(amm)).toMatchObject({ etape_code: "autorisee", statut: "clos" });
    expect(await acteDe(amm)).toMatchObject({ statut: "publie" });
    const rep = await sql<{ numero: string; sigle: string; produit: string; substances: string; titulaire: string; statut: string; expire_le: string; publiee_le: string }[]>`
      select numero, sigle, produit, substances, titulaire, statut, expire_le::text, publiee_le::text from repertoire_public where id = ${autorisationId}`;
    expect(rep).toEqual([
      { numero: "BJ-AMM-2027-0001", sigle: "AMM", produit: PRODUIT.nom, substances: expect.stringContaining("Artésunate"), titulaire: "Laboratoire des actes", statut: "valide", expire_le: "2032-03-04", publiee_le: "2027-03-08" },
    ]);
    expect(await sql`select titre from notification where compte_id = ${resp.id} and type = 'document'`).toEqual([{ titre: `Décision de délivrance · BJ-AMM-2027-0001 · ${amm}` }]);
    const f = await fiche(amm);
    const [doc] = await documentsDeLObjet(sql, f.id);
    expect(doc!.acte).toBe("publie");
    const respRelu = (await chargerCompte(sql, "bj", resp.id, "2027-03-08"))!;
    expect(peutVoirDocument(respRelu, f.portee, { visibilite: doc!.visibilite, etat: "pret", annule: false, acte: "publie" })).toBe(true);
    // Le dossier clos ne reçoit plus d'acte.
    await expect(preparerActe(ctx(collab, "2027-03-08"), amm, "edition", {})).rejects.toThrow();
  });

  it("le répertoire public trouve l'AMM publiée, sans accent ni casse ; la décision vérifiée dit l'état du jour", async () => {
    const [a] = await sql<{ produit_id: string }[]>`select produit_id from autorisation where id = ${autorisationId}`;
    // Une AMM inscrite sans publication ne sort jamais du répertoire.
    await sql`insert into autorisation (type, numero, produit_id, statut, delivree_le, expire_le) values ('amm', 'AMM-BJ-2027-9999', ${a!.produit_id}, 'valide', '2027-01-01', '2031-12-31')`;
    const trouve = await chercherMedicaments(sql, "ARTESUNATE actes", "courants", "2027-03-08");
    expect(trouve.map((x) => [x.numero, x.etat])).toEqual([["BJ-AMM-2027-0001", "valide"]]);
    expect(trouve[0]).toMatchObject({ produit: PRODUIT.nom, titulaire: "Laboratoire des actes", forme: expect.any(String), substances: expect.stringContaining("100") });
    expect(await chercherMedicaments(sql, "BJ-AMM-2027", "retires", "2027-03-08")).toEqual([]);
    expect(await chercherMedicaments(sql, "%", "courants", "2027-03-08")).toEqual([]);
    // Après l'échéance, l'AMM passe aux « retirés ou expirés ».
    expect((await chercherMedicaments(sql, "BJ-AMM-2027", "retires", "2032-03-05")).map((x) => [x.numero, x.etat])).toEqual([["BJ-AMM-2027-0001", "expiree"]]);
    expect(await chercherMedicaments(sql, "BJ-AMM-2027", "courants", "2032-03-05")).toEqual([]);

    expect(await medicamentPublic(sql, "BJ-AMM-2027-0001", "2027-03-08")).toMatchObject({ numero: "BJ-AMM-2027-0001", etat: "valide", publiee_le: "2027-03-08" });
    expect(await medicamentPublic(sql, "AMM-BJ-2027-9999", "2027-03-08")).toBeNull();
    expect(await medicamentPublic(sql, "bj-amm'; --", "2027-03-08")).toBeNull();

    const [doc] = await sql<{ code: string }[]>`
      select d.code_verification as code from document d join acte_homologation a on a.document_id = d.id
      where a.autorisation_id = ${autorisationId} and a.nature = 'delivrance'`;
    expect(await medicamentDuCode(sql, doc!.code, "2027-03-08")).toMatchObject({ numero: "BJ-AMM-2027-0001", etat: "valide" });
    expect(await medicamentDuCode(sql, "AAAA-BBBB-CCCC", "2027-03-08")).toBeNull();
  });

  it("l'acte signé ne se réécrit pas ; l'histoire de l'autorisation ne s'efface pas", async () => {
    const a = (await acteDe(amm))!;
    await expect(sql`update acte_homologation set numero = 'BJ-AMM-2027-0002' where id = ${a.id}`).rejects.toThrow();
    await expect(sql`update acte_homologation set statut = 'prepare' where id = ${a.id}`).rejects.toThrow();
    await expect(sql`update acte_homologation set publie_le = '2027-03-09' where id = ${a.id}`).rejects.toThrow();
    await expect(sql`delete from acte_homologation where id = ${a.id}`).rejects.toThrow();
    await expect(sql`delete from vie_autorisation where autorisation_id = ${autorisationId}`).rejects.toThrow();
    await expect(sql`update vie_autorisation set statut = 'retiree' where autorisation_id = ${autorisationId}`).rejects.toThrow();
    await expect(sql`truncate acte_homologation cascade`).rejects.toThrow();
  });

  it("le signataire renvoie l'acte au rédacteur ; préparé de nouveau, le renouvellement remet l'AMM échue en vigueur", async () => {
    expect((await etatActes(sql, collab, await fiche(renouvellement), "2027-03-09"))?.autorisation).toMatchObject({ numero: "AMM-BJ-2022-0100", statut: "expiree" });
    expect(await preparerActe(ctx(collab, "2027-03-09"), renouvellement, "edition", {})).toMatchObject({ ok: true });
    const premier = (await pret(renouvellement))!;
    expect(dernier()).toContain("Délivrée le 28/02/2022, échue le 27/02/2027 ; renouvelée pour 5 ans.");
    expect(await renvoyerActe(ctx(signataire, "2027-03-10"), renouvellement, "signatures", { motif: "x" })).toMatchObject({ ok: false, erreurs: { motif: expect.any(String) } });
    await expect(renvoyerActe(ctx(collab, "2027-03-10"), renouvellement, "signatures", { motif: "Date de l'avis erronée." })).rejects.toThrow("Introuvable");
    expect(await renvoyerActe(ctx(signataire, "2027-03-10"), renouvellement, "signatures", { motif: "Date de l'avis erronée." })).toEqual({ ok: true, documents: [] });
    expect((await etape(renouvellement)).etape_code).toBe("edition");
    expect(await sql`select statut, motif_retrait from acte_homologation where id = ${premier.id}`).toEqual([{ statut: "retire", motif_retrait: "Date de l'avis erronée." }]);
    expect(await sql`select annule_le is not null as annule from document where id = ${premier.document_id}`).toEqual([{ annule: true }]);
    const e = (await etatActes(sql, collab, await fiche(renouvellement), "2027-03-10"))!;
    expect(e).toMatchObject({ geste: "edition", courant: null, retires: [{ statut: "retire", retrait: { motif: "Date de l'avis erronée." } }] });

    expect(await preparerActe(ctx(collab, "2027-03-10"), renouvellement, "edition", { observations: "Date de l'avis corrigée." })).toMatchObject({ ok: true });
    await pret(renouvellement);
    expect(await signerActe(ctx(signataire, "2027-03-12"), renouvellement, "signatures", { le: "2027-03-12" })).toEqual({ ok: true, documents: [] });
    // Signée après l'échéance : la nouvelle période part de la signature.
    expect(await sql`select statut, expire_le::text from autorisation where id = ${ammAncienne}`).toEqual([{ statut: "valide", expire_le: "2032-03-11" }]);
    expect(await sql`select nature, statut, details->>'precedente' as precedente from vie_autorisation where autorisation_id = ${ammAncienne}`).toEqual([
      { nature: "renouvellement", statut: "valide", precedente: "2027-02-27" },
    ]);
    expect(await publierActe(ctx(collab, "2027-03-12"), renouvellement, "publication", { le: "2027-03-12" })).toEqual({ ok: true, documents: [] });
    // Déjà au répertoire : la date d'inscription ne bouge pas.
    expect(await sql`select publiee_le::text, statut from repertoire_public where id = ${ammAncienne}`).toEqual([{ publiee_le: "2022-03-01", statut: "valide" }]);
  });

  it("une variation est inscrite avec sa nature ; un prix, daté, garde le précédent", async () => {
    variation = await deposer("variation", { autorisationId, formulaire: { objet_variation: "Ajout d'un second site de conditionnement." } }, [
      "Lettre de demande",
      "Description de la modification",
      "Documents justificatifs",
    ]);
    prix = await deposer("prix", { autorisationId, formulaire: { prix_demande: 2500 } }, ["Lettre de demande", "Structure du prix"]);

    expect(await preparerActe(ctx(collab, "2027-03-15"), variation, "edition", {})).toEqual({ ok: false, erreurs: { _: "Indiquez la nature de la variation retenue." } });
    expect(await preparerActe(ctx(collab, "2027-03-15"), variation, "edition", { nature_variation: "IB" })).toMatchObject({ ok: true });
    expect(await sql`select h.nature_variation from demande_homologation h join dossier d on d.id = h.dossier_id where d.numero = ${variation}`).toEqual([{ nature_variation: "IB" }]);
    await pret(variation);
    expect(dernier()).toContain("Mineure de type IB : Ajout d'un second site de conditionnement.");
    expect(await signerActe(ctx(signataire, "2027-03-16"), variation, "signatures", { le: "2027-03-16" })).toEqual({ ok: true, documents: [] });

    const e = (await etatActes(sql, collab, await fiche(prix), "2027-03-15"))!;
    expect(e).toMatchObject({ nature: "prix", prixDemande: 2500, prixActuel: null, autorisation: { numero: "BJ-AMM-2027-0001" } });
    expect(await preparerActe(ctx(collab, "2027-03-15"), prix, "edition", { prix: "2300" })).toMatchObject({ ok: true });
    await pret(prix);
    expect(dernier()).toMatch(/2\s300 FCFA \(précédent : non enregistré\)/u);
    expect(await signerActe(ctx(signataire, "2027-03-17"), prix, "signatures", { le: "2027-03-17" })).toEqual({ ok: true, documents: [] });
    expect(await prixEnVigueur(sql, autorisationId, "2027-03-16")).toBeNull();
    expect(await prixEnVigueur(sql, autorisationId, "2027-03-17")).toMatchObject({ montant: 2300, du: "2027-03-17" });

    const vie = await sql<{ nature: string; details: Record<string, unknown> }[]>`
      select nature, details from vie_autorisation where autorisation_id = ${autorisationId} order by cree_le`;
    expect(vie.map((v) => v.nature)).toEqual(["delivrance", "variation", "prix"]);
    expect(vie[1]!.details).toMatchObject({ nature: "IB", libelle: "Mineure de type IB", majeure: false, objet: "Ajout d'un second site de conditionnement." });
    expect(vie[2]!.details).toMatchObject({ montant: 2300, precedent: null });
    // L'histoire, telle que les écrans la lisent : la plus récente d'abord, avec l'acte et le dossier ;
    // le titulaire n'y lit ni le nom des agents ni les motifs internes.
    const agence = (await histoires(sql, [autorisationId], "2027-03-17", true))[autorisationId]!;
    expect(agence.prix).toEqual({ montant: 2300, du: "2027-03-17" });
    expect(agence.lignes.map((l) => [l.nature, l.dossier])).toEqual([["prix", prix], ["variation", variation], ["delivrance", expect.any(String)]]);
    expect(agence.lignes[1]).toMatchObject({ libelle: "Variation", resume: "Variation approuvée : Mineure de type IB — Ajout d'un second site de conditionnement.", acte: { numero: expect.stringMatching(/^DOC-/) } });
    expect(agence.lignes.every((l) => l.par)).toBe(true);
    const titulaire = (await histoires(sql, [autorisationId], "2027-03-16", false))[autorisationId]!;
    expect(titulaire.prix).toBeNull();
    expect(titulaire.lignes.every((l) => l.par === null && l.motif === null)).toBe(true);
    expect(await histoires(sql, [], "2027-03-17", true)).toEqual({});
    // Ni la variation ni le prix ne touchent à la validité.
    expect(await sql`select statut, expire_le::text from autorisation where id = ${autorisationId}`).toEqual([{ statut: "valide", expire_le: "2032-03-04" }]);
  });

  it("le journal reste intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
