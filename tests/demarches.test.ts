import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, peutLireDossier, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import type { Droit } from "@/lib/droits";
import { verifierJournal } from "@/lib/journal";
import { dossiersDuDemandeur } from "@/modules/circuits/corbeille";
import { publierCircuit } from "@/modules/circuits/moteur";
import { CIRCUITS_DEMARCHES_EXEMPLE } from "@/modules/demarches/circuit-exemple";
import {
  choixDemarche,
  deposerDemarche,
  enregistrerDemarche,
  etatDemarche,
  ouvrirDemarche,
  resumeFonction,
  typesOuverts,
  type Contexte,
} from "@/modules/demarches/demarches";
import { PARAMETRE_EXEMPLE } from "@/modules/demarches/exemple";
import { enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/demarches/parametrage";
import { chargerFiche } from "@/modules/dossiers/fiche";
import { dossiersVisibles } from "@/modules/dossiers/liste";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Démarches des six autres fonctions (lot 6) en base : ouverture au portail
// et à l'agence (reçue hors plateforme, d'office), formulaire, pièces,
// dépôt par le déclencheur du circuit, droits par fonction et visibilité.

describe.skipIf(!ESSAI_PG_URL)("démarches des autres fonctions en base", () => {
  const JOUR = "2027-02-08";
  let sql: Sql;
  let admin: Compte;
  let licences: Compte;
  let lecteur: Compte;
  let marche: Compte;
  let sansDroit: Compte;
  let resp: Compte;
  let autre: Compte;
  let org: string;
  let orgAutre: string;
  let rep: string;
  let repAutre: string;
  let etab: string;
  let etabAutre: string;
  let numeroPortail: string;

  const ctx = (compte: Compte): Contexte => ({ sql, compte, jour: JOUR, adresseIp: "192.0.2.60" });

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

  async function joindre(numero: string, par: Compte, libelles: string[]) {
    const [d] = await sql<{ id: string }[]>`select id from dossier where numero = ${numero}`;
    for (const libelle of libelles) {
      const [p] = await sql<{ id: string }[]>`
        insert into piece (objet_type, objet_id, libelle, origine, visibilite, cree_par)
        values ('dossier', ${d!.id}, ${libelle}, ${par.espace}, 'dossier', ${par.id}) returning id`;
      await sql`
        insert into piece_version (piece_id, numero, nom_fichier, type_mime, taille, sha256, cle_stockage, deposee_par, etat_analyse)
        values (${p!.id}, 1, 'piece.pdf', 'application/pdf', 1024, ${randomBytes(32).toString("hex")}, ${`essai/${randomBytes(8).toString("hex")}`}, ${par.id}, 'saine')`;
    }
  }

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_demarches");
    admin = await creerCompte("agents", "admin", ["parametrage.demarches", "parametrage.circuits"]);
    licences = await creerCompte("agents", "licences", ["licences.lire", "licences.ouvrir"]);
    lecteur = await creerCompte("agents", "lecteur", ["licences.lire"]);
    marche = await creerCompte("agents", "marche", ["marche.lire", "marche.ouvrir"]);
    sansDroit = await creerCompte("agents", "sansdroit", ["dossiers.ouvrir"]);
    resp = await creerCompte("usagers", "responsable");
    autre = await creerCompte("usagers", "autre");
    [org, orgAutre] = (await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle)
      values (array['exploitant'], 'Pharmacie du Lac SARL', 'PDL'), (array['distributeur'], 'Grossiste Atlantique', 'GA')
      returning id`).map((x) => x.id) as [string, string];
    [etab, etabAutre] = (await sql<{ id: string }[]>`
      insert into etablissement (nom, categorie, organisation_id, commune)
      values ('Pharmacie du Lac', 'OFFICINE', ${org}, 'Cotonou'), ('Dépôt Atlantique', 'GROSSISTE', ${orgAutre}, 'Porto-Novo')
      returning id`).map((x) => x.id) as [string, string];
    [rep, repAutre] = (await sql<{ id: string }[]>`
      insert into representation (organisation_id, compte_id, qualite, produits, reference, cree_par)
      values (${org}, ${resp.id}, 'responsable', null, 'Mandat PDL', ${admin.id}),
             (${orgAutre}, ${autre.id}, 'responsable', null, 'Mandat GA', ${admin.id})
      returning id`).map((x) => x.id) as [string, string];

    for (const c of CIRCUITS_DEMARCHES_EXEMPLE) {
      await publierCircuit(sql, { code: c.code, fonction: c.fonction, libelle: c.libelle, definition: c.definition, compteId: admin.id });
    }
    const qui = { compteId: admin.id, adresseIp: "192.0.2.60" };
    const n = await ouvrirBrouillon(sql, qui);
    await enregistrerBrouillon(sql, n, structuredClone(PARAMETRE_EXEMPLE));
    await publierBrouillon(sql, qui, n);
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("chacun ne se voit proposer que ce qu'il peut ouvrir", async () => {
    const portail = await typesOuverts(sql, resp);
    expect(portail.version?.numero).toBe(1);
    expect(portail.types.every((x) => x.type.en_ligne && x.mode === "depot" && !x.ferme)).toBe(true);
    expect(portail.types.map((x) => x.type.code)).not.toContain("campagne_prelevement");
    expect((await typesOuverts(sql, licences)).types.map((x) => x.type.fonction)).toEqual(Array(5).fill("li"));
    const mc = await typesOuverts(sql, marche);
    expect(mc.types.map((x) => [x.type.code, x.mode])).toEqual([
      ["campagne_prelevement", "office"],
      ["plainte_qualite", "depot"],
    ]);
    expect((await typesOuverts(sql, lecteur)).types).toEqual([]);
    expect((await typesOuverts(sql, licences, "mc")).types).toEqual([]);

    // Au portail : ses représentations, les établissements de ses organisations.
    const choix = await choixDemarche(sql, resp);
    expect(choix.organisations).toEqual([{ id: rep, libelle: "PDL" }]);
    expect(choix.etablissements.map((e) => e.id)).toEqual([etab]);
    expect((await choixDemarche(sql, licences)).etablissements).toHaveLength(2);
  });

  it("au portail : l'usager ouvre sa démarche sous sa représentation, et seulement elle", async () => {
    const ouverture = { typeCode: "ouverture_etablissement", representationId: rep, precision: "Pharmacie du Lac, Akpakpa" };
    await expect(ouvrirDemarche(ctx(autre), ouverture)).rejects.toThrow("Introuvable");
    await expect(ouvrirDemarche(ctx(resp), { ...ouverture, representationId: null })).rejects.toThrow("Choisir l'organisation pour laquelle vous agissez.");
    await expect(ouvrirDemarche(ctx(resp), { typeCode: "campagne_prelevement" })).rejects.toThrow("Introuvable");
    await expect(ouvrirDemarche(ctx(resp), { typeCode: "transfert_etablissement", representationId: rep, etablissementId: etabAutre })).rejects.toThrow(
      "Choisir l'établissement visé parmi ceux de l'organisation.",
    );

    const r = await ouvrirDemarche(ctx(resp), ouverture);
    expect(r.mode).toBe("depot");
    expect(r.numero).toMatch(/^LI-\d{4}-\d{5}$/);
    numeroPortail = r.numero;
    const [m] = await sql<{ canal: string; deposee_le: Date | null; representation_id: string; objet: string; etape_code: string }[]>`
      select m.canal, m.deposee_le, m.representation_id, d.objet, d.etape_code from demarche m join dossier d on d.id = m.dossier_id
      where d.numero = ${r.numero}`;
    expect(m).toMatchObject({ canal: "portail", deposee_le: null, representation_id: rep, etape_code: "soumission" });
    expect(m!.objet).toBe("Ouverture d'un établissement pharmaceutique — Pharmacie du Lac, Akpakpa");
    const [d] = await dossiersDuDemandeur(sql, resp);
    expect(d).toMatchObject({ numero: r.numero, aDeposer: true, fonction: "li" });
    expect(await dossiersDuDemandeur(sql, autre)).toEqual([]);
  });

  it("le formulaire se complète, puis le dépôt fait entrer la démarche dans son circuit", async () => {
    let e = await etatDemarche(sql, resp, numeroPortail);
    expect(e.modifiable).toBe(true);
    expect(e.manques).toContain("Joindre « Demande adressée au ministre ».");
    await expect(deposerDemarche(ctx(resp), numeroPortail)).rejects.toThrow();
    // Les autres comptes : l'autre usager n'existe pas pour elle ; l'agent de la fonction la lit sans la compléter.
    await expect(etatDemarche(sql, autre, numeroPortail)).rejects.toThrow("Introuvable");
    await expect(etatDemarche(sql, marche, numeroPortail)).rejects.toThrow("Introuvable");
    expect((await etatDemarche(sql, lecteur, numeroPortail)).modifiable).toBe(false);
    expect((await etatDemarche(sql, licences, numeroPortail)).modifiable).toBe(false);
    await expect(enregistrerDemarche(ctx(licences), numeroPortail, {})).rejects.toThrow("Introuvable");

    await expect(enregistrerDemarche(ctx(resp), numeroPortail, { categorie: "INCONNUE" })).rejects.toThrow();
    await enregistrerDemarche(ctx(resp), numeroPortail, {
      nom: "Pharmacie du Lac",
      categorie: "OFFICINE",
      adresse: "Rue 12, Akpakpa",
      commune: "Cotonou",
      responsable: "Dr A. Essai, n° 1234",
    });
    e = await etatDemarche(sql, resp, numeroPortail);
    expect(e.erreursFormulaire).toEqual({});
    expect(e.manques).toHaveLength(5);
    await joindre(numeroPortail, resp, PARAMETRE_EXEMPLE.types[0]!.pieces.map((p) => p.libelle));
    expect((await etatDemarche(sql, resp, numeroPortail)).manques).toEqual([]);

    await deposerDemarche(ctx(resp), numeroPortail);
    const [d] = await sql<{ etape_code: string; deposee_le: Date | null }[]>`
      select d.etape_code, m.deposee_le from dossier d join demarche m on m.dossier_id = d.id where d.numero = ${numeroPortail}`;
    expect(d!.etape_code).not.toBe("soumission");
    expect(d!.deposee_le).toBeInstanceOf(Date);
    await expect(deposerDemarche(ctx(resp), numeroPortail)).rejects.toThrow("déjà déposée");
    await expect(enregistrerDemarche(ctx(resp), numeroPortail, {})).rejects.toThrow("déjà déposée");
    // Une démarche déposée ne change plus, même en base.
    await expect(sql`update demarche set formulaire = '{}' where dossier_id = (select id from dossier where numero = ${numeroPortail})`).rejects.toThrow();
    await expect(sql`delete from demarche`).rejects.toThrow();
  });

  it("à l'agence : reçue sur papier, puis d'office ; une même démarche ne s'ouvre pas deux fois sur un établissement", async () => {
    await expect(ouvrirDemarche(ctx(sansDroit), { typeCode: "transfert_etablissement", organisationId: org, etablissementId: etab })).rejects.toThrow(
      "Introuvable",
    );
    await expect(ouvrirDemarche(ctx(lecteur), { typeCode: "transfert_etablissement", organisationId: org, etablissementId: etab })).rejects.toThrow(
      "Introuvable",
    );
    await expect(ouvrirDemarche(ctx(licences), { typeCode: "transfert_etablissement", organisationId: org, etablissementId: etabAutre })).rejects.toThrow(
      "Cet établissement n'appartient pas à l'organisation demanderesse.",
    );
    const papier = await ouvrirDemarche(ctx(licences), { typeCode: "transfert_etablissement", organisationId: org, etablissementId: etab });
    expect(papier.mode).toBe("depot");
    const e = await etatDemarche(sql, licences, papier.numero);
    expect(e).toMatchObject({ canal: "hors_plateforme", modifiable: true, etablissement: { id: etab, nom: "Pharmacie du Lac" } });
    expect(e.fiche.objet).toBe("Transfert d'un établissement — Pharmacie du Lac");
    await expect(ouvrirDemarche(ctx(licences), { typeCode: "transfert_etablissement", organisationId: org, etablissementId: etab })).rejects.toThrow(
      `Une démarche « Transfert d'un établissement » est déjà en cours pour cet établissement (${papier.numero}).`,
    );
    // L'organisation se déduit de l'établissement choisi.
    const fermeture = await ouvrirDemarche(ctx(licences), { typeCode: "fermeture_etablissement", etablissementId: etabAutre });
    expect((await etatDemarche(sql, licences, fermeture.numero)).organisation).toEqual({ id: orgAutre, nom: "GA" });

    // Le représentant de l'organisation la suit, comme une demande d'homologation reçue sur papier, sans pouvoir la compléter.
    expect((await dossiersDuDemandeur(sql, resp)).map((d) => d.numero).sort()).toEqual([numeroPortail, papier.numero].sort());
    expect((await etatDemarche(sql, resp, papier.numero)).modifiable).toBe(false);
    expect((await dossiersDuDemandeur(sql, autre)).map((d) => d.numero)).toEqual([fermeture.numero]);

    // D'office : le formulaire est complet dès l'ouverture, le dossier part aussitôt.
    await expect(ouvrirDemarche(ctx(marche), { typeCode: "campagne_prelevement", formulaire: { periode: "Mars 2027" } })).rejects.toThrow();
    const office = await ouvrirDemarche(ctx(marche), {
      typeCode: "campagne_prelevement",
      formulaire: { periode: "Mars 2027", zones: "Littoral, Ouémé", cibles: "Antipaludiques" },
    });
    expect(office.mode).toBe("office");
    expect(office.numero).toMatch(/^MC-/);
    const eo = await etatDemarche(sql, marche, office.numero);
    expect(eo).toMatchObject({ canal: "office", modifiable: false });
    expect(eo.deposeeLe).toBeInstanceOf(Date);
    await expect(etatDemarche(sql, licences, office.numero)).rejects.toThrow("Introuvable");
  });

  it("chaque fonction voit ses dossiers, et seulement eux ; listes et droits concordent", async () => {
    const li = await dossiersVisibles(sql, licences, "en_cours", 300, "li");
    expect(li).toHaveLength(3);
    expect(await dossiersVisibles(sql, licences, "en_cours", 300, "mc")).toEqual([]);
    expect((await dossiersVisibles(sql, marche, "en_cours")).map((d) => d.fonction)).toEqual(["mc"]);
    expect(await dossiersVisibles(sql, sansDroit, "en_cours")).toEqual([]);
    expect(await resumeFonction(sql, licences, "li")).toEqual({ enCours: 3, aDeposer: 2, terminees30j: 0 });
    expect(await resumeFonction(sql, licences, "mc")).toBeNull();
    expect(await resumeFonction(sql, lecteur, "li")).toEqual({ enCours: 3, aDeposer: 2, terminees30j: 0 });

    // La liste (SQL) et le contrôle de la fiche (TypeScript) disent la même chose.
    const numeros = (await sql<{ numero: string }[]>`select numero from dossier`).map((x) => x.numero);
    for (const c of [licences, lecteur, marche, sansDroit]) {
      const vus = new Set((await dossiersVisibles(sql, c, "en_cours")).map((d) => d.numero));
      for (const n of numeros) {
        const f = await chargerFiche(sql, n);
        expect(peutLireDossier(c, f!.portee), `${n} pour ${c.courriel}`).toBe(vus.has(n));
      }
    }
  });

  it("le journal est intact et retrace chaque geste", async () => {
    const ops = await sql<{ operation: string }[]>`
      select details->>'operation' as operation from evenement where action = 'demarche' order by id`;
    expect(ops.map((x) => x.operation)).toEqual(["ouverture", "formulaire", "depot", "ouverture", "ouverture", "ouverture"]);
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
