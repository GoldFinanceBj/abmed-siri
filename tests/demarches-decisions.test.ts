import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import type { Droit } from "@/lib/droits";
import { verifierJournal } from "@/lib/journal";
import { franchir, publierCircuit } from "@/modules/circuits/moteur";
import { CIRCUITS_DEMARCHES_EXEMPLE } from "@/modules/demarches/circuit-exemple";
import { ajouterLigne, decisionDeLaDemarche, deciderDemarche, retirerLigne } from "@/modules/demarches/decisions";
import { deposerDemarche, enregistrerDemarche, etatDemarche, ouvrirDemarche, type Contexte } from "@/modules/demarches/demarches";
import { PARAMETRE_EXEMPLE } from "@/modules/demarches/exemple";
import { enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/demarches/parametrage";
import { enregistrerDemandeImport, ficheImport } from "@/modules/inspection/importations";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Décision favorable des démarches LI (lot 6, #6b) en base : le signataire
// qui tient l'étape « décision » délivre ; le référentiel change dans la même
// transaction (établissement inscrit, transféré, fermé ; licence, agrément,
// autorisation d'importation), la décision et l'histoire des autorisations
// s'inscrivent une fois pour toutes, le circuit se ferme, le journal suit.

describe.skipIf(!ESSAI_PG_URL)("décisions des démarches LI en base", () => {
  const JOUR = "2027-03-01";
  let sql: Sql;
  let agent: Compte;
  let sig: Compte;
  let inspecteur: Compte;
  let org: string;
  let etab: string;
  let etab2: string;
  let ancienneLicence: string;
  let numeroAi: string;

  const ctx = (compte: Compte): Contexte => ({ sql, compte, jour: JOUR, adresseIp: "192.0.2.61" });

  async function creerCompte(nom: string, role: string, droits: Droit[]): Promise<Compte> {
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('agents', ${`${nom}@essai.invalid`}, ${nom}, 'Essai') returning id`;
    const [r] = await sql<{ id: string }[]>`
      insert into role (code, libelle, profil, espace) values (${role}, ${`Rôle ${role}`}, 'agent', 'agents') returning id`;
    await sql`insert into role_droit ${sql(droits.map((droit) => ({ role_id: r!.id, droit })))}`;
    await sql`insert into affectation (compte_id, role_id) values (${c!.id}, ${r!.id})`;
    return (await chargerCompte(sql, "bj", c!.id, JOUR))!;
  }

  /** Démarche reçue sur papier, complétée, pièces jointes, déposée. */
  async function deposee(typeCode: string, o: { etablissementId?: string }, formulaire: Record<string, unknown>, avant?: (numero: string) => Promise<void>) {
    const { numero } = await ouvrirDemarche(ctx(agent), { typeCode, organisationId: o.etablissementId ? undefined : org, ...o });
    await enregistrerDemarche(ctx(agent), numero, formulaire);
    const [d] = await sql<{ id: string }[]>`select id from dossier where numero = ${numero}`;
    const t = PARAMETRE_EXEMPLE.types.find((x) => x.code === typeCode)!;
    for (const p of t.pieces.filter((x) => x.obligatoire)) {
      const [piece] = await sql<{ id: string }[]>`
        insert into piece (objet_type, objet_id, libelle, origine, visibilite, cree_par)
        values ('dossier', ${d!.id}, ${p.libelle}, 'agents', 'dossier', ${agent.id}) returning id`;
      await sql`
        insert into piece_version (piece_id, numero, nom_fichier, type_mime, taille, sha256, cle_stockage, deposee_par, etat_analyse)
        values (${piece!.id}, 1, 'piece.pdf', 'application/pdf', 1024, ${randomBytes(32).toString("hex")}, ${`essai/${randomBytes(8).toString("hex")}`}, ${agent.id}, 'saine')`;
    }
    if (avant) await avant(numero);
    await deposerDemarche(ctx(agent), numero);
    return { numero, dossierId: d!.id };
  }

  /** Mène le dossier jusqu'à l'étape où la décision est attendue. */
  async function jusquA(dossierId: string, actions: string[]) {
    for (const action of actions) await franchir(sql, { dossierId, action, compteId: agent.id, jour: JOUR, autoriser: () => true });
  }
  const LICENCE = ["recevable", "avis_recu", "conforme"];

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_demarches_decisions");
    agent = await creerCompte("agent", "agent_licences", ["licences.lire", "licences.ouvrir"]);
    sig = await creerCompte("signataire", "signataire", ["licences.lire"]);
    inspecteur = await creerCompte("inspecteur", "inspecteur", ["inspection.inspecter", "inspection.importations"]);
    [org] = (await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle) values (array['exploitant', 'distributeur'], 'Répartiteur Modèle SA', 'RMS') returning id`).map(
      (x) => x.id,
    ) as [string];
    [etab, etab2] = (await sql<{ id: string }[]>`
      insert into etablissement (nom, categorie, organisation_id, adresse, commune, responsable_nom)
      values ('Dépôt Modèle', 'GROSSISTE', ${org}, 'Zone portuaire, lot 4', 'Cotonou', 'Dr Ancien Responsable'),
             ('Officine Modèle', 'OFFICINE', ${org}, 'Carrefour Modèle', 'Porto-Novo', null)
      returning id`).map((x) => x.id) as [string, string];
    // Le référentiel repris : une licence et un agrément du dépôt, une licence de l'officine, et un numéro de 2027 déjà pris.
    [ancienneLicence] = (await sql<{ id: string }[]>`
      insert into autorisation (type, numero, organisation_id, etablissement_id, statut, delivree_le)
      values ('licence', 'BJ-LE-2019-0042', ${org}, ${etab}, 'valide', '2019-05-02'),
             ('agrement', 'BJ-AGR-2019-0007', ${org}, ${etab}, 'valide', '2019-05-02'),
             ('licence', 'BJ-LE-2027-0001', ${org}, ${etab2}, 'valide', '2027-01-10')
      returning id`).map((x) => x.id) as [string];
    const [p] = await sql<{ id: string }[]>`insert into produit (nom) values ('Amoxicilline Modèle 500 mg') returning id`;
    await sql`
      insert into autorisation (type, numero, produit_id, organisation_id, statut, delivree_le, expire_le)
      values ('amm', 'BJ-AMM-2024-0101', ${p!.id}, ${org}, 'valide', '2024-01-15', '2029-01-14'),
             ('amm', 'BJ-AMM-2018-0033', null, null, 'retiree', '2018-03-01', null)`;

    for (const c of CIRCUITS_DEMARCHES_EXEMPLE) {
      await publierCircuit(sql, { code: c.code, fonction: c.fonction, libelle: c.libelle, definition: c.definition, compteId: agent.id });
    }
    const qui = { compteId: agent.id, adresseIp: "192.0.2.61" };
    const n = await ouvrirBrouillon(sql, qui);
    await enregistrerBrouillon(sql, n, structuredClone(PARAMETRE_EXEMPLE));
    await publierBrouillon(sql, qui, n);
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("ouverture : seul qui tient l'étape délivre ; l'établissement s'inscrit avec sa licence, numérotée sans doublon", async () => {
    const { numero, dossierId } = await deposee("ouverture_etablissement", {}, {
      nom: "Pharmacie Modèle du Port",
      categorie: "OFFICINE",
      adresse: "Boulevard Modèle, Akpakpa",
      commune: "Cotonou",
      responsable: "Dr A. Modèle",
    });
    // Avant l'étape de décision, personne ne délivre.
    const avant = await etatDemarche(sql, sig, numero);
    expect((await decisionDeLaDemarche(sql, sig, avant, JOUR))?.possible).toBeNull();
    await expect(deciderDemarche(ctx(sig), numero, { le: JOUR })).rejects.toThrow("Introuvable");
    await jusquA(dossierId, LICENCE);

    const e = await etatDemarche(sql, sig, numero);
    const d = await decisionDeLaDemarche(sql, sig, e, JOUR);
    expect(d).toMatchObject({ effet: "ouverture_etablissement", prise: null, acte: { nature: "licence", sigle: "LE" } });
    expect(d!.possible).toMatchObject({ action: "signer", etape: "arrete", valeurs: { nom: "Pharmacie Modèle du Port", categorie: "OFFICINE", responsable: "Dr A. Modèle" } });
    // L'agent des licences ne tient pas l'étape du signataire.
    expect((await decisionDeLaDemarche(sql, agent, await etatDemarche(sql, agent, numero), JOUR))?.possible).toBeNull();
    const brut = { ...d!.possible!.valeurs };
    await expect(deciderDemarche(ctx(agent), numero, brut)).rejects.toThrow("Introuvable");
    await expect(deciderDemarche(ctx(sig), numero, brut, "conformite")).rejects.toThrow("changé d'étape");
    await expect(deciderDemarche(ctx(sig), numero, { ...brut, le: "2027-03-02" })).rejects.toThrow("postérieure");
    await expect(deciderDemarche(ctx(sig), numero, { ...brut, categorie: "INCONNUE" })).rejects.toThrow("Catégorie inconnue");

    // BJ-LE-2027-0001 est déjà pris (référentiel repris) : la licence prend le suivant.
    expect(await deciderDemarche(ctx(sig), numero, brut, "arrete")).toEqual({ autorisation: "BJ-LE-2027-0002" });
    const [etabCree] = await sql<{ id: string; nom: string; categorie: string; organisation_id: string; responsable_nom: string; statut: string }[]>`
      select id, nom, categorie, organisation_id, responsable_nom, statut from etablissement where nom = 'Pharmacie Modèle du Port'`;
    expect(etabCree).toMatchObject({ categorie: "OFFICINE", organisation_id: org, responsable_nom: "Dr A. Modèle", statut: "actif" });
    const [lic] = await sql<{ type: string; etablissement_id: string; statut: string; delivree_le: string; expire_le: string | null; dossier_id: string; sigle: string }[]>`
      select type, etablissement_id, statut, delivree_le, expire_le, dossier_id, sigle from autorisation where numero = 'BJ-LE-2027-0002'`;
    expect(lic).toMatchObject({ type: "licence", etablissement_id: etabCree!.id, statut: "valide", delivree_le: JOUR, expire_le: null, dossier_id: dossierId, sigle: "LE" });
    const [f] = await sql<{ statut: string; etape_code: string }[]>`select statut, etape_code from dossier where id = ${dossierId}`;
    expect(f).toEqual({ statut: "clos", etape_code: "accordee" });

    const apres = await decisionDeLaDemarche(sql, sig, await etatDemarche(sql, sig, numero), JOUR);
    expect(apres).toMatchObject({ possible: null, prise: { le: JOUR, par: "Essai signataire", autorisation: { numero: "BJ-LE-2027-0002" }, etablissement: { id: etabCree!.id } } });
    await expect(deciderDemarche(ctx(sig), numero, brut)).rejects.toThrow("Introuvable");
  });

  it("transfert : nouvelle adresse, l'ancienne licence est retirée et remplacée", async () => {
    const { numero, dossierId } = await deposee("transfert_etablissement", { etablissementId: etab }, { adresse: "Route Modèle, Godomey", commune: "Abomey-Calavi" });
    await jusquA(dossierId, LICENCE);
    await deciderDemarche(ctx(sig), numero, { le: JOUR, adresse: "Route Modèle, Godomey", commune: "Abomey-Calavi", conditions: "Locaux visités le 20/02/2027." });
    const [e] = await sql<{ adresse: string; commune: string }[]>`select adresse, commune from etablissement where id = ${etab}`;
    expect(e).toEqual({ adresse: "Route Modèle, Godomey", commune: "Abomey-Calavi" });
    const lic = await sql<{ numero: string; statut: string; conditions: string | null }[]>`
      select numero, statut, conditions from autorisation where etablissement_id = ${etab} and type = 'licence' order by numero`;
    expect(lic).toEqual([
      { numero: "BJ-LE-2019-0042", statut: "retiree", conditions: null },
      { numero: "BJ-LE-2027-0003", statut: "valide", conditions: "Locaux visités le 20/02/2027." },
    ]);
    const vies = await sql<{ numero: string; nature: string; statut: string; motif: string | null; decision: boolean }[]>`
      select a.numero, v.nature, v.statut, v.motif, v.decision_id = ${dossierId} as decision
      from vie_autorisation v join autorisation a on a.id = v.autorisation_id where v.dossier_id = ${dossierId} order by v.cree_le, a.numero`;
    expect(vies).toEqual([
      { numero: "BJ-LE-2019-0042", nature: "retrait", statut: "retiree", motif: `Décision ${numero} : transfert, licence remplacée`, decision: true },
      { numero: "BJ-LE-2027-0003", nature: "delivrance", statut: "valide", motif: null, decision: true },
    ]);
    expect(ancienneLicence).toBeTruthy();
  });

  it("licence du pharmacien responsable : responsable changé, agrément remplacé", async () => {
    const { numero, dossierId } = await deposee("licence_responsable", { etablissementId: etab }, { pharmacien: "Dr B. Nouvelle", inscription: "B-778" });
    await jusquA(dossierId, LICENCE);
    const d = await decisionDeLaDemarche(sql, sig, await etatDemarche(sql, sig, numero), JOUR);
    expect(d!.possible!.valeurs).toEqual({ le: JOUR, responsable: "Dr B. Nouvelle", qualite: "Pharmacien, inscrit à l'Ordre sous le n° B-778" });
    expect(await deciderDemarche(ctx(sig), numero, d!.possible!.valeurs)).toEqual({ autorisation: "BJ-AGR-2027-0001" });
    const [e] = await sql<{ responsable_nom: string; responsable_qualite: string }[]>`select responsable_nom, responsable_qualite from etablissement where id = ${etab}`;
    expect(e).toEqual({ responsable_nom: "Dr B. Nouvelle", responsable_qualite: "Pharmacien, inscrit à l'Ordre sous le n° B-778" });
    const agr = await sql<{ numero: string; statut: string; libelle: string | null }[]>`
      select numero, statut, libelle from autorisation where etablissement_id = ${etab} and type = 'agrement' order by numero`;
    expect(agr).toEqual([
      { numero: "BJ-AGR-2019-0007", statut: "retiree", libelle: null },
      { numero: "BJ-AGR-2027-0001", statut: "valide", libelle: "Agrément du pharmacien responsable" },
    ]);
  });

  it("importation : produits déclarés et rapprochés, figés au dépôt, retenus ou écartés en délivrant", async () => {
    let lignes: string[] = [];
    const { numero, dossierId } = await deposee("autorisation_importation", {}, { provenance: "Inde", entree: "Port de Cotonou" }, async (n) => {
      // Sans produit, la démarche ne part pas.
      expect((await etatDemarche(sql, agent, n)).manques).toContain("Déclarer au moins un produit à importer.");
      await ajouterLigne(ctx(agent), n, { designation: "Amoxicilline Modèle 500 mg, boîte de 12", amm: "bj-amm-2024-0101", quantite: "6 000 boîtes" });
      await ajouterLigne(ctx(agent), n, { designation: "Ancien sirop Modèle", amm: "BJ-AMM-2018-0033", quantite: "200 flacons" });
      await ajouterLigne(ctx(agent), n, { designation: "Gélules sans AMM", amm: "", quantite: "50 boîtes" });
      await ajouterLigne(ctx(agent), n, { designation: "Ligne en trop", quantite: "1" });
      await expect(ajouterLigne(ctx(agent), n, { designation: "X", quantite: "1" })).rejects.toThrow("Produit");
      const [l4] = await sql<{ id: string }[]>`select id from ligne_importation where designation = 'Ligne en trop'`;
      await retirerLigne(ctx(agent), n, l4!.id);
      await expect(retirerLigne(ctx(agent), n, l4!.id)).rejects.toThrow("déjà été retiré");
      expect((await etatDemarche(sql, agent, n)).manques).toEqual([]);
    });
    await expect(ajouterLigne(ctx(agent), numero, { designation: "Trop tard", quantite: "1" })).rejects.toThrow("déjà déposée");
    // Après le dépôt, la liste ne bouge plus, même en base.
    await expect(sql`update ligne_importation set quantite = '1' where dossier_id = ${dossierId}`).rejects.toThrow();
    await expect(sql`delete from ligne_importation where dossier_id = ${dossierId}`).rejects.toThrow();
    await expect(sql`insert into ligne_importation (dossier_id, rang, designation, quantite) values (${dossierId}, 9, 'Ajout', '1')`).rejects.toThrow();

    await jusquA(dossierId, ["conforme"]);
    const d = await decisionDeLaDemarche(sql, sig, await etatDemarche(sql, sig, numero), JOUR);
    expect(d!.lignes!.map((l) => [l.rang, l.ammNumero, l.etat, l.conforme])).toEqual([
      [1, "BJ-AMM-2024-0101", "valide", true],
      [2, "BJ-AMM-2018-0033", "retiree", false],
      [3, null, "sans_amm", false],
    ]);
    expect(d!.lignes![0]!.amm).toEqual({ produit: "Amoxicilline Modèle 500 mg", titulaire: "RMS" });
    lignes = d!.lignes!.map((l) => l.id);
    // Proposé : les seules lignes conformes ; écarter sans motif est refusé.
    expect(d!.possible!.valeurs.retenues).toEqual([lignes[0]]);
    await expect(deciderDemarche(ctx(sig), numero, { le: JOUR, retenues: [lignes[0]] })).rejects.toThrow("pourquoi");

    const r = await deciderDemarche(ctx(sig), numero, { le: JOUR, retenues: [lignes[0]], motif_ecart: "AMM retirée ; produit non homologué." });
    expect(r).toEqual({ autorisation: "BJ-AI-2027-0001" });
    numeroAi = r.autorisation!;
    const [ai] = await sql<{ etablissement_id: string | null; organisation_id: string; expire_le: string }[]>`
      select etablissement_id, organisation_id, expire_le from autorisation where numero = ${numeroAi} and type = 'autorisation_importation'`;
    expect(ai).toEqual({ etablissement_id: null, organisation_id: org, expire_le: "2027-08-31" });
    const finales = await sql<{ rang: number; retenue: boolean; motif_ecart: string | null }[]>`
      select rang, retenue, motif_ecart from ligne_importation where dossier_id = ${dossierId} order by rang`;
    expect(finales).toEqual([
      { rang: 1, retenue: true, motif_ecart: null },
      { rang: 2, retenue: false, motif_ecart: "AMM retirée ; produit non homologué." },
      { rang: 3, retenue: false, motif_ecart: "AMM retirée ; produit non homologué." },
    ]);
    // La retenue s'inscrit une fois.
    await expect(sql`update ligne_importation set retenue = true where dossier_id = ${dossierId} and rang = 2`).rejects.toThrow();
  });

  it("le contrôle à l'importation rattache l'autorisation délivrée et montre les produits retenus", async () => {
    const { numero } = await enregistrerDemandeImport(
      { sql, compte: inspecteur, jour: JOUR, fuseau: "Africa/Porto-Novo", adresseIp: "192.0.2.61" },
      {
        canal: "courriel",
        etablissement: etab,
        autorisation_numero: numeroAi,
        provenance: "Inde",
        point_entree: "port",
        lieu_controle: "Magasin sous douane",
        arrivee_jour: "2027-03-20",
        arrivee_heure: "09:00",
        chaine_froid: "",
        temperature: "",
        observations: "",
        lots: [{ produit: "Amoxicilline Modèle 500 mg", produit_id: "", lot: "AMX-1", peremption: "2029-06", motif: "homologue", duree_vie_mois: "", quantite: "6 000 boîtes" }],
      },
    );
    const f = await ficheImport(sql, inspecteur, numero.replace(/^IMP /, ""));
    expect(f.autorisation).toMatchObject({ numero: numeroAi, rattachee: true, statut: "valide", expireLe: "2027-08-31" });
    expect(f.produitsAutorises).toEqual([{ designation: "Amoxicilline Modèle 500 mg, boîte de 12", quantite: "6 000 boîtes", amm: "BJ-AMM-2024-0101" }]);
  });

  it("fermeture : l'établissement est fermé, ses autorisations retirées ; il ne se transfère plus", async () => {
    // Un transfert est en cours quand la fermeture est décidée.
    const t = await deposee("transfert_etablissement", { etablissementId: etab }, { adresse: "Ailleurs, rue 1", commune: "Ouidah" });
    await jusquA(t.dossierId, LICENCE);
    const { numero, dossierId } = await deposee("fermeture_etablissement", { etablissementId: etab }, { date: JOUR, motif: "Cessation d'activité" });
    await jusquA(dossierId, LICENCE);
    const d = await decisionDeLaDemarche(sql, sig, await etatDemarche(sql, sig, numero), JOUR);
    expect(d!.possible!.valeurs).toEqual({ le: JOUR, motif: "Cessation d'activité" });
    expect(await deciderDemarche(ctx(sig), numero, d!.possible!.valeurs)).toEqual({ autorisation: null });
    const [e] = await sql<{ statut: string }[]>`select statut from etablissement where id = ${etab}`;
    expect(e!.statut).toBe("ferme");
    const restantes = await sql`select numero from autorisation where etablissement_id = ${etab} and statut = 'valide'`;
    expect(restantes).toEqual([]);
    const [dec] = await sql<{ details: { retirees: string[] }; autorisation_id: string | null; le: string }[]>`
      select details, autorisation_id, le from decision_demarche where dossier_id = ${dossierId}`;
    expect(dec).toMatchObject({ autorisation_id: null, le: JOUR });
    expect(dec!.details.retirees.sort()).toEqual(["BJ-AGR-2027-0001", "BJ-LE-2027-0003"]);

    // Le transfert en cours ne s'applique plus ; aucune démarche ne s'ouvre plus sur l'établissement fermé.
    await expect(deciderDemarche(ctx(sig), t.numero, { le: JOUR, adresse: "Ailleurs, rue 1", commune: "Ouidah" })).rejects.toThrow("fermé");
    const [toujours] = await sql<{ etape_code: string }[]>`select etape_code from dossier where id = ${t.dossierId}`;
    expect(toujours!.etape_code).toBe("arrete");
    await expect(ouvrirDemarche(ctx(agent), { typeCode: "licence_responsable", etablissementId: etab })).rejects.toThrow("Choisir l'établissement visé");
  });

  it("une décision inscrite ne change plus ; le journal est intact et retrace chaque geste", async () => {
    await expect(sql`update decision_demarche set le = '2027-01-01'`).rejects.toThrow();
    await expect(sql`delete from decision_demarche`).rejects.toThrow();
    await expect(sql`update vie_autorisation set motif = 'x'`).rejects.toThrow();
    const ops = await sql<{ operation: string }[]>`
      select details->>'operation' as operation from evenement where action = 'demarche' and details->>'operation' in ('decision', 'ligne_ajoutee', 'ligne_retiree') order by id`;
    expect(ops.map((x) => x.operation)).toEqual(["decision", "decision", "decision", "ligne_ajoutee", "ligne_ajoutee", "ligne_ajoutee", "ligne_ajoutee", "ligne_retiree", "decision", "decision"]);
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
