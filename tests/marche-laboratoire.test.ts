import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import type { Droit } from "@/lib/droits";
import { verifierJournal } from "@/lib/journal";
import { franchir, publierCircuit } from "@/modules/circuits/moteur";
import { CIRCUITS_DEMARCHES_EXEMPLE } from "@/modules/demarches/circuit-exemple";
import { etatDemarche, ouvrirDemarche, type Contexte } from "@/modules/demarches/demarches";
import { PARAMETRE_EXEMPLE } from "@/modules/demarches/exemple";
import {
  ajouterPrelevement,
  analyseDeLaDemarche,
  analyseRecue,
  analysesRecues,
  campagneDeLaDemarche,
  confierAnalyse,
  confierPrelevement,
  echantillotheque,
  inscrireResultat,
  rangerEchantillons,
  rendreResultat,
  repondreAnalyse,
  retirerPrelevement,
  terminerPrelevements,
} from "@/modules/demarches/laboratoire";
import { enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/demarches/parametrage";
import { objetParNumero } from "@/modules/ged/pieces";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Surveillance du marché et laboratoire (lot 6, #6c) en base : une campagne
// inscrit ses prélèvements, confie chacun au laboratoire (demande d'analyse
// ouverte d'office) ; l'un est confié à un laboratoire partenaire, qui répond
// au portail, certificat joint ; l'autre est analysé à l'agence. Chaque
// résultat validé revient à la campagne, qui passe d'elle-même aux
// conclusions quand le dernier est rendu.

describe.skipIf(!ESSAI_PG_URL)("prélèvements et analyses en base", () => {
  const JOUR = "2027-03-01";
  let sql: Sql;
  let marche: Compte;
  let labo: Compte;
  let partenaire: Compte;
  let autreUsager: Compte;
  let laboOrg: string;
  let etab: string;
  let campagne: { numero: string; dossierId: string };

  const ctx = (compte: Compte): Contexte => ({ sql, compte, jour: JOUR, adresseIp: "192.0.2.62" });

  async function creerAgent(nom: string, role: string, droits: Droit[]): Promise<Compte> {
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('agents', ${`${nom}@essai.invalid`}, ${nom}, 'Essai') returning id`;
    const [r] = await sql<{ id: string }[]>`
      insert into role (code, libelle, profil, espace) values (${role}, ${`Rôle ${role}`}, 'agent', 'agents') returning id`;
    await sql`insert into role_droit ${sql(droits.map((droit) => ({ role_id: r!.id, droit })))}`;
    await sql`insert into affectation (compte_id, role_id) values (${c!.id}, ${r!.id})`;
    return (await chargerCompte(sql, "bj", c!.id, JOUR))!;
  }

  async function creerUsager(nom: string): Promise<Compte> {
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('usagers', ${`${nom}@essai.invalid`}, ${nom}, 'Essai') returning id`;
    return (await chargerCompte(sql, "bj", c!.id, JOUR))!;
  }

  async function certificat(analyseId: string, par: string, origine: "usagers" | "agents" = "usagers") {
    const [piece] = await sql<{ id: string }[]>`
      insert into piece (objet_type, objet_id, libelle, origine, visibilite, cree_par)
      values ('analyse_laboratoire', ${analyseId}, 'Certificat d''analyse', ${origine}, 'dossier', ${par}) returning id`;
    await sql`
      insert into piece_version (piece_id, numero, nom_fichier, type_mime, taille, sha256, cle_stockage, deposee_par, etat_analyse)
      values (${piece!.id}, 1, 'certificat.pdf', 'application/pdf', 2048, ${randomBytes(32).toString("hex")}, ${`essai/${randomBytes(8).toString("hex")}`}, ${par}, 'saine')`;
  }

  const etape = async (dossierId: string) => (await sql<{ etape_code: string; statut: string }[]>`select etape_code, statut from dossier where id = ${dossierId}`)[0];
  const idDe = async (numero: string) => (await sql<{ id: string }[]>`select id from dossier where numero = ${numero}`)[0]!.id;

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_marche_laboratoire");
    marche = await creerAgent("marche", "agent_marche", ["marche.lire", "marche.ouvrir"]);
    labo = await creerAgent("labo", "agent_laboratoire", ["laboratoire.lire", "laboratoire.ouvrir"]);
    partenaire = await creerUsager("partenaire");
    autreUsager = await creerUsager("autre");
    [laboOrg] = (await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle) values (array['laboratoire'], 'Laboratoire national de contrôle Modèle', 'LNCM') returning id`).map((x) => x.id) as [string];
    const [org] = await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle) values (array['distributeur'], 'Grossiste Modèle', 'GM') returning id`;
    [etab] = (await sql<{ id: string }[]>`
      insert into etablissement (nom, categorie, organisation_id, adresse, commune)
      values ('Officine Modèle du Marché', 'OFFICINE', ${org!.id}, 'Marché Modèle', 'Cotonou') returning id`).map((x) => x.id) as [string];
    await sql`
      insert into representation (organisation_id, compte_id, qualite, cree_par)
      values (${laboOrg}, ${partenaire.id}, 'responsable', ${labo.id})`;
    const [p] = await sql<{ id: string }[]>`insert into produit (nom) values ('Artéméther-Luméfantrine Modèle 20/120 mg') returning id`;
    await sql`
      insert into autorisation (type, numero, produit_id, organisation_id, statut, delivree_le, expire_le)
      values ('amm', 'BJ-AMM-2023-0456', ${p!.id}, ${org!.id}, 'valide', '2023-02-01', '2028-01-31')`;

    for (const c of CIRCUITS_DEMARCHES_EXEMPLE) {
      await publierCircuit(sql, { code: c.code, fonction: c.fonction, libelle: c.libelle, definition: c.definition, compteId: marche.id });
    }
    const qui = { compteId: marche.id, adresseIp: "192.0.2.62" };
    const n = await ouvrirBrouillon(sql, qui);
    await enregistrerBrouillon(sql, n, structuredClone(PARAMETRE_EXEMPLE));
    await publierBrouillon(sql, qui, n);

    const o = await ouvrirDemarche(ctx(marche), {
      typeCode: "campagne_prelevement",
      formulaire: { periode: "Mars 2027", zones: "Littoral, Ouémé", cibles: "Antipaludiques" },
    });
    expect(o.mode).toBe("office");
    campagne = { numero: o.numero, dossierId: await idDe(o.numero) };
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("campagne : les prélèvements s'inscrivent à leur étape, contrôlés, rapprochés de l'AMM ; un prélèvement se retire tant qu'il n'est pas confié", async () => {
    // À l'étape du plan, le circuit n'attend pas encore de prélèvement.
    let e = await etatDemarche(sql, marche, campagne.numero);
    expect((await campagneDeLaDemarche(sql, marche, e))?.saisie).toBe(false);
    await expect(ajouterPrelevement(ctx(marche), campagne.numero, {})).rejects.toThrow("n'attend pas de prélèvement");
    await franchir(sql, { dossierId: campagne.dossierId, action: "lancer", compteId: marche.id, jour: JOUR, autoriser: () => true });

    e = await etatDemarche(sql, marche, campagne.numero);
    const c = await campagneDeLaDemarche(sql, marche, e);
    expect(c).toMatchObject({ saisie: true, typeAnalyse: "Demande d'analyse", terminer: { bloque: "Inscrire au moins un prélèvement." } });
    // Le laboratoire ne tient pas l'étape de la campagne.
    await expect(ajouterPrelevement(ctx(labo), campagne.numero, {})).rejects.toThrow("Introuvable");

    const base = { designation: "Artéméther-Luméfantrine 20/120 mg", lot: "AL2401", quantite: "6", preleve_le: "2027-02-27" };
    await expect(ajouterPrelevement(ctx(marche), campagne.numero, base)).rejects.toThrow("Indiquer où le prélèvement a été fait");
    await expect(ajouterPrelevement(ctx(marche), campagne.numero, { ...base, lieu: "Marché Dantokpa", preleve_le: "2027-03-02" })).rejects.toThrow("futur");
    await expect(ajouterPrelevement(ctx(marche), campagne.numero, { ...base, lieu: "Marché Dantokpa", amm_numero: "BJ-AMM-1999-0001" })).rejects.toThrow("introuvable au référentiel");

    expect(
      await ajouterPrelevement(ctx(marche), campagne.numero, {
        ...base,
        amm_numero: "bj-amm-2023-0456",
        etablissement_id: etab,
        departement: "Littoral",
        peremption: "2028-06-30",
        scelle: "S-0001",
      }),
    ).toBe("P-01");
    expect(await ajouterPrelevement(ctx(marche), campagne.numero, { ...base, designation: "Paracétamol 500 mg", lot: "PC88", lieu: "Marché Dantokpa", departement: "Littoral" })).toBe("P-02");
    expect(await ajouterPrelevement(ctx(marche), campagne.numero, { ...base, designation: "Saisie en double", lieu: "Marché Dantokpa" })).toBe("P-03");

    const lus = (await campagneDeLaDemarche(sql, marche, await etatDemarche(sql, marche, campagne.numero)))!.prelevements;
    expect(lus.map((p) => [p.code, p.lieu, p.amm])).toEqual([
      ["P-01", "Officine Modèle du Marché", "BJ-AMM-2023-0456"],
      ["P-02", "Marché Dantokpa", null],
      ["P-03", "Marché Dantokpa", null],
    ]);
    await retirerPrelevement(ctx(marche), campagne.numero, lus[2]!.id);
    await expect(retirerPrelevement(ctx(marche), campagne.numero, lus[2]!.id)).rejects.toThrow("déjà retiré");
    await expect(terminerPrelevements(ctx(marche), campagne.numero)).rejects.toThrow("2 prélèvements ne sont pas encore confiés");
  });

  it("confier un prélèvement ouvre d'office une demande d'analyse au laboratoire, rattachée à la campagne", async () => {
    const lus = (await campagneDeLaDemarche(sql, marche, await etatDemarche(sql, marche, campagne.numero)))!.prelevements;
    const [p1, p2, p3] = lus;
    await expect(confierPrelevement(ctx(marche), campagne.numero, p3!.id, { essais: "Dosage" })).rejects.toThrow("Introuvable");
    await expect(confierPrelevement(ctx(marche), campagne.numero, p1!.id, { essais: "" })).rejects.toThrow("Essais demandés");
    const a1 = await confierPrelevement(ctx(marche), campagne.numero, p1!.id, { essais: "Identification et dosage de l'artéméther" });
    const a2 = await confierPrelevement(ctx(marche), campagne.numero, p2!.id, { essais: "Dosage du paracétamol" });
    expect(a1).toMatch(/^LT-/);
    await expect(confierPrelevement(ctx(marche), campagne.numero, p1!.id, { essais: "Dosage" })).rejects.toThrow("déjà confié");
    // Un prélèvement confié ne se retire plus.
    await expect(retirerPrelevement(ctx(marche), campagne.numero, p1!.id)).rejects.toThrow("ne se retire plus");

    const [a] = await sql<{ designation: string; lot: string; echantillons: number; essais: string; origine_id: string; etape_code: string; objet: string }[]>`
      select a.designation, a.lot, a.echantillons, a.essais, a.origine_id, d.etape_code, d.objet
      from analyse_laboratoire a join dossier d on d.id = a.dossier_id where d.numero = ${a1}`;
    expect(a).toMatchObject({ designation: "Artéméther-Luméfantrine 20/120 mg", lot: "AL2401", echantillons: 6, origine_id: campagne.dossierId, etape_code: "reception" });
    expect(a!.objet).toContain("P-01");

    // L'agent du laboratoire lit l'analyse et son origine, et range les échantillons ; l'agent du
    // marché qui l'a ouverte la suit, sans geste du laboratoire.
    const e = await etatDemarche(sql, labo, a1);
    const lue = (await analyseDeLaDemarche(sql, labo, e, JOUR))!;
    expect(lue).toMatchObject({ ranger: true, analyse: { etat: "a_faire", origine: { numero: campagne.numero }, prelevement: { code: "P-01" } } });
    expect(await analyseDeLaDemarche(sql, marche, await etatDemarche(sql, marche, a1), JOUR)).toMatchObject({ ranger: false, confier: null, inscrire: null, rendre: null });
    await expect(rangerEchantillons(ctx(marche), a1, { emplacement: "Armoire B1" })).rejects.toThrow("Introuvable");

    await terminerPrelevements(ctx(marche), campagne.numero, "prelevements");
    expect(await etape(campagne.dossierId)).toMatchObject({ etape_code: "analyses" });
    void a2;
  });

  it("laboratoire partenaire : l'analyse lui est confiée ; il répond au portail, certificat joint ; l'agent valide et rend", async () => {
    const c = (await campagneDeLaDemarche(sql, marche, await etatDemarche(sql, marche, campagne.numero)))!;
    const a1 = c.prelevements[0]!.analyse!.numero;
    const id1 = await idDe(a1);
    // À la réception, on range les échantillons ; on ne confie pas encore.
    await rangerEchantillons(ctx(labo), a1, { emplacement: "Armoire B1" });
    await expect(confierAnalyse(ctx(labo), a1, { laboratoire_id: laboOrg, reponse_attendue: "2027-03-20" })).rejects.toThrow("ne prévoit pas de confier");
    await franchir(sql, { dossierId: id1, action: "recus", compteId: labo.id, jour: JOUR, autoriser: () => true });

    let lue = (await analyseDeLaDemarche(sql, labo, await etatDemarche(sql, labo, a1), JOUR))!;
    expect(lue.confier?.laboratoires.map((x) => x.nom)).toEqual(["LNCM"]);
    expect(lue.inscrire).not.toBeNull();
    await expect(confierAnalyse(ctx(labo), a1, { laboratoire_id: laboOrg, reponse_attendue: "2027-02-01" })).rejects.toThrow("passé");
    const [autreOrg] = await sql<{ id: string }[]>`select id from organisation where sigle = 'GM'`;
    await expect(confierAnalyse(ctx(labo), a1, { laboratoire_id: autreOrg!.id, reponse_attendue: "2027-03-20" })).rejects.toThrow("laboratoire partenaire du référentiel");
    await confierAnalyse(ctx(labo), a1, { laboratoire_id: laboOrg, reponse_attendue: "2027-03-20" });
    await expect(confierAnalyse(ctx(labo), a1, { laboratoire_id: laboOrg, reponse_attendue: "2027-03-20" })).rejects.toThrow("déjà confiée");
    // Le représentant du laboratoire est prévenu, par un lien vers son portail.
    const [notif] = await sql<{ lien: string; dossier_id: string | null }[]>`select lien, dossier_id from notification where compte_id = ${partenaire.id}`;
    expect(notif).toEqual({ lien: `/mon-espace/analyses/${a1}`, dossier_id: null });
    // Confiée : l'agence n'inscrit plus elle-même le résultat.
    lue = (await analyseDeLaDemarche(sql, labo, await etatDemarche(sql, labo, a1), JOUR))!;
    expect(lue).toMatchObject({ confier: null, inscrire: null, analyse: { etat: "confiee", laboratoire: { nom: "LNCM" } } });
    await expect(inscrireResultat(ctx(labo), a1, { resultat: "conforme", conclusion: "RAS" })).rejects.toThrow("c'est lui qui répond");

    // Le portail : seul le représentant du laboratoire voit la demande.
    expect((await analysesRecues(sql, partenaire, JOUR)).map((x) => [x.numero, x.laboratoire, x.repondre])).toEqual([[a1, "LNCM", true]]);
    expect(await analysesRecues(sql, autreUsager, JOUR)).toEqual([]);
    await expect(analyseRecue(sql, autreUsager, a1, JOUR)).rejects.toThrow("Introuvable");
    await expect(repondreAnalyse(ctx(autreUsager), a1, { resultat: "conforme", conclusion: "RAS" })).rejects.toThrow("Introuvable");
    expect((await objetParNumero(sql, autreUsager, "analyse_laboratoire", a1))!.connu(autreUsager)).toBe(false);
    const objet = (await objetParNumero(sql, partenaire, "analyse_laboratoire", a1))!;
    expect([objet.connu(partenaire), objet.depose(partenaire)]).toEqual([true, true]);

    await expect(repondreAnalyse(ctx(partenaire), a1, { resultat: "non_conforme", conclusion: "Teneur en artéméther : 61 % de la teneur déclarée." })).rejects.toThrow("Joindre le certificat");
    const [an] = await sql<{ id: string }[]>`select id from analyse_laboratoire where dossier_id = ${id1}`;
    await certificat(an!.id, partenaire.id);
    expect((await analyseRecue(sql, partenaire, a1, JOUR)).certificats).toBe(1);
    await repondreAnalyse(ctx(partenaire), a1, { resultat: "non_conforme", conclusion: "Teneur en artéméther : 61 % de la teneur déclarée." });
    await expect(repondreAnalyse(ctx(partenaire), a1, { resultat: "conforme", conclusion: "RAS" })).rejects.toThrow("déjà enregistrée");
    expect(await etape(id1)).toMatchObject({ etape_code: "certificat" });
    // Répondu : le partenaire ne dépose plus ; l'agent qui a confié est prévenu.
    expect((await objetParNumero(sql, partenaire, "analyse_laboratoire", a1))!.depose(partenaire)).toBe(false);
    expect((await sql`select 1 from notification where compte_id = ${labo.id} and dossier_id = ${id1}`).length).toBe(1);

    // Avant d'être rendu, le résultat ne revient pas à la campagne.
    let camp = (await campagneDeLaDemarche(sql, marche, await etatDemarche(sql, marche, campagne.numero)))!;
    expect(camp.prelevements[0]!.analyse).toMatchObject({ etat: "a_valider", resultat: null });
    lue = (await analyseDeLaDemarche(sql, labo, await etatDemarche(sql, labo, a1), JOUR))!;
    expect(lue.analyse.resultatPar).toMatchObject({ partenaire: true });
    expect(lue.rendre).not.toBeNull();
    await rendreResultat(ctx(labo), a1, "certificat");
    expect(await etape(id1)).toMatchObject({ etape_code: "rendue", statut: "clos" });
    await expect(rangerEchantillons(ctx(labo), a1, { emplacement: "Armoire B2" })).rejects.toThrow("Introuvable");
    camp = (await campagneDeLaDemarche(sql, marche, await etatDemarche(sql, marche, campagne.numero)))!;
    expect(camp.prelevements[0]!.analyse).toMatchObject({ etat: "rendue", resultat: "non_conforme", conclusion: expect.stringContaining("61 %") });
    // Une analyse sur deux rendue : la campagne attend encore.
    expect(await etape(campagne.dossierId)).toMatchObject({ etape_code: "analyses" });
  });

  it("analyse à l'agence : le dernier résultat rendu fait passer la campagne aux conclusions", async () => {
    const c = (await campagneDeLaDemarche(sql, marche, await etatDemarche(sql, marche, campagne.numero)))!;
    const a2 = c.prelevements[1]!.analyse!.numero;
    const id2 = await idDe(a2);
    await franchir(sql, { dossierId: id2, action: "recus", compteId: labo.id, jour: JOUR, autoriser: () => true });
    await expect(rendreResultat(ctx(labo), a2)).rejects.toThrow("Aucun résultat à rendre");
    await expect(inscrireResultat(ctx(labo), a2, { resultat: "conforme", conclusion: "" })).rejects.toThrow("Conclusion");
    await inscrireResultat(ctx(labo), a2, { resultat: "conforme", conclusion: "Teneur conforme (98,7 %)." }, "analyse");
    expect(await etape(id2)).toMatchObject({ etape_code: "certificat" });
    await rendreResultat(ctx(labo), a2, "certificat");
    expect(await etape(campagne.dossierId)).toMatchObject({ etape_code: "conclusions" });
    const camp = (await campagneDeLaDemarche(sql, marche, await etatDemarche(sql, marche, campagne.numero)))!;
    expect(camp.prelevements.filter((p) => !p.retire).map((p) => p.analyse?.resultat)).toEqual(["non_conforme", "conforme"]);
    expect(camp).toMatchObject({ nonConformes: 1, saisie: false, terminer: null });
  });

  it("analyse impossible : close aussitôt ; demande ouverte au laboratoire depuis le numéro d'un dossier d'origine", async () => {
    await expect(
      ouvrirDemarche(ctx(labo), { typeCode: "analyse", formulaire: { origine: "MC-1999-99999", echantillons: "2", essais: "Dosage" } }),
    ).rejects.toThrow("Dossier d'origine MC-1999-99999 introuvable");
    const { numero } = await ouvrirDemarche(ctx(labo), {
      typeCode: "analyse",
      precision: "Plainte qualité",
      formulaire: { origine: campagne.numero.toLowerCase(), echantillons: "2", lot: "X1", essais: "Dosage" },
    });
    const id = await idDe(numero);
    const [a] = await sql<{ origine_id: string; echantillons: number; lot: string }[]>`select origine_id, echantillons, lot from analyse_laboratoire where dossier_id = ${id}`;
    expect(a).toEqual({ origine_id: campagne.dossierId, echantillons: 2, lot: "X1" });
    await franchir(sql, { dossierId: id, action: "recus", compteId: labo.id, jour: JOUR, autoriser: () => true });
    await inscrireResultat(ctx(labo), numero, { resultat: "impossible", conclusion: "Échantillons insuffisants pour l'essai." });
    expect(await etape(id)).toMatchObject({ etape_code: "impossible", statut: "clos" });
  });

  it("échantillothèque, immuabilité et journal", async () => {
    const l = (await echantillotheque(sql, labo))!;
    expect(l.find((x) => x.emplacement === "Armoire B1")).toMatchObject({ source: "analyse", etat: "Non conforme", ton: "crit", origine: campagne.numero });
    expect(await echantillotheque(sql, marche)).toBeNull();

    await expect(sql`update prelevement set lot = 'AUTRE' where dossier_id = ${campagne.dossierId}`).rejects.toThrow("ne change pas");
    await expect(sql`delete from prelevement where dossier_id = ${campagne.dossierId}`).rejects.toThrow("ne s'efface pas");
    await expect(sql`update analyse_laboratoire set resultat = 'conforme' where resultat = 'non_conforme'`).rejects.toThrow("ne change plus");
    await expect(sql`update prelevement set analyse_id = null where analyse_id is not null`).rejects.toThrow("le reste");
    await expect(sql`truncate analyse_laboratoire cascade`).rejects.toThrow("ne s'effacent pas");
    await expect(sql`delete from analyse_laboratoire`).rejects.toThrow("ne s'efface pas");

    const ops = await sql<{ op: string }[]>`
      select details->>'operation' as op from evenement where action = 'demarche' and details->>'operation' is not null order by id`;
    expect(new Set(ops.map((x) => x.op))).toEqual(
      new Set(["ouverture", "prelevement", "prelevement_retire", "prelevement_confie", "prelevements_termines", "echantillons_ranges", "analyse_confiee", "resultat", "resultat_rendu"]),
    );
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
