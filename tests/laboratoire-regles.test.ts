import { describe, expect, it } from "vitest";
import {
  analysesRendues,
  codePrelevement,
  controlerConfier,
  controlerPrelevement,
  controlerResultat,
  etatAnalyse,
  lienAnalysePortail,
  prelevementsTermines,
  reponseEnRetard,
} from "@/modules/demarches/laboratoire-regles";

// Règles pures des prélèvements et des demandes d'analyse (lot 6, #6c).

const JOUR = "2027-03-01";
const PRELEVEMENT = { designation: "Paracétamol 500 mg", lot: "L2401", quantite: "6", preleve_le: "2027-02-27", lieu: "Marché Dantokpa" };

describe("prélèvement", () => {
  it("accepte un prélèvement complet et numérote P-01", () => {
    const r = controlerPrelevement(PRELEVEMENT, JOUR);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.valeurs.quantite).toBe(6);
    expect(codePrelevement(1)).toBe("P-01");
    expect(codePrelevement(12)).toBe("P-12");
  });

  it("exige un lieu ou un établissement, et une date passée", () => {
    const sansLieu = controlerPrelevement({ ...PRELEVEMENT, lieu: "" }, JOUR);
    expect(sansLieu).toEqual({ ok: false, erreur: expect.stringContaining("Indiquer où le prélèvement a été fait") });
    const futur = controlerPrelevement({ ...PRELEVEMENT, preleve_le: "2027-03-02" }, JOUR);
    expect(futur).toEqual({ ok: false, erreur: "La date du prélèvement ne peut pas être dans le futur." });
  });

  it("ne termine la saisie que si chaque prélèvement actif est confié", () => {
    expect(prelevementsTermines([])).toBe("Inscrire au moins un prélèvement.");
    expect(prelevementsTermines([{ retire: true, confie: false }])).toBe("Inscrire au moins un prélèvement.");
    expect(prelevementsTermines([{ retire: false, confie: false }])).toBe("Un prélèvement n'est pas encore confié au laboratoire.");
    expect(prelevementsTermines([{ retire: false, confie: false }, { retire: false, confie: false }])).toContain("2 prélèvements");
    expect(prelevementsTermines([{ retire: false, confie: true }, { retire: true, confie: false }])).toBeNull();
  });
});

describe("demande d'analyse", () => {
  const id = "00000000-0000-4000-8000-000000000001";

  it("refuse une réponse attendue dans le passé", () => {
    expect(controlerConfier({ laboratoire_id: id, reponse_attendue: "2027-02-28" }, JOUR)).toEqual({ ok: false, erreur: "La réponse attendue ne peut pas être dans le passé." });
    expect(controlerConfier({ laboratoire_id: id, reponse_attendue: JOUR }, JOUR).ok).toBe(true);
    expect(controlerConfier({ laboratoire_id: "x", reponse_attendue: JOUR }, JOUR)).toEqual({ ok: false, erreur: "Choisir le laboratoire partenaire." });
  });

  it("exige le certificat du partenaire, sauf pour une analyse impossible", () => {
    const conforme = { resultat: "conforme", conclusion: "Dosage conforme." };
    expect(controlerResultat(conforme, { partenaire: true, certificatJoint: false })).toEqual({ ok: false, erreur: "Joindre le certificat d'analyse avant de répondre." });
    expect(controlerResultat(conforme, { partenaire: true, certificatJoint: true }).ok).toBe(true);
    expect(controlerResultat(conforme, { partenaire: false, certificatJoint: false }).ok).toBe(true);
    expect(controlerResultat({ resultat: "impossible", conclusion: "Échantillon altéré." }, { partenaire: true, certificatJoint: false }).ok).toBe(true);
    expect(controlerResultat({ resultat: "autre", conclusion: "x x x" }, { partenaire: false, certificatJoint: false })).toEqual({ ok: false, erreur: "Choisir le résultat." });
  });

  it("dit l'état et le retard d'une analyse", () => {
    expect(etatAnalyse({ laboratoire_id: null, resultat: null, rendu_le: null })).toBe("a_faire");
    expect(etatAnalyse({ laboratoire_id: id, resultat: null, rendu_le: null })).toBe("confiee");
    expect(etatAnalyse({ laboratoire_id: id, resultat: "conforme", rendu_le: null })).toBe("a_valider");
    expect(etatAnalyse({ laboratoire_id: null, resultat: "non_conforme", rendu_le: new Date() })).toBe("rendue");
    expect(etatAnalyse({ laboratoire_id: null, resultat: "impossible", rendu_le: new Date() })).toBe("impossible");
    expect(reponseEnRetard({ reponse_attendue: "2027-02-28", resultat: null }, JOUR)).toBe(true);
    expect(reponseEnRetard({ reponse_attendue: "2027-02-28", resultat: "conforme" }, JOUR)).toBe(false);
    expect(reponseEnRetard({ reponse_attendue: JOUR, resultat: null }, JOUR)).toBe(false);
  });

  it("ne déclare la campagne rendue que si chaque analyse active l'est", () => {
    expect(analysesRendues([])).toBe(false);
    expect(analysesRendues([{ retire: false, etat: "rendue" }, { retire: false, etat: "confiee" }])).toBe(false);
    expect(analysesRendues([{ retire: false, etat: "rendue" }, { retire: false, etat: "impossible" }, { retire: true, etat: null }])).toBe(true);
  });

  it("pointe le portail vers la demande, sans paramètre de requête", () => {
    expect(lienAnalysePortail("LT-2027-0001")).toBe("/mon-espace/analyses/LT-2027-0001");
    expect(lienAnalysePortail("LT-2027-0001")).toMatch(/^\/[A-Za-z0-9/_.-]{1,200}$/);
  });
});
