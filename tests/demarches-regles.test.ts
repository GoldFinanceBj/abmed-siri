import { describe, expect, it } from "vitest";
import { controlerDefinition } from "@/modules/circuits/definition";
import { declencheursDe } from "@/modules/circuits/declencheurs";
import { CIRCUITS_DEMARCHES_EXEMPLE } from "@/modules/demarches/circuit-exemple";
import { PARAMETRE_EXEMPLE } from "@/modules/demarches/exemple";
import { controlerDecision, etatLigne, terme, valeursProposees } from "@/modules/demarches/decision-regles";
import {
  ECRANS,
  FONCTIONS_DEMARCHES,
  acteDuType,
  circuitPret,
  controlerParametre,
  fonctionDuSlug,
  manquesAuDepot,
  modeOuverture,
  objetDeLaDemarche,
  rubriquesModifiees,
  type Parametre,
} from "@/modules/demarches/regles";

// Règles pures des démarches des six autres fonctions (lot 6).

const copie = (): Parametre => structuredClone(PARAMETRE_EXEMPLE);
const circuit = (code: string) => {
  const c = CIRCUITS_DEMARCHES_EXEMPLE.find((x) => x.code === code)!;
  return { ...c, definition: controlerDefinition(c.definition) };
};

describe("Réglages des démarches", () => {
  it("l'exemple passe les contrôles et couvre les six fonctions", () => {
    const r = controlerParametre(PARAMETRE_EXEMPLE);
    expect(r.erreurs).toEqual([]);
    expect(new Set(PARAMETRE_EXEMPLE.types.map((t) => t.fonction))).toEqual(new Set(FONCTIONS_DEMARCHES));
  });

  it("refuse un code en double, un effet d'une autre fonction, une liste sur un champ libre", () => {
    const p = copie();
    p.types.push(structuredClone(p.types[0]!));
    const essai = p.types.find((t) => t.fonction === "ct")!;
    essai.effet = "liberation_lot";
    const avecChamp = p.types.find((t) => t.champs.length)!;
    avecChamp.champs[0] = { ...avecChamp.champs[0]!, nature: "texte", liste: "unite" };
    const r = controlerParametre(p);
    expect(r.ok).toBe(false);
    const texte = r.erreurs.join("\n");
    expect(texte).toMatch(/en double/);
    expect(texte).toMatch(/n'est pas un effet de cette fonction/);
    expect(texte).toMatch(/une liste se choisit pour un choix/);
  });

  it("un effet exige ses parties : une fermeture sans établissement obligatoire est refusée", () => {
    const p = copie();
    const f = p.types.find((t) => t.effet === "fermeture_etablissement")!;
    f.etablissement = "facultative";
    const r = controlerParametre(p);
    expect(r.ok).toBe(false);
    expect(r.erreurs.join()).toMatch(/exige l'établissement visé/);
  });

  it("la libération d'un lot exige l'organisation et le produit", () => {
    const p = copie();
    const l = p.types.find((t) => t.effet === "liberation_lot")!;
    l.produit = "aucune";
    l.organisation = "facultative";
    const r = controlerParametre(p);
    expect(r.erreurs.filter((e) => /exige/.test(e))).toHaveLength(2);
  });

  it("rubriques modifiées : ajout, modification, retrait", () => {
    const avant = copie();
    const apres = copie();
    apres.types[0]!.libelle = "Ouverture d'officine";
    const retire = apres.types.pop()!;
    apres.types.push({ ...structuredClone(retire), code: "nouveau_type" });
    expect(rubriquesModifiees(null, apres)).toEqual(["types"]);
    expect(rubriquesModifiees(avant, apres)).toEqual([`modification : ${avant.types[0]!.code}`, "ajout : nouveau_type", `retrait : ${retire.code}`]);
  });
});

describe("Circuits des démarches", () => {
  it("chaque circuit d'exemple est valide et n'emploie que les déclencheurs de sa fonction", () => {
    for (const c of CIRCUITS_DEMARCHES_EXEMPLE) {
      const r = controlerDefinition(c.definition);
      expect(r.ok, `${c.code} : ${r.ok ? "" : r.erreurs.join(" ; ")}`).toBe(true);
      const permis = new Set(declencheursDe(c.fonction).map((d) => d.code));
      for (const t of c.definition.transitions) if (t.declencheur) expect(permis.has(t.declencheur), `${c.code} : ${t.declencheur}`).toBe(true);
    }
  });

  it("chaque type de l'exemple a un circuit de sa fonction, prêt pour ses démarches", () => {
    for (const t of PARAMETRE_EXEMPLE.types) {
      const c = CIRCUITS_DEMARCHES_EXEMPLE.find((x) => x.code === t.circuit);
      expect(c, `${t.code} : circuit ${t.circuit}`).toBeDefined();
      expect(circuitPret(c!.definition, c!.fonction, t), t.code).toBeNull();
    }
  });

  it("mode d'ouverture : au demandeur, la démarche se dépose ; à l'agence, elle part d'office", () => {
    expect(modeOuverture(CIRCUITS_DEMARCHES_EXEMPLE.find((x) => x.code === "demarche-licence")!.definition)).toBe("depot");
    expect(modeOuverture(CIRCUITS_DEMARCHES_EXEMPLE.find((x) => x.code === "demarche-prelevement")!.definition)).toBe("office");
  });

  it("refuse un circuit d'une autre fonction, un circuit d'office en ligne, un dépôt sans déclencheur", () => {
    const licence = circuit("demarche-licence");
    const prelevement = circuit("demarche-prelevement");
    if (!licence.definition.ok || !prelevement.definition.ok) throw new Error("exemple invalide");
    expect(circuitPret(licence.definition.definition, "li", { fonction: "mc", en_ligne: true, effet: null })).toMatch(/pas un circuit de cette fonction/);
    expect(circuitPret(prelevement.definition.definition, "mc", { fonction: "mc", en_ligne: true, effet: null })).toMatch(/ne se dépose pas en ligne/);
    expect(circuitPret(prelevement.definition.definition, "mc", { fonction: "mc", en_ligne: false, effet: null })).toBeNull();
    const d = structuredClone(licence.definition.definition);
    for (const t of d.transitions) delete t.declencheur;
    expect(circuitPret(d, "li", { fonction: "li", en_ligne: true, effet: null })).toMatch(/Démarche déposée/);
  });
});

describe("Ouverture et dépôt", () => {
  it("objet du dossier : libellé, puis la précision", () => {
    expect(objetDeLaDemarche({ libelle: "Autorisation d'importation" }, "  Medica Golfe ")).toBe("Autorisation d'importation — Medica Golfe");
    expect(objetDeLaDemarche({ libelle: "Plainte qualité" }, null)).toBe("Plainte qualité");
  });

  it("ce qui manque au dépôt : champs, pièces obligatoires, fichier refusé", () => {
    const m = manquesAuDepot({
      erreursFormulaire: { motif: "Motif : obligatoire pour déposer." },
      pieces: [
        { libelle: "Plan des locaux", obligatoire: true, deposee: false, infectee: false },
        { libelle: "Diplôme", obligatoire: true, deposee: false, infectee: true },
        { libelle: "Photos", obligatoire: false, deposee: false, infectee: false },
        { libelle: "Bail", obligatoire: true, deposee: true, infectee: false },
      ],
    });
    expect(m).toEqual(["Motif : obligatoire pour déposer.", "Joindre « Plan des locaux ».", "« Diplôme » : le fichier a été refusé par l'antivirus, en déposer un autre."]);
    expect(manquesAuDepot({ erreursFormulaire: {}, pieces: [] })).toEqual([]);
  });

  it("chaque fonction a son écran, retrouvé par son adresse", () => {
    for (const f of FONCTIONS_DEMARCHES) expect(fonctionDuSlug(ECRANS[f].slug)).toBe(f);
    expect(fonctionDuSlug("homologation")).toBeNull();
    expect(new Set(FONCTIONS_DEMARCHES.map((f) => ECRANS[f].slug)).size).toBe(FONCTIONS_DEMARCHES.length);
  });
});

describe("Décision favorable (LI)", () => {
  const AUJ = "2026-12-10";
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

  it("ce que délivre un type : ses réglages, sinon la valeur par défaut de l'effet, rien hors des effets qui délivrent", () => {
    expect(acteDuType({ effet: "ouverture_etablissement", acte: null })).toEqual({ nature: "licence", libelle: "Licence d'exploitation", sigle: "LE", validite_mois: null });
    expect(acteDuType({ effet: "autorisation_importation", acte: { libelle: "Visa d'importation", sigle: "VI", validite_mois: 3 } })).toEqual({
      nature: "autorisation_importation",
      libelle: "Visa d'importation",
      sigle: "VI",
      validite_mois: 3,
    });
    expect(acteDuType({ effet: "fermeture_etablissement", acte: null })).toBeNull();
    expect(acteDuType({ effet: null, acte: null })).toBeNull();
  });

  it("un acte réglé sur un effet qui ne délivre rien est refusé", () => {
    const p = copie();
    const t = p.types.find((x) => x.effet === "fermeture_etablissement")!;
    t.acte = { libelle: "Attestation", sigle: "AT", validite_mois: null };
    expect(controlerParametre(p).erreurs.join(" ")).toMatch(/ne délivre/);
  });

  it("un effet appliqué exige une suite « Décision accordée » dans le circuit", () => {
    const licence = circuit("demarche-licence");
    if (!licence.definition.ok) throw new Error("exemple invalide");
    const def = licence.definition.definition;
    expect(circuitPret(def, "li", { fonction: "li", en_ligne: true, effet: "ouverture_etablissement" })).toBeNull();
    const d = structuredClone(def);
    for (const t of d.transitions) if (t.declencheur === "decision_accordee") delete t.declencheur;
    expect(circuitPret(d, "li", { fonction: "li", en_ligne: true, effet: "ouverture_etablissement" })).toMatch(/Décision accordée/);
    expect(circuitPret(d, "li", { fonction: "li", en_ligne: true, effet: null })).toBeNull();
  });

  it("contrôle de la décision : date d'effet pas dans le futur, champs requis", () => {
    const ok = controlerDecision("ouverture_etablissement", { le: AUJ, nom: "Pharmacie du Port", categorie: "officine", adresse: "Rue 12", commune: "Cotonou", departement: "" }, AUJ);
    expect(ok.ok && ok.decision).toMatchObject({ nom: "Pharmacie du Port", departement: null, responsable: null, conditions: null });
    const futur = controlerDecision("licence_responsable", { le: "2026-12-11", responsable: "A. Dossou" }, AUJ);
    expect(!futur.ok && futur.erreurs.le).toMatch(/postérieure/);
    const vide = controlerDecision("transfert_etablissement", { le: AUJ, adresse: "", commune: "Porto-Novo" }, AUJ);
    expect(!vide.ok && vide.erreurs.adresse).toMatch(/Nouvelle adresse/);
    expect(controlerDecision("fermeture_etablissement", { le: AUJ, motif: " " }, AUJ)).toMatchObject({ ok: true, decision: { motif: null } });
  });

  it("importation : au moins un produit retenu, tous de la démarche, motif si et seulement si un produit est écarté", () => {
    const lignes = [id(1), id(2)];
    const r = (retenues: string[], motif_ecart = "") => controlerDecision("autorisation_importation", { le: AUJ, retenues, motif_ecart }, AUJ, { lignes });
    expect(r([])).toMatchObject({ ok: false, erreurs: { retenues: expect.stringMatching(/au moins un/) } });
    expect(r([id(3)])).toMatchObject({ ok: false, erreurs: { retenues: expect.stringMatching(/n'appartient pas/) } });
    expect(r([id(1)])).toMatchObject({ ok: false, erreurs: { motif_ecart: expect.stringMatching(/pourquoi/) } });
    expect(r([id(1)], "AMM retirée")).toMatchObject({ ok: true });
    expect(r(lignes, "sans objet")).toMatchObject({ ok: false, erreurs: { motif_ecart: expect.stringMatching(/laisser le motif vide/) } });
    expect(r(lignes)).toMatchObject({ ok: true, decision: { retenues: lignes, motif_ecart: null } });
  });

  it("valeurs proposées : reprises du formulaire du demandeur", () => {
    const f = { nom: "Pharmacie du Port", categorie: "officine", adresse: "Rue 12", commune: "Cotonou", pharmacien: "A. Dossou", inscription: 412, date: "2026-12-20" };
    expect(valeursProposees("ouverture_etablissement", f, AUJ)).toEqual({ le: AUJ, nom: "Pharmacie du Port", categorie: "officine", adresse: "Rue 12", commune: "Cotonou", departement: "", responsable: "A. Dossou" });
    expect(valeursProposees("licence_responsable", f, AUJ)).toEqual({ le: AUJ, responsable: "A. Dossou", qualite: "Pharmacien, inscrit à l'Ordre sous le n° 412" });
    // Une date de fermeture future ne peut pas être la date d'effet : aujourd'hui.
    expect(valeursProposees("fermeture_etablissement", f, AUJ).le).toBe(AUJ);
    expect(valeursProposees("fermeture_etablissement", { date: "2026-12-01" }, AUJ).le).toBe("2026-12-01");
    expect(valeursProposees("autorisation_importation", {}, AUJ, { lignes: [{ id: id(1), conforme: true }, { id: id(2), conforme: false }] }).retenues).toEqual([id(1)]);
  });

  it("terme : veille de la date anniversaire, ou aucun", () => {
    expect(terme("2026-12-10", 6)).toBe("2027-06-09");
    expect(terme("2026-12-10", null)).toBeNull();
  });

  it("rapprochement d'un produit avec son AMM : seule une AMM en vigueur est conforme", () => {
    expect(etatLigne({ amm_numero: null }, null, AUJ)).toMatchObject({ etat: "sans_amm", conforme: false });
    expect(etatLigne({ amm_numero: "BJ-X" }, null, AUJ)).toMatchObject({ etat: "inconnue", conforme: false });
    expect(etatLigne({ amm_numero: "BJ-X" }, { statut: "valide", expire_le: "2027-01-01" }, AUJ)).toMatchObject({ etat: "valide", conforme: true });
    expect(etatLigne({ amm_numero: "BJ-X" }, { statut: "valide", expire_le: "2026-12-09" }, AUJ)).toMatchObject({ etat: "expiree", conforme: false });
    expect(etatLigne({ amm_numero: "BJ-X" }, { statut: "suspendue", expire_le: null }, AUJ)).toMatchObject({ etat: "suspendue", libelle: "AMM suspendue" });
  });

  it("ce qui manque au dépôt : au moins un produit à importer", () => {
    expect(manquesAuDepot({ erreursFormulaire: {}, pieces: [], lignes: 0 })).toEqual(["Déclarer au moins un produit à importer."]);
    expect(manquesAuDepot({ erreursFormulaire: {}, pieces: [], lignes: 2 })).toEqual([]);
  });
});
