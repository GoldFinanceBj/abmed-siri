// Pilotage : règles pures, sur un petit jeu de contrôle dont chaque valeur
// attendue est calculée à la main (jours ouvrés, un férié le 02/11/2026).
import { describe, expect, it } from "vitest";
import {
  FILTRES_VIDES,
  choisir,
  dossierTenu,
  ecart,
  grouper,
  lireFiltres,
  mesurer,
  passagesCas,
  periode,
  retards,
  serie,
  temps,
  type Passage,
  type Trajet,
} from "@/modules/pilotage/regles";

const feries = new Set(["2026-11-02"]);
const JOUR = "2026-12-10";
const MAINTENANT = Date.parse("2026-12-10T10:00:00Z");
const ctx = { jour: JOUR, maintenant: MAINTENANT, feries };
const fin = (j: string) => Date.parse(`${j}T23:00:00Z`); // fin du jour à Porto-Novo (UTC+1)
const midi = (j: string) => Date.parse(`${j}T11:00:00Z`);

const p = (x: Partial<Passage> & Pick<Passage, "etape" | "entree">): Passage => ({
  libelle: x.etape,
  famille: "abm",
  service: "Service des homologations",
  agent: null,
  sortie: null,
  echeance: null,
  limite: x.echeance ? fin(x.echeance) : null,
  sortieLe: x.sortie ? midi(x.sortie) : null,
  ...x,
});
const t = (x: Partial<Trajet> & Pick<Trajet, "id" | "depot" | "passages">): Trajet => ({
  numero: x.id,
  lien: null,
  fonction: "rs",
  procedure: "amm",
  procedureLibelle: "AMM",
  objet: "Produit",
  voie: null,
  fin: null,
  issue: null,
  cible: 20,
  ...x,
});

// A : clos dans les délais (agence 19 + 1 = 20 j pour 20), avec 5 j chez le demandeur.
const A = t({
  id: "A",
  depot: "2026-10-01",
  fin: "2026-11-06",
  issue: "clos",
  passages: [
    p({ etape: "recevabilite", entree: "2026-10-01", sortie: "2026-10-08", echeance: "2026-10-09", agent: "M. Adjovi" }),
    p({ etape: "complement", entree: "2026-10-08", sortie: "2026-10-15", famille: "dem", service: "Demandeur" }),
    p({ etape: "evaluation", entree: "2026-10-15", sortie: "2026-11-05", agent: "G. Kiki" }),
    p({ etape: "signature", entree: "2026-11-05", sortie: "2026-11-06", famille: "sig", service: "Direction générale", agent: "D. Général" }),
  ],
});
// B : clos hors délai (30 j pour 20), recevabilité sortie après l'échéance.
const B = t({
  id: "B",
  depot: "2026-09-01",
  fin: "2026-10-13",
  issue: "clos",
  passages: [
    p({ etape: "recevabilite", entree: "2026-09-01", sortie: "2026-09-15", echeance: "2026-09-08", agent: "S. Hounsa" }),
    p({ etape: "evaluation", entree: "2026-09-15", sortie: "2026-10-13", agent: "G. Kiki" }),
  ],
});
// C : en cours, évaluation attendue le 04/12, en retard de 4 j ouvrés.
const C = t({
  id: "C",
  depot: "2026-11-16",
  passages: [
    p({ etape: "recevabilite", entree: "2026-11-16", sortie: "2026-11-20", echeance: "2026-11-23", agent: "M. Adjovi" }),
    p({ etape: "evaluation", entree: "2026-11-20", echeance: "2026-12-04", agent: "S. Hounsa" }),
  ],
});
// D : cas de vigilance à trier avant le 02/12 à 10 h, toujours à trier (6 j de retard).
const D = t({
  id: "D",
  depot: "2026-12-01",
  fonction: "vl",
  procedure: "cas-vigilance",
  cible: null,
  passages: [p({ etape: "tri", entree: "2026-12-01", echeance: "2026-12-02", limite: Date.parse("2026-12-02T09:00:00Z"), service: "Service des vigilances" })],
});
const TOUS = [A, B, C, D];
const per = periode("12m", JOUR);

describe("pilotage : périodes", () => {
  it("lit les périodes proposées et refuse l'inconnu", () => {
    expect(per).toMatchObject({ du: "2026-01-01", au: "2026-12-11", prec: { du: "2025-01-01", au: "2026-01-01" }, parMois: true });
    expect(periode("annee:2026", JOUR)).toMatchObject({ du: "2026-01-01", au: "2027-01-01", vs: "2025" });
    expect(periode("mois:2026-11", JOUR)).toMatchObject({ libelle: "Novembre 2026", du: "2026-11-01", au: "2026-12-01", prec: { du: "2026-10-01" }, vs: "octobre 2026", parMois: false });
    expect(periode("trimestre", JOUR)).toMatchObject({ libelle: "T4 2026", du: "2026-10-01", au: "2027-01-01", prec: { du: "2026-07-01", au: "2026-10-01" } });
    expect(periode("30j", JOUR)).toMatchObject({ du: "2026-11-11", au: "2026-12-11", prec: { du: "2026-10-12" } });
    expect(periode("mois:2027-01", JOUR).code).toBe("12m");
    expect(periode("annee:2031", JOUR).code).toBe("12m");
    expect(periode("n'importe quoi", JOUR).code).toBe("12m");
  });

  it("lit les filtres de l'adresse, sans agent pour la tutelle", () => {
    expect(lireFiltres({ fn: "rs", pr: "amm", et: "x", ag: "M. Adjovi" })).toMatchObject({ per: "12m", fn: "rs", pr: "amm", et: "x", ag: "M. Adjovi" });
    expect(lireFiltres({ pr: "amm", et: "x" })).toMatchObject({ pr: "", et: "" });
    expect(lireFiltres({ fn: "rs", ag: "M. Adjovi" }, true).ag).toBe("");
  });
});

