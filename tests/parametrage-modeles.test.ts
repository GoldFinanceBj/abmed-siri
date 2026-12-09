import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "@/lib/base";
import { verifierJournal } from "@/lib/journal";
import { ouvrirDossier, publierCircuit } from "@/modules/circuits/moteur";
import { demanderDocument } from "@/modules/documents/documents";
import { CHAMPS, controlerGabarit, valeursSpecimen } from "@/modules/documents/gabarit";
import {
  apercuModele,
  basculerModele,
  codeModeleDe,
  creerModele,
  enregistrerVersion,
  ficheModele,
  listeModeles,
  MODELE_VIERGE,
  reglerModele,
} from "@/modules/parametrage/modeles";
import type { Auteur } from "@/modules/referentiels/saisie";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_ESSAI } from "@/tests/donnees-essai";

// Paramétrage des modèles de documents : chaque enregistrement est une
// nouvelle version (les documents produits gardent la leur), l'aperçu remplit
// le texte avec un dossier fictif, un modèle produit par un circuit en vigueur
// ne se retire pas, et chaque geste est journalisé.

describe("modèles, sans base", () => {
  it("tire le code du nom", () => {
    expect(codeModeleDe("Lettre de refus d'AMM")).toBe("lettre_de_refus_d_amm");
    expect(codeModeleDe("  Rapport d'inspection (v2) ")).toBe("rapport_d_inspection_v2");
  });

  it("refuse un attribut d'évènement, même collé à une barre oblique", () => {
    expect(controlerGabarit("<img/src=x/onerror=alert(1)>")).toContain("Le modèle contient un élément interdit : attribut d'évènement (on…).");
    expect(controlerGabarit('<p class="x"onclick="y">')).toContain("Le modèle contient un élément interdit : attribut d'évènement (on…).");
    // Un mot ordinaire n'est pas pris pour un attribut.
    expect(controlerGabarit("<p>Condition=remplie, mention=oui</p>")).toEqual([]);
  });

  it("donne une valeur fictive à chaque champ", () => {
    const v = valeursSpecimen({ nom: "Agence fictive", sigle: "AF", pays: "Pays fictif" }, "Titre", "05/01/2027", ["dossier.donnees.lot"]);
    for (const c of Object.keys(CHAMPS)) expect(v[c], c).toBeTruthy();
    expect(v["dossier.donnees.lot"]).toBe("[lot]");
  });

  it("rend l'aperçu barré « SPÉCIMEN », ou les erreurs à la place", () => {
    const a = apercuModele("bj", "Décision <test>", "<p>{{produit.nom}} — {{dossier.donnees.lot}}</p>", "05/01/2027");
    expect(a.erreurs).toEqual([]);
    expect(a.html).toContain('<div class="filigrane">SPÉCIMEN</div>');
    expect(a.html).toContain("<p>PRODUIT D&#39;ESSAI 500 mg — [lot]</p>");
    expect(a.html).toContain("Décision &lt;test&gt;");
    expect(apercuModele("bj", "T", "<p>{{inconnu.champ}}</p><script>x</script>", "05/01/2027")).toEqual({
      html: null,
      erreurs: ["Le modèle contient un élément interdit : balise non autorisée.", "Champ inconnu : {{inconnu.champ}}."],
      manquants: [],
    });
  });
});

