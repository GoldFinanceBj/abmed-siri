import { describe, expect, it } from "vitest";
import { ajouterJoursOuvres, joursOuvresEntre, retrancherJoursOuvres, estOuvre } from "@/modules/circuits/jours-ouvres";
import { actionsManuelles, controlerDefinition, planifier } from "@/modules/circuits/definition";
import { CIRCUIT_ESSAI, CIRCUIT_MISSION_ESSAI } from "@/tests/donnees-essai";

// Fériés fictifs : le calendrier réel est paramétré par l'agence.
const FERIES = new Set(["2027-01-01", "2027-01-10", "2027-04-05"]);

describe("jours ouvrés", () => {
  it("compte du lendemain, saute week-ends et fériés", () => {
    // Vendredi 08/01/2027 + 1 jour ouvré → lundi 11/01 (le 10 est un dimanche férié).
    expect(ajouterJoursOuvres("2027-01-08", 1, FERIES)).toBe("2027-01-11");
    // Jeudi 31/12/2026 + 1 → lundi 04/01/2027 (01/01 férié, puis week-end).
    expect(ajouterJoursOuvres("2026-12-31", 1, FERIES)).toBe("2027-01-04");
    expect(ajouterJoursOuvres("2027-01-04", 5, FERIES)).toBe("2027-01-11");
    // Délai nul : le jour même s'il est ouvré, sinon le suivant.
    expect(ajouterJoursOuvres("2027-01-09", 0, FERIES)).toBe("2027-01-11");
  });

  it("mesure les jours ouvrés entre deux dates, dans les deux sens", () => {
    expect(joursOuvresEntre("2027-01-04", "2027-01-11", FERIES)).toBe(5);
    expect(joursOuvresEntre("2027-01-11", "2027-01-04", FERIES)).toBe(-5);
    expect(joursOuvresEntre("2027-04-02", "2027-04-06", FERIES)).toBe(1); // lundi de Pâques fictif
  });

  it("retranche des jours ouvrés (relances avant échéance)", () => {
    expect(retrancherJoursOuvres("2027-01-11", 1, FERIES)).toBe("2027-01-08");
    expect(estOuvre("2027-01-01", FERIES)).toBe(false);
  });

  it("refuse une date mal formée", () => {
    expect(() => ajouterJoursOuvres("2027-02-30", 1, FERIES)).toThrow();
    expect(() => ajouterJoursOuvres("01/02/2027", 1, FERIES)).toThrow();
  });
});

describe("définition d'un circuit", () => {
  it("accepte un circuit cohérent", () => {
    const r = controlerDefinition(CIRCUIT_ESSAI);
    expect(r.ok).toBe(true);
  });

  it("refuse un graphe incohérent, en disant pourquoi", () => {
    const r = controlerDefinition({
      ...CIRCUIT_ESSAI,
      etapes: [...CIRCUIT_ESSAI.etapes, { code: "orpheline", libelle: "Orpheline", acteur: "agence", role: "evaluateur" }],
      transitions: [...CIRCUIT_ESSAI.transitions, { de: "accorde", vers: "decision", action: "revenir", libelle: "Revenir" }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.erreurs.join("\n")).toMatch(/orpheline.*jamais atteinte/);
      expect(r.erreurs.join("\n")).toMatch(/étape finale n'a pas de suite/);
    }
  });

  it("une suite qui avance d'elle-même : ni motif obligatoire, ni document, un seul déclencheur par étape", () => {
    const r = controlerDefinition({
      ...CIRCUIT_ESSAI,
      transitions: CIRCUIT_ESSAI.transitions.map((t, i) =>
        i === 0 ? { ...t, declencheur: "visites_closes", motif: "obligatoire", documents: ["lettre"] } : t.de === CIRCUIT_ESSAI.transitions[0]!.de ? { ...t, declencheur: "visites_closes" } : t,
      ),
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      const e = r.erreurs.join("\n");
      expect(e).toMatch(/franchie d'elle-même, elle ne peut pas exiger de motif/);
      expect(e).toMatch(/ne produit pas de document/);
      expect(e).toMatch(/« recevabilite » : deux suites suivent le même déclencheur/);
    }
    const manuelles = actionsManuelles({ ...CIRCUIT_MISSION_ESSAI, transitions: [...CIRCUIT_MISSION_ESSAI.transitions, { de: "cloture", vers: "close", action: "forcer", libelle: "Clore sans attendre", motif: "obligatoire", documents: [] }] }, "cloture");
    expect(manuelles.map((t) => t.action)).toEqual(["forcer"]);
  });

  it("refuse une étape d'agence sans rôle et une boucle sans issue", () => {
    const r = controlerDefinition({
      initiale: "aa",
      etapes: [
        { code: "aa", libelle: "Étape A", acteur: "agence" },
        { code: "bb", libelle: "Étape B", acteur: "agence", role: "x1" },
        { code: "fin", libelle: "Fin", acteur: "systeme", finale: true },
      ],
      transitions: [
        { de: "aa", vers: "bb", action: "aller", libelle: "Aller" },
        { de: "bb", vers: "aa", action: "revenir", libelle: "Revenir" },
      ],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.erreurs.join("\n")).toMatch(/« aa » : indiquer le rôle/);
      expect(r.erreurs.join("\n")).toMatch(/aucune issue ne mène à une fin/);
      expect(r.erreurs.join("\n")).toMatch(/fin.*jamais atteinte/);
    }
  });

  it("planifie échéance, relances, dépassement et escalade en jours ouvrés", () => {
    const e = CIRCUIT_ESSAI.etapes[0]!;
    // Entrée lundi 04/01/2027 ; 5 jours ouvrés → lundi 11/01 (le 10 est férié mais dimanche).
    const p = planifier(e, "2027-01-04", FERIES);
    expect(p.echeance).toBe("2027-01-11");
    expect(p.taches).toEqual([
      { type: "relance", du_le: "2027-01-07", destinataire_role: "evaluateur" },
      { type: "depassement", du_le: "2027-01-12", destinataire_role: "evaluateur" },
      { type: "escalade", du_le: "2027-01-13", destinataire_role: "chef_service" },
    ]);
    // Étape du demandeur : délai calendaire, pas de destinataire de rôle.
    const c = planifier(CIRCUIT_ESSAI.etapes[1]!, "2027-01-04", FERIES);
    expect(c.echeance).toBe("2027-02-03");
    expect(c.taches).toEqual([{ type: "depassement", du_le: "2027-02-04", destinataire_role: null }]);
  });
});
