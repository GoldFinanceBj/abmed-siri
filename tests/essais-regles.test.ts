import { describe, expect, it } from "vitest";
import { controlerDecision, natureDe, phaseDe, valeursProposees } from "@/modules/demarches/decision-regles";
import { controlerGesteEssai, gestesPossibles, numeroCas, numeroEssai } from "@/modules/demarches/essais-regles";

// Règles pures des essais cliniques, de la libération des lots et des textes
// publiés (lot 6, #6d à #6f) : gestes du registre, numéros saisis, lecture
// du formulaire du demandeur, contrôle de la décision arrêtée.

const JOUR = "2027-03-01";
const ESSAI = "4c7f1a52-2a8e-4d3f-9a43-6f8b1c2d3e4f";
const TEXTE = "9d2b6e17-5c1a-4f8e-b3d2-1a0f9e8d7c6b";

describe("registre des essais", () => {
  it("gestes possibles selon l'état", () => {
    expect(gestesPossibles("en_cours")).toEqual(["suspendre", "retirer"]);
    expect(gestesPossibles("suspendu")).toEqual(["reprendre", "retirer"]);
    expect(gestesPossibles("retire")).toEqual([]);
    expect(gestesPossibles("termine")).toEqual([]);
  });

  it("un geste est motivé, daté entre l'autorisation et aujourd'hui", () => {
    const essai = { statut: "en_cours" as const, autorise_le: "2027-01-10" };
    expect(controlerGesteEssai("suspendre", { le: "2027-02-01", motif: "Analyse de sécurité" }, essai, JOUR)).toEqual({
      ok: true,
      le: "2027-02-01",
      motif: "Analyse de sécurité",
    });
    expect(controlerGesteEssai("reprendre", { le: JOUR, motif: "Fin" }, essai, JOUR)).toMatchObject({ ok: false, erreur: expect.stringContaining("ne s'y applique pas") });
    expect(controlerGesteEssai("suspendre", { le: JOUR, motif: "  " }, essai, JOUR)).toMatchObject({ ok: false, erreur: expect.stringContaining("Motif") });
    expect(controlerGesteEssai("suspendre", { le: "2027-03-02", motif: "Analyse" }, essai, JOUR)).toMatchObject({ ok: false, erreur: expect.stringContaining("postérieure") });
    expect(controlerGesteEssai("suspendre", { le: "2027-01-09", motif: "Analyse" }, essai, JOUR)).toMatchObject({ ok: false, erreur: expect.stringContaining("précéder") });
    expect(controlerGesteEssai("suspendre", { le: "01/02/2027", motif: "Analyse" }, essai, JOUR)).toMatchObject({ ok: false, erreur: expect.stringContaining("Date d'effet") });
  });

  it("numéros saisis : cas de vigilance et essais", () => {
    expect(numeroCas("vig 2027-12")).toBe("VIG 2027-0012");
    expect(numeroCas("VIG2027-0012")).toBe("VIG 2027-0012");
    expect(numeroCas("2027-12")).toBeNull();
    expect(numeroEssai(" bj-ec-2027-1 ")).toBe("BJ-EC-2027-0001");
    expect(numeroEssai("BJ - EC - 2027 - 12345")).toBe("BJ-EC-2027-12345");
    expect(numeroEssai("BJ-AMM-2027-0001")).toBeNull();
  });
});

describe("lecture du formulaire du demandeur", () => {
  it("phase de l'essai, en chiffres romains", () => {
    expect(phaseDe("phase 3")).toBe("III");
    expect(phaseDe("II/III")).toBe("II-III");
    expect(phaseDe("Phase 1–2")).toBe("I-II");
    expect(phaseDe("IV")).toBe("IV");
    expect(phaseDe("V")).toBe("");
    expect(phaseDe("")).toBe("");
  });

  it("nature d'un texte", () => {
    expect(natureDe("Décision")).toBe("decision");
    expect(natureDe("arrêté ministériel")).toBe("arrete");
    expect(natureDe("Ligne directrice")).toBe("ligne_directrice");
    expect(natureDe("Procédure")).toBe("procedure");
    expect(natureDe("bulletin")).toBe("");
    expect(natureDe("")).toBe("");
  });

  it("valeurs proposées : l'essai nommé parmi ceux du promoteur, une date future écartée", () => {
    const essais = [
      { id: ESSAI, numero: "BJ-EC-2027-0001" },
      { id: "autre", numero: "BJ-EC-2027-0002" },
    ];
    expect(valeursProposees("rapport_final_essai", { essai: "bj-ec-2027-1", fin: "2027-02-20", resultats: "R" }, JOUR, { essais })).toEqual({
      le: JOUR,
      essai: ESSAI,
      termine_le: "2027-02-20",
      resultats: "R",
    });
    // Fin annoncée dans le futur : à saisir par l'agent ; essai inconnu parmi plusieurs : à choisir.
    expect(valeursProposees("rapport_final_essai", { essai: "BJ-EC-2027-9", fin: "2027-04-01" }, JOUR, { essais })).toMatchObject({ essai: "", termine_le: "" });
    // Un seul essai en cours chez le promoteur : il est proposé.
    expect(valeursProposees("modification_essai", { modification: "Nouveau site" }, JOUR, { essais: [essais[0]!] })).toMatchObject({ essai: ESSAI, objet: "Nouveau site" });
    expect(valeursProposees("liberation_lot", { lot: "YF-1", fabrication: "2027-01-05", peremption: "2029-01-04", doses: "5000" }, JOUR)).toEqual({
      le: JOUR,
      lot: "YF-1",
      fabrique_le: "2027-01-05",
      perime_le: "2029-01-04",
      doses: "5000",
    });
    expect(valeursProposees("texte_reglementaire", { nature: "Arrêté", resume: "Objet" }, JOUR, { precision: "Arrêté portant création du comité" })).toMatchObject({
      nature: "arrete",
      titre: "Arrêté portant création du comité",
      diffusion: "publique",
      abroge: "",
    });
  });
});