describe.skipIf(!ESSAI_PG_URL)("modèles en base", () => {
  let sql: Sql;
  let qui: Auteur;

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_param_modeles");
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('agents', 'modeles@essai.invalid', 'Rédactrice', 'Une') returning id`;
    qui = { compteId: c!.id, adresseIp: "192.0.2.10" };
  });

  afterAll(async () => {
    await sql?.end();
  });

  const journal = async () => {
    const [e] = await sql<{ details: Record<string, unknown> }[]>`
      select details from evenement where entite = 'modele_document' order by id desc limit 1`;
    return e!.details;
  };

  it("crée un modèle, vierge ou copié d'un autre", async () => {
    expect(await creerModele(sql, qui, { libelle: "Lettre de refus d'AMM", code: "", fonction: "rs", visibilite: "dossier", depuis: "" })).toBe(
      "lettre_de_refus_d_amm",
    );
    expect(await journal()).toMatchObject({ operation: "creation", code: "lettre_de_refus_d_amm", version: 1, depuis: null });
    let f = (await ficheModele(sql, "lettre_de_refus_d_amm"))!;
    expect(f.versions.map((v) => [v.numero, v.gabarit, v.auteur])).toEqual([[1, MODELE_VIERGE, "Une Rédactrice"]]);

    await expect(creerModele(sql, qui, { libelle: "Autre", code: "lettre_de_refus_d_amm", fonction: "rs", visibilite: "dossier", depuis: "" })).rejects.toThrow(
      /déjà pris par « Lettre de refus d'AMM »/,
    );
    await expect(creerModele(sql, qui, { libelle: "lettre de refus d'amm", code: "x2", fonction: "rs", visibilite: "dossier", depuis: "" })).rejects.toThrow(
      /porte déjà ce nom \(code lettre_de_refus_d_amm\)/,
    );
    await expect(creerModele(sql, qui, { libelle: "Rapport", code: "Rapport-1", fonction: "ri", visibilite: "interne", depuis: "" })).rejects.toThrow(
      /minuscules, chiffres et _/,
    );
    await expect(creerModele(sql, qui, { libelle: "Rapport", code: "", fonction: "zz", visibilite: "interne", depuis: "" })).rejects.toThrow(/Choisir la fonction/);

    await enregistrerVersion(sql, qui, "lettre_de_refus_d_amm", 1, "<h1>Refus</h1><p>{{dossier.motif}}</p>");
    expect(await creerModele(sql, qui, { libelle: "Lettre de refus de variation", code: "", fonction: "rs", visibilite: "dossier", depuis: "lettre_de_refus_d_amm" })).toBe(
      "lettre_de_refus_de_variation",
    );
    f = (await ficheModele(sql, "lettre_de_refus_de_variation"))!;
    expect(f.versions[0]!.gabarit).toBe("<h1>Refus</h1><p>{{dossier.motif}}</p>");
  });

  it("enregistre chaque changement comme une version nouvelle, sans écraser celle d'un collègue", async () => {
    await expect(enregistrerVersion(sql, qui, "lettre_de_refus_d_amm", 2, "<h1>Refus</h1><p>{{dossier.motif}}</p>")).rejects.toThrow(/n'a pas changé/);
    await expect(enregistrerVersion(sql, qui, "lettre_de_refus_d_amm", 1, "<p>x</p>")).rejects.toThrow(/La version 2 a été enregistrée entre-temps/);
    await expect(enregistrerVersion(sql, qui, "lettre_de_refus_d_amm", 2, "<p>{{dossier.inconnu}}</p>")).rejects.toThrow(/Champ inconnu/);
    expect(
      await enregistrerVersion(sql, qui, "lettre_de_refus_d_amm", 2, "<h1>Refus</h1>\r\n<p>{{dossier.motif}}</p><p>{{produit.nom}}, {{produit.forme}}</p>"),
    ).toBe(3);
    expect(await journal()).toMatchObject({ operation: "version", version: 3, champs_ajoutes: ["produit.nom", "produit.forme"], champs_retires: [] });
    const f = (await ficheModele(sql, "lettre_de_refus_d_amm"))!;
    expect(f.versions.map((v) => v.numero)).toEqual([3, 2, 1]);
    expect(f.versions[0]!.gabarit).not.toContain("\r");
    // Une version enregistrée ne change plus, même par un accès direct à la base.
    await expect(sql`update modele_version set gabarit = 'x' where numero = 1`).rejects.toThrow(/ne se modifie ni ne s'efface/);
  });

  it("règle le nom, la fonction et le destinataire", async () => {
    await expect(reglerModele(sql, qui, "lettre_de_refus_d_amm", { libelle: "Lettre de refus d'AMM", fonction: "rs", visibilite: "dossier" })).rejects.toThrow(
      /Rien n'a changé/,
    );
    await expect(
      reglerModele(sql, qui, "lettre_de_refus_d_amm", { libelle: "Lettre de refus de variation", fonction: "rs", visibilite: "dossier" }),
    ).rejects.toThrow(/porte déjà ce nom/);
    await reglerModele(sql, qui, "lettre_de_refus_d_amm", { libelle: "Lettre de rejet d'AMM", fonction: "rs", visibilite: "interne" });
    expect(await journal()).toMatchObject({
      operation: "reglages",
      changements: { libelle: { avant: "Lettre de refus d'AMM", apres: "Lettre de rejet d'AMM" }, visibilite: { avant: "dossier", apres: "interne" } },
    });
    await reglerModele(sql, qui, "lettre_de_refus_d_amm", { libelle: "Lettre de rejet d'AMM", fonction: "rs", visibilite: "dossier" });
  });

  it("ne retire pas un modèle produit par un circuit en vigueur", async () => {
    const def = structuredClone(CIRCUIT_ESSAI);
    def.transitions.find((t) => t.action === "rejeter")!.documents = ["lettre_de_refus_d_amm"];
    await sql`insert into role (code, libelle, profil, espace) values ('evaluateur', 'Évaluateur', 'agent', 'agents'), ('signataire', 'Signataire', 'agent', 'agents'), ('chef_service', 'Chef de service', 'agent', 'agents')`;
    await publierCircuit(sql, { code: "essai-amm", fonction: "rs", libelle: "AMM fictive", definition: def, compteId: qui.compteId });

    const l = await listeModeles(sql);
    expect(l.find((m) => m.code === "lettre_de_refus_d_amm")).toMatchObject({
      version: 3,
      usages: [{ circuit: "essai-amm", statut: "publiee", etape: "Décision", action: "Rejeter" }],
    });
    await expect(basculerModele(sql, qui, "lettre_de_refus_d_amm", false)).rejects.toThrow(
      /produit par le circuit « AMM fictive » \(étape « Décision »\) : retirez-le d'abord/,
    );
    await basculerModele(sql, qui, "lettre_de_refus_de_variation", false);
    expect(await journal()).toMatchObject({ operation: "retrait", code: "lettre_de_refus_de_variation" });
    await expect(basculerModele(sql, qui, "lettre_de_refus_de_variation", false)).rejects.toThrow(/déjà retiré/);
    // Retiré, il n'est plus accepté par un circuit.
    const autre = structuredClone(CIRCUIT_ESSAI);
    autre.transitions[0]!.documents = ["lettre_de_refus_de_variation"];
    await expect(publierCircuit(sql, { code: "essai-var", fonction: "rs", libelle: "Variation", definition: autre, compteId: null })).rejects.toThrow(
      /inconnu\(s\) ou inactif\(s\) : lettre_de_refus_de_variation/,
    );
    await basculerModele(sql, qui, "lettre_de_refus_de_variation", true);
    expect(await journal()).toMatchObject({ operation: "reprise" });
  });

  it("remplit les documents avec les libellés des listes, pas leurs codes", async () => {
    const d = await ouvrirDossier(sql, { circuitCode: "essai-amm", objet: "AMM fictive", dateDepot: "2027-01-04", compteId: qui.compteId });
    const [p] = await sql<{ id: string }[]>`
      insert into produit (nom, forme, voie) values ('Produit fictif 500', 'COMPRIME', 'ORALE') returning id`;
    await sql`insert into produit_substance (produit_id, rang, dci, dosage, unite) values (${p!.id}, 1, 'paracétamol', 500, 'ug')`;
    await sql`update dossier set produit_id = ${p!.id} where id = ${d.id}`;
    const doc = await sql.begin((tx) =>
      demanderDocument(tx, {
        pays: "bj",
        dossierId: d.id,
        modeleCode: "lettre_de_refus_d_amm",
        compteId: qui.compteId,
        jour: "2027-01-05",
        origine: "https://exemple.invalid",
      }),
    );
    const [x] = await sql<{ donnees: { valeurs: Record<string, string> } }[]>`select donnees from document where id = ${doc.id}`;
    expect(x!.donnees.valeurs).toMatchObject({ "produit.forme": "Comprimé", "produit.voie": "Orale", "produit.substances": "paracétamol 500 µg" });
    const f = (await ficheModele(sql, "lettre_de_refus_d_amm"))!;
    expect(f.versions.map((v) => [v.numero, v.documents])).toEqual([
      [3, 1],
      [2, 0],
      [1, 0],
    ]);
  });

  it("laisse le journal intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
