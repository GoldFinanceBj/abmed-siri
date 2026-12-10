import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import type { Droit } from "@/lib/droits";
import { verifierJournal } from "@/lib/journal";
import { franchir, publierCircuit } from "@/modules/circuits/moteur";
import { CIRCUITS_DEMARCHES_EXEMPLE } from "@/modules/demarches/circuit-exemple";
import { decisionDeLaDemarche, deciderDemarche } from "@/modules/demarches/decisions";
import { deposerDemarche, enregistrerDemarche, etatDemarche, ouvrirDemarche, resumeFonction, type Contexte } from "@/modules/demarches/demarches";
import { essaiPublic } from "@/modules/demarches/registres";
import { PARAMETRE_EXEMPLE } from "@/modules/demarches/exemple";
import { ajouterPrelevement, campagneDeLaDemarche, confierPrelevement, inscrireResultat, rendreResultat, terminerPrelevements } from "@/modules/demarches/laboratoire";
import { enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/demarches/parametrage";
import { FONCTIONS_DEMARCHES, type FonctionDemarche } from "@/modules/demarches/regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Critère de sortie du lot 6 (six autres fonctions) : un dossier par
// fonction parcourt son circuit, de l'ouverture à l'étape finale, par les
// vraies fonctions et sur une base réelle, avec les circuits et les types
// d'exemple publiés comme par `pnpm demarches:exemple`.
// - LI : ouverture d'une officine, reçue sur papier, instruite, licence
//   délivrée ; l'établissement entre au référentiel.
// - MC : campagne lancée, un prélèvement confié au laboratoire, résultat
//   rendu, conclusions sans mesure, campagne close.
// - LT : la demande d'analyse ouverte par la campagne, de la réception au
//   résultat rendu.
// - CT : autorisation d'essai signée (registre), puis rapport final accepté
//   (essai archivé, résultats publiés).
// - LR : lot de vaccin, protocole conforme, certificat signé.
// - NRS : décision rédigée, signée, publiée au répertoire.
// Chaque dossier finit clos ; plus rien n'est en cours ; le journal est
// intact.

describe.skipIf(!ESSAI_PG_URL)("critère de sortie du lot 6 : un dossier par fonction parcourt son circuit", () => {
  const JOUR = "2027-03-01";
  let sql: Sql;
  const a: Partial<Record<FonctionDemarche | "sig", Compte>> = {};
  let officine: string;
  let promoteur: string;
  let fabricant: string;
  let vaccin: string;
  const fins: { fonction: FonctionDemarche; numero: string; etape: string }[] = [];

  const ctx = (compte: Compte): Contexte => ({ sql, compte, jour: JOUR, adresseIp: "192.0.2.66" });
  const idDe = async (numero: string) => (await sql<{ id: string }[]>`select id from dossier where numero = ${numero}`)[0]!.id;
  const etape = async (numero: string) =>
    (await sql<{ etape_code: string; statut: string }[]>`select etape_code, statut from dossier where numero = ${numero}`)[0];

  async function creerAgent(nom: string, role: string, droits: Droit[]): Promise<Compte> {
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('agents', ${`${nom}@essai.invalid`}, ${nom}, 'Essai') returning id`;
    const [r] = await sql<{ id: string }[]>`
      insert into role (code, libelle, profil, espace) values (${role}, ${`Rôle ${role}`}, 'agent', 'agents') returning id`;
    await sql`insert into role_droit ${sql(droits.map((droit) => ({ role_id: r!.id, droit })))}`;
    await sql`insert into affectation (compte_id, role_id) values (${c!.id}, ${r!.id})`;
    return (await chargerCompte(sql, "bj", c!.id, JOUR))!;
  }

  /** Démarche reçue hors plateforme : formulaire, pièces obligatoires jointes, dépôt. */
  async function deposee(par: Compte, typeCode: string, o: { organisationId?: string; produitId?: string }, formulaire: Record<string, unknown>) {
    const { numero, mode } = await ouvrirDemarche(ctx(par), { typeCode, ...o });
    expect(mode).toBe("depot");
    await enregistrerDemarche(ctx(par), numero, formulaire);
    const dossierId = await idDe(numero);
    const t = PARAMETRE_EXEMPLE.types.find((x) => x.code === typeCode)!;
    for (const p of t.pieces.filter((x) => x.obligatoire)) {
      const [piece] = await sql<{ id: string }[]>`
        insert into piece (objet_type, objet_id, libelle, origine, visibilite, cree_par)
        values ('dossier', ${dossierId}, ${p.libelle}, 'agents', 'dossier', ${par.id}) returning id`;
      await sql`
        insert into piece_version (piece_id, numero, nom_fichier, type_mime, taille, sha256, cle_stockage, deposee_par, etat_analyse)
        values (${piece!.id}, 1, 'piece.pdf', 'application/pdf', 1024, ${randomBytes(32).toString("hex")}, ${`essai/${randomBytes(8).toString("hex")}`}, ${par.id}, 'saine')`;
    }
    await deposerDemarche(ctx(par), numero);
    return numero;
  }

  async function franchirTout(numero: string, par: Compte, actions: string[]) {
    const dossierId = await idDe(numero);
    for (const action of actions) await franchir(sql, { dossierId, action, compteId: par.id, jour: JOUR, autoriser: () => true });
  }

  /** La décision proposée à qui tient l'étape, retouchée au besoin, délivrée. */
  async function delivrer(par: Compte, numero: string, retouches: Record<string, unknown> = {}) {
    const d = await decisionDeLaDemarche(sql, par, await etatDemarche(sql, par, numero), JOUR);
    expect(d?.possible).toBeTruthy();
    return deciderDemarche(ctx(par), numero, { ...d!.possible!.valeurs, ...retouches });
  }

  async function finit(fonction: FonctionDemarche, numero: string, etapeFinale: string) {
    expect(await etape(numero)).toEqual({ etape_code: etapeFinale, statut: "clos" });
    fins.push({ fonction, numero, etape: etapeFinale });
  }

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_demarches_parcours");
    a.li = await creerAgent("licences", "agent_licences", ["licences.lire", "licences.ouvrir"]);
    a.mc = await creerAgent("marche", "agent_marche", ["marche.lire", "marche.ouvrir"]);
    a.lt = await creerAgent("labo", "agent_laboratoire", ["laboratoire.lire", "laboratoire.ouvrir"]);
    a.ct = await creerAgent("essais", "agent_essais", ["essais.lire", "essais.ouvrir"]);
    a.lr = await creerAgent("lots", "agent_lots", ["liberation.lire", "liberation.ouvrir"]);
    a.nrs = await creerAgent("reglementation", "agent_reglementation", ["systeme.lire", "systeme.ouvrir"]);
    a.sig = await creerAgent("signataire", "signataire", ["licences.lire", "marche.lire", "essais.lire", "liberation.lire", "systeme.lire"]);
    [officine, promoteur, fabricant] = (await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle)
      values (array['exploitant'], 'Pharmacie Modèle SARL', 'PMS'),
             (array['promoteur'], 'Institut de recherche Modèle', 'IRM'),
             (array['fabricant', 'exploitant'], 'Vaccins Modèles SA', 'VMS')
      returning id`).map((x) => x.id) as [string, string, string];
    [vaccin] = (await sql<{ id: string }[]>`insert into produit (nom) values ('Vaccin antiamaril Modèle') returning id`).map((x) => x.id) as [string];

    for (const c of CIRCUITS_DEMARCHES_EXEMPLE) {
      await publierCircuit(sql, { code: c.code, fonction: c.fonction, libelle: c.libelle, definition: c.definition, compteId: a.li.id });
    }
    const qui = { compteId: a.li.id, adresseIp: "192.0.2.66" };
    const n = await ouvrirBrouillon(sql, qui);
    await enregistrerBrouillon(sql, n, structuredClone(PARAMETRE_EXEMPLE));
    await publierBrouillon(sql, qui, n);
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("LI : l'ouverture d'une officine est instruite et la licence délivrée ; l'établissement entre au référentiel", async () => {
    const numero = await deposee(a.li!, "ouverture_etablissement", { organisationId: officine }, {
      nom: "Pharmacie Modèle des Cocotiers",
      categorie: "OFFICINE",
      adresse: "Rue Modèle, Cadjèhoun",
      commune: "Cotonou",
      responsable: "Dr B. Modèle",
    });
    await franchirTout(numero, a.li!, ["recevable", "avis_recu", "conforme"]);
    expect(await delivrer(a.sig!, numero)).toEqual({ autorisation: "BJ-LE-2027-0001" });
    const [e] = await sql<{ statut: string }[]>`select statut from etablissement where nom = 'Pharmacie Modèle des Cocotiers'`;
    expect(e).toEqual({ statut: "actif" });
    await finit("li", numero, "accordee");
  });

  it("MC et LT : la campagne confie son prélèvement au laboratoire, qui rend le résultat ; la campagne se clôt sans mesure", async () => {
    const o = await ouvrirDemarche(ctx(a.mc!), {
      typeCode: "campagne_prelevement",
      formulaire: { periode: "Mars 2027", zones: "Littoral", cibles: "Antipaludiques" },
    });
    expect(o.mode).toBe("office");
    await franchirTout(o.numero, a.mc!, ["lancer"]);
    expect(
      await ajouterPrelevement(ctx(a.mc!), o.numero, {
        designation: "Artéméther-Luméfantrine Modèle 20/120 mg",
        lot: "AL2702",
        quantite: "6",
        preleve_le: JOUR,
        lieu: "Marché Modèle",
        departement: "Littoral",
      }),
    ).toBe("P-01");
    const p = (await campagneDeLaDemarche(sql, a.mc!, await etatDemarche(sql, a.mc!, o.numero)))!.prelevements[0]!;
    const analyse = await confierPrelevement(ctx(a.mc!), o.numero, p.id, { essais: "Identification et dosage" });
    expect(analyse).toMatch(/^LT-/);
    await terminerPrelevements(ctx(a.mc!), o.numero, "prelevements");
    expect(await etape(o.numero)).toEqual({ etape_code: "analyses", statut: "en_cours" });

    // Le laboratoire : réception, résultat, validation.
    await franchirTout(analyse, a.lt!, ["recus"]);
    await inscrireResultat(ctx(a.lt!), analyse, { resultat: "conforme", conclusion: "Identification et teneur conformes (99,1 %)." }, "analyse");
    await rendreResultat(ctx(a.lt!), analyse, "certificat");
    await finit("lt", analyse, "rendue");

    // Le résultat rendu fait passer la campagne aux conclusions ; aucune mesure requise.
    expect(await etape(o.numero)).toEqual({ etape_code: "conclusions", statut: "en_cours" });
    await franchirTout(o.numero, a.mc!, ["conforme"]);
    await finit("mc", o.numero, "close");
  });

  it("CT : l'essai est autorisé et inscrit au registre, puis son rapport final l'archive et publie ses résultats", async () => {
    const numero = await deposee(a.ct!, "autorisation_essai", { organisationId: promoteur }, {
      titre: "Essai Modèle de phase II d'un antipaludique pédiatrique",
      titre_public: "Un traitement du paludisme chez le jeune enfant",
      phase: "II",
      produit: "Molécule Modèle FX-12",
      pathologie: "Paludisme simple",
      participants: 120,
      sites: "CHU Modèle, Cotonou",
      investigateur: "Pr I. Modèle",
      fin_prevue: "2028-06-30",
    });
    await franchirTout(numero, a.ct!, ["recevable", "avis_favorable", "evaluation_favorable"]);
    expect(await delivrer(a.sig!, numero)).toEqual({ autorisation: "BJ-EC-2027-0001" });
    await finit("ct", numero, "autorise");

    const rapport = await deposee(a.ct!, "rapport_final_essai", { organisationId: promoteur }, {
      essai: "BJ-EC-2027-0001",
      fin: JOUR,
      resultats: "Efficacité non inférieure au traitement de référence ; bonne tolérance.",
    });
    await delivrer(a.ct!, rapport);
    await finit("ct", rapport, "archive");
    expect(await essaiPublic(sql, "BJ-EC-2027-0001")).toMatchObject({ statut: "termine", resultats: expect.stringContaining("non inférieure") });
  });

  it("LR : le protocole résumé est conforme ; le certificat de libération est signé", async () => {
    const numero = await deposee(a.lr!, "liberation_lot", { organisationId: fabricant, produitId: vaccin }, {
      lot: "YF-27-010",
      fabrication: "2027-01-10",
      peremption: "2029-01-09",
      doses: 40000,
    });
    await franchirTout(numero, a.lr!, ["protocole_conforme"]);
    expect(await delivrer(a.sig!, numero)).toEqual({ autorisation: "BJ-CL-2027-0001" });
    const [l] = await sql<{ lot: string; apres_analyse: boolean }[]>`select lot, apres_analyse from lot_libere where certificat = 'BJ-CL-2027-0001'`;
    expect(l).toEqual({ lot: "YF-27-010", apres_analyse: false });
    await finit("lr", numero, "libere");
  });

  it("NRS : la décision est rédigée, signée, puis publiée au répertoire", async () => {
    const o = await ouvrirDemarche(ctx(a.nrs!), {
      typeCode: "texte_reglementaire",
      formulaire: {
        nature: "Décision",
        titre: "Décision Modèle fixant les pièces du dossier de libération des lots",
        reference: "N° 2027-010/ABMed/DG",
        resume: "Liste des pièces exigées pour la libération d'un lot de vaccin.",
      },
    });
    expect(o.mode).toBe("office");
    await franchirTout(o.numero, a.nrs!, ["soumettre"]);
    await franchirTout(o.numero, a.sig!, ["signer"]);
    await delivrer(a.nrs!, o.numero, { signe_le: JOUR, nature: "decision", diffusion: "publique", domaine: "lr" });
    const [t] = await sql<{ diffusion: string; publie_le: string }[]>`select diffusion, publie_le from texte_reglementaire where reference = 'N° 2027-010/ABMed/DG'`;
    expect(t).toEqual({ diffusion: "publique", publie_le: JOUR });
    await finit("nrs", o.numero, "publie");
  });

  it("chaque fonction a un dossier mené au bout ; plus rien n'est en cours ; le journal est intact", async () => {
    expect([...new Set(fins.map((f) => f.fonction))].sort()).toEqual([...FONCTIONS_DEMARCHES].sort());
    for (const f of FONCTIONS_DEMARCHES) {
      const qui = f === "lt" ? a.lt! : a[f]!;
      const r = await resumeFonction(sql, qui, f);
      expect(r, f).toMatchObject({ enCours: 0, aDeposer: 0 });
      expect(r!.terminees30j, f).toBeGreaterThanOrEqual(1);
    }
    const [enCours] = await sql<{ n: number }[]>`select count(*)::int as n from dossier where statut = 'en_cours'`;
    expect(enCours?.n).toBe(0);
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
