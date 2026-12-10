import { describe, expect, it } from "vitest";
import { controlerDefinition } from "@/modules/circuits/definition";
import { declencheursDe } from "@/modules/circuits/declencheurs";
import { CIRCUITS_DEMARCHES_EXEMPLE } from "@/modules/demarches/circuit-exemple";
import { PARAMETRE_EXEMPLE } from "@/modules/demarches/exemple";
import {
  ECRANS,
  FONCTIONS_DEMARCHES,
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
    expect(circuitPret(licence.definition.definition, "li", { fonction: "mc", en_ligne: true })).toMatch(/pas un circuit de cette fonction/);
    expect(circuitPret(prelevement.definition.definition, "mc", { fonction: "mc", en_ligne: true })).toMatch(/ne se dépose pas en ligne/);
    expect(circuitPret(prelevement.definition.definition, "mc", { fonction: "mc", en_ligne: false })).toBeNull();
    const d = structuredClone(licence.definition.definition);
    for (const t of d.transitions) delete t.declencheur;
    expect(circuitPret(d, "li", { fonction: "li", en_ligne: true })).toMatch(/Démarche déposée/);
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