describe("pilotage : mesures sur le jeu de contrôle", () => {
  it("compte le temps par famille et juge le délai", () => {
    expect(temps(A, JOUR, feries)).toEqual({ abm: 19, ins: 0, sig: 1, dem: 5, agence: 20 });
    expect(temps(B, JOUR, feries).agence).toBe(30);
    expect(dossierTenu(A, JOUR, feries)).toBe(true);
    expect(dossierTenu(B, JOUR, feries)).toBe(false);
    expect(temps(C, JOUR, feries).agence).toBe(18);
  });

  it("mesure les dossiers : reçus, clos, délais, en cours, en retard", () => {
    const m = mesurer(TOUS, FILTRES_VIDES, per, ctx);
    expect(m).toMatchObject({ unite: "d", entres: 4, entresP: 0, sortis: 2, sortisP: 0, delais: 50, cours: 2, retard: 2, moyen: 25, cible: 20 });
    expect(m.familles).toEqual({ abm: 24.5, ins: 0, sig: 0.5, dem: 2.5 });
    const rs = { ...FILTRES_VIDES, fn: "rs" };
    expect(mesurer(choisir(TOUS, rs), rs, per, ctx)).toMatchObject({ entres: 3, sortis: 2, cours: 1, retard: 1 });
  });

  it("mesure une étape : entrées, sorties, part dans les délais, cible", () => {
    const f = { ...FILTRES_VIDES, fn: "rs", pr: "amm", et: "recevabilite" };
    const m = mesurer(choisir(TOUS, f), f, per, ctx);
    expect(m).toMatchObject({ unite: "p", entres: 3, sortis: 3, delais: 67, moyen: 6, cible: 5, cours: 0, retard: 0 });
  });

  it("regroupe par personne (sans la signature) et par service", () => {
    const ag = grouper(TOUS, FILTRES_VIDES, "ag", per, ctx);
    expect(ag.map((g) => [g.cle, g.sortis, g.temps, g.delais, g.attente, g.retard])).toEqual([
      ["G. Kiki", 2, 34, null, 0, 0],
      ["M. Adjovi", 2, 9, 100, 0, 0],
      ["S. Hounsa", 1, 10, 0, 1, 1],
    ]);
    const svc = grouper(TOUS, FILTRES_VIDES, "svc", per, ctx);
    expect(svc.map((g) => [g.cle, g.sortis, g.attente])).toEqual([
      ["Service des homologations", 5, 1],
      ["Demandeur", 1, 0],
      ["Direction générale", 1, 0],
      ["Service des vigilances", 0, 1],
    ]);
  });

  it("liste ce qui est en retard maintenant, le plus en retard d'abord", () => {
    expect(retards(TOUS, FILTRES_VIDES, ctx).map((r) => [r.trajet.id, r.passage?.etape, r.jours, r.surLeTotal])).toEqual([
      ["D", "tri", 6, false],
      ["C", "evaluation", 4, false],
    ]);
  });

  it("trace reçus et clos mois par mois", () => {
    const s = serie(TOUS, FILTRES_VIDES, per);
    expect(s).toHaveLength(12);
    expect(s[0]).toMatchObject({ libelle: "jan", annee: 2026, cle: "mois:2026-01" });
    expect(s.map((b) => [b.entres, b.sortis]).slice(8)).toEqual([
      [1, 0],
      [1, 1],
      [1, 1],
      [1, 0],
    ]);
  });

  it("compare à la période précédente", () => {
    expect(ecart(12, 10)).toBe(20);
    expect(ecart(70, 75, true)).toBe(-5);
    expect(ecart(3, 0)).toBeNull();
  });
});

describe("pilotage : cas de vigilance rejoué depuis ses gestes", () => {
  it("tri, complément (horloge arrêtée), reprise du tri, évaluation", () => {
    const g = (nature: string, jour: string, par: string | null, details: Record<string, unknown> = {}) => ({ nature, le: midi(jour), jour, par, details });
    const ps = passagesCas(
      { recu: midi("2026-12-01"), recuJour: "2026-12-01", trierAvant: Date.parse("2026-12-02T09:00:00Z"), trierAvantJour: "2026-12-02", evaluerAvant: fin("2026-12-21"), evaluerAvantJour: "2026-12-21" },
      [
        g("recu", "2026-12-01", null),
        g("complement_demande", "2026-12-02", "t1"),
        g("complement_recu", "2026-12-04", null),
        g("tri", "2026-12-07", "t1", { decision: "valide" }),
        g("designation", "2026-12-07", "t1", { evaluateur: "e1" }),
        g("cloture", "2026-12-09", "e1"),
      ],
      (c) => (c ? { agent: c === "t1" ? "Trieur" : "Évaluatrice", service: "Service des vigilances" } : { agent: null, service: "" }),
    );
    expect(ps.map((x) => [x.etape, x.famille, x.entree, x.sortie, x.agent])).toEqual([
      ["tri", "abm", "2026-12-01", "2026-12-02", "Trieur"],
      ["complement", "dem", "2026-12-02", "2026-12-04", null],
      ["tri", "abm", "2026-12-04", "2026-12-07", "Trieur"],
      ["evaluation", "abm", "2026-12-07", "2026-12-09", "Évaluatrice"],
    ]);
    expect(ps[0]!.sortieLe! > ps[0]!.limite!).toBe(true);
  });
});