describe("contrôle de la décision arrêtée", () => {
  const essai = {
    le: JOUR,
    titre: "Essai Modèle de phase III",
    phase: "III",
    produit: "Produit Modèle",
    participants: "300",
    sites: "CHU Modèle",
  };

  it("autorisation d'essai : fin prévue après l'autorisation ; en urgence, un terme", () => {
    const r = controlerDecision("autorisation_essai", essai, JOUR);
    expect(r).toMatchObject({ ok: true, decision: { participants: 300, fin_prevue: null, titre_public: null } });
    expect(controlerDecision("autorisation_essai", { ...essai, fin_prevue: "2027-02-01" }, JOUR)).toMatchObject({ ok: false, erreurs: { fin_prevue: expect.stringContaining("précéder") } });
    expect(controlerDecision("autorisation_essai", { ...essai, participants: "0" }, JOUR)).toMatchObject({ ok: false, erreurs: { participants: expect.any(String) } });
    expect(controlerDecision("essai_urgence", essai, JOUR)).toMatchObject({ ok: false, erreurs: { fin_prevue: expect.stringContaining("Terme") } });
    expect(controlerDecision("essai_urgence", { ...essai, fin_prevue: "2027-09-30" }, JOUR)).toMatchObject({ ok: true });
  });

  it("modification et rapport final : l'essai doit être un essai en cours du promoteur", () => {
    const m = { le: JOUR, essai: ESSAI, objet: "Ajout d'un site" };
    expect(controlerDecision("modification_essai", m, JOUR)).toMatchObject({ ok: false, erreurs: { essai: expect.stringContaining("promoteur") } });
    expect(controlerDecision("modification_essai", m, JOUR, { essais: [ESSAI] })).toMatchObject({ ok: true, decision: { participants: null, sites: null } });
    const r = { le: JOUR, essai: ESSAI, termine_le: "2027-03-02", resultats: "Résultats" };
    expect(controlerDecision("rapport_final_essai", r, JOUR, { essais: [ESSAI] })).toMatchObject({ ok: false, erreurs: { termine_le: expect.any(String) } });
    expect(controlerDecision("rapport_final_essai", { ...r, termine_le: JOUR }, JOUR, { essais: [ESSAI] })).toMatchObject({ ok: true });
  });

  it("libération : pas de lot périmé, pas de fabrication future", () => {
    const l = { le: JOUR, lot: "YF-1", perime_le: "2029-01-04" };
    expect(controlerDecision("liberation_lot", l, JOUR)).toMatchObject({ ok: true, decision: { doses: null, fabrique_le: null } });
    expect(controlerDecision("liberation_lot", { ...l, perime_le: JOUR }, JOUR)).toMatchObject({ ok: false, erreurs: { perime_le: expect.stringContaining("périmé") } });
    expect(controlerDecision("liberation_lot", { ...l, fabrique_le: "2027-03-02" }, JOUR)).toMatchObject({ ok: false, erreurs: { fabrique_le: expect.any(String) } });
  });

  it("texte : signé au plus tard le jour de sa publication ; n'abroge qu'un texte en vigueur", () => {
    const t = { le: JOUR, nature: "decision", reference: "N° 2027-001", titre: "Décision Modèle", signe_le: "2027-02-25", diffusion: "publique" };
    expect(controlerDecision("texte_reglementaire", t, JOUR)).toMatchObject({ ok: true, decision: { abroge: null, domaine: null, resume: null } });
    expect(controlerDecision("texte_reglementaire", { ...t, signe_le: "2027-03-02" }, JOUR)).toMatchObject({ ok: false, erreurs: { signe_le: expect.any(String) } });
    expect(controlerDecision("texte_reglementaire", { ...t, nature: "note" }, JOUR)).toMatchObject({ ok: false, erreurs: { nature: "Choisir la nature du texte." } });
    expect(controlerDecision("texte_reglementaire", { ...t, abroge: TEXTE }, JOUR)).toMatchObject({ ok: false, erreurs: { abroge: expect.stringContaining("plus en vigueur") } });
    expect(controlerDecision("texte_reglementaire", { ...t, abroge: TEXTE }, JOUR, { textes: [TEXTE] })).toMatchObject({ ok: true, decision: { abroge: TEXTE } });
    expect(controlerDecision("texte_reglementaire", { ...t, domaine: "zz" }, JOUR)).toMatchObject({ ok: false, erreurs: { domaine: "Fonction visée inconnue." } });
  });
});
