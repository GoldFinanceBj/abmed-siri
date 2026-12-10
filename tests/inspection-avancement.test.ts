import { describe, expect, it } from "vitest";
import { declencheursAtteints, stade, type EtatEtablissement } from "@/modules/inspection/avancement";
import { declencheursDe } from "@/modules/circuits/declencheurs";

const rien: EtatEtablissement = { ouverte: false, close: false, preliminaire: false, rapport: null, planAttendu: false, plan: null };
const e = (x: Partial<EtatEtablissement>): EtatEtablissement => ({ ...rien, ...x });

describe("avancement d'une mission", () => {
  it("le stade d'un établissement suit le travail, un stade atteint valant pour les précédents", () => {
    expect(stade(rien)).toBe(0);
    expect(stade(e({ ouverte: true }))).toBe(1);
    expect(stade(e({ ouverte: true, close: true }))).toBe(2);
    // Mission documentaire : pas de relevé, le rapport ouvert vaut visite close.
    expect(stade(e({ rapport: "redaction" }))).toBe(2);
    expect(stade(e({ rapport: "redaction", preliminaire: true }))).toBe(3);
    expect(stade(e({ rapport: "soumis" }))).toBe(4);
    expect(stade(e({ rapport: "approuve", preliminaire: true }))).toBe(4);
    expect(stade(e({ rapport: "diffuse", planAttendu: true, plan: "attente" }))).toBe(5);
    expect(stade(e({ rapport: "diffuse", planAttendu: true, plan: "complement" }))).toBe(5);
    expect(stade(e({ rapport: "diffuse", planAttendu: true, plan: "evaluation" }))).toBe(6);
    expect(stade(e({ rapport: "diffuse", planAttendu: true, plan: "accepte" }))).toBe(7);
    // Aucun écart n'appelle d'action : rien à attendre une fois le rapport diffusé.
    expect(stade(e({ rapport: "diffuse", planAttendu: false, plan: "attente" }))).toBe(7);
    expect(stade(e({ rapport: "diffuse", planAttendu: true, plan: "cloture" }))).toBe(8);
  });

  it("le premier relevé suffit à partir ; le reste attend chaque établissement", () => {
    const visite = e({ ouverte: true, close: true });
    expect([...declencheursAtteints([])]).toEqual([]);
    expect([...declencheursAtteints([e({ ouverte: true }), rien])]).toEqual(["releve_commence"]);
    expect([...declencheursAtteints([visite, rien])]).toEqual(["releve_commence"]);
    expect([...declencheursAtteints([visite, visite])]).toEqual(["releve_commence", "visites_closes"]);
    const soumis = e({ rapport: "soumis" });
    expect([...declencheursAtteints([soumis, e({ rapport: "redaction", preliminaire: true })])].sort()).toEqual(["preliminaires_remis", "releve_commence", "visites_closes"]);
    const diffuseSansPlan = e({ rapport: "diffuse" });
    expect([...declencheursAtteints([diffuseSansPlan, diffuseSansPlan])]).toEqual(
      expect.arrayContaining(["rapports_conclus", "rapports_diffuses", "plans_recus", "plans_acceptes"]),
    );
    expect(declencheursAtteints([diffuseSansPlan]).has("inspections_closes")).toBe(false);
  });

  it("une information complémentaire demandée à un établissement fait reprendre le plan", () => {
    const a = declencheursAtteints([e({ rapport: "diffuse", planAttendu: true, plan: "complement" }), e({ rapport: "diffuse", planAttendu: true, plan: "accepte" })]);
    expect(a.has("complement_demande")).toBe(true);
    expect(a.has("plans_recus")).toBe(false);
  });

  it("chaque déclencheur de l'inspection est connu de la fonction, avec un libellé", () => {
    const codes = declencheursDe("ri").map((x) => x.code);
    const tous = declencheursAtteints([e({ rapport: "diffuse", planAttendu: true, plan: "cloture" })]);
    for (const c of tous) expect(codes).toContain(c);
    expect(codes).toContain("complement_demande");
    expect(declencheursDe("rs").map((x) => x.code)).toEqual([
      "demande_deposee",
      "dossier_complet",
      "questions_envoyees",
      "rejet_passages",
      "reponse_deposee",
      "rendez_vous_pris",
      "echantillons_conformes",
      "echantillons_refuses",
      "recevable",
      "experts_affectes",
      "evaluations_rendues",
      "avis_favorable",
      "avis_reserve",
      "avis_ajourne",
      "avis_defavorable",
      "reponse_avis_deposee",
      "acte_prepare",
      "acte_renvoye",
      "acte_signe",
      "acte_publie",
    ]);
  });
});
