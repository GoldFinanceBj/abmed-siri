import { describe, expect, it } from "vitest";
import {
  ajouterMinutesOuvrees,
  appreciationSus,
  cleEtablissement,
  cleOrga,
  doublonsProbables,
  dureeOuvree,
  echeances,
  gabarit,
  libelleDelai,
  libelleGabarit,
  lireMesure,
  minutesDuDelai,
  minutesOuvreesEntre,
  moisPrecedent,
  partDansSiri,
  partSaisieUnique,
  REGLAGE_SUPPORT_DEFAUT,
  schemaReglageSupport,
  scoreSus,
  suiviDemande,
  trancheSus,
} from "@/modules/support/regles";

// Règles pures du support et des usages : heures ouvrées, échéances,
// suivi, score SUS, gabarit des écrans comptés, adoption, saisie unique.

const R = REGLAGE_SUPPORT_DEFAUT;
const F = "Africa/Porto-Novo";
const SANS = new Set<string>();
// Heure de Porto-Novo (UTC+1) → instant.
const pn = (jour: string, hhmm: string) => new Date(`${jour}T${hhmm}:00+01:00`);

describe("heures ouvrées", () => {
  it("convertit un délai en minutes ouvrées et le libelle", () => {
    expect(minutesDuDelai({ valeur: 4, unite: "heures" }, R)).toBe(240);
    expect(minutesDuDelai({ valeur: 2, unite: "jours" }, R)).toBe(2 * 540);
    expect(libelleDelai({ valeur: 4, unite: "heures" })).toBe("4 h ouvrées");
    expect(libelleDelai({ valeur: 1, unite: "jours" })).toBe("1 j ouvré");
    expect(libelleDelai(null)).toBe("sans engagement");
  });

  it("reporte au lundi ce qui dépasse le vendredi soir, et saute un jour férié", () => {
    // Vendredi 11/12/2026 à 16 h + 4 h ouvrées : 1 h le vendredi, 3 h le lundi.
    expect(ajouterMinutesOuvrees(pn("2026-12-11", "16:00"), 240, R, SANS, F)).toEqual(pn("2026-12-14", "11:00"));
    expect(ajouterMinutesOuvrees(pn("2026-12-11", "16:00"), 240, R, new Set(["2026-12-14"]), F)).toEqual(pn("2026-12-15", "11:00"));
  });

  it("commence à l'ouverture une demande écrite avant, ou le week-end", () => {
    expect(ajouterMinutesOuvrees(pn("2026-12-10", "06:30"), 240, R, SANS, F)).toEqual(pn("2026-12-10", "12:00"));
    expect(ajouterMinutesOuvrees(pn("2026-12-12", "10:00"), 60, R, SANS, F)).toEqual(pn("2026-12-14", "09:00"));
    expect(ajouterMinutesOuvrees(pn("2026-12-10", "20:00"), 540, R, SANS, F)).toEqual(pn("2026-12-11", "17:00"));
  });

  it("compte les minutes ouvrées entre deux instants", () => {
    expect(minutesOuvreesEntre(pn("2026-12-11", "16:00"), pn("2026-12-14", "11:00"), R, SANS, F)).toBe(240);
    expect(minutesOuvreesEntre(pn("2026-12-12", "09:00"), pn("2026-12-13", "18:00"), R, SANS, F)).toBe(0);
    expect(minutesOuvreesEntre(pn("2026-12-14", "11:00"), pn("2026-12-11", "16:00"), R, SANS, F)).toBe(0);
  });

  it("dit une durée ouvrée en clair", () => {
    expect(dureeOuvree(0, R)).toBe("moins d'une minute");
    expect(dureeOuvree(45, R)).toBe("45 min");
    expect(dureeOuvree(70, R)).toBe("1 h 10");
    expect(dureeOuvree(120, R)).toBe("2 h");
    expect(dureeOuvree(540 * 2 + 180, R)).toBe("2 j 3 h");
  });

  it("refuse une journée ouvrée de moins d'une heure", () => {
    const r = schemaReglageSupport.safeParse({ ...R, horaires: { debut: "08:00", fin: "08:30" } });
    expect(r.success).toBe(false);
    expect(schemaReglageSupport.safeParse(R).success).toBe(true);
  });
});

describe("échéances et suivi d'une demande", () => {
  it("fixe prise en charge et résolution, sans résolution garantie après la garantie", () => {
    const e = echeances(pn("2026-12-10", "15:00"), "bloquant", R, SANS, F);
    expect(e.prise).toEqual(pn("2026-12-11", "10:00"));
    expect(e.resolution).toEqual(pn("2026-12-11", "15:00"));
    const mineur = echeances(pn("2026-12-10", "15:00"), "mineur", R, SANS, F);
    expect(mineur.resolution).toBeNull();
    const apres = echeances(pn("2027-05-03", "09:00"), "bloquant", R, SANS, F);
    expect(apres.prise).not.toBeNull();
    expect(apres.resolution).toBeNull();
  });

  it("lit l'état d'une demande au regard de ses échéances", () => {
    const cree = pn("2026-12-10", "09:00");
    const { prise, resolution } = echeances(cree, "majeur", R, SANS, F);
    const base = { cree_le: cree, pris_le: null, resolue_le: null, echeance_prise: prise, echeance_resolution: resolution };
    expect(suiviDemande({ ...base, statut: "nouvelle" }, pn("2026-12-10", "10:00"), R, SANS, F)).toEqual({ texte: "Nouvelle · reste 1 j 8 h", niveau: "neutre" });
    expect(suiviDemande({ ...base, statut: "nouvelle" }, pn("2026-12-14", "10:00"), R, SANS, F)).toEqual({ texte: "Prise en charge en retard de 1 h", niveau: "crit" });
    const resolue = { ...base, statut: "resolue" as const, pris_le: pn("2026-12-10", "09:30"), resolue_le: pn("2026-12-10", "10:10") };
    expect(suiviDemande(resolue, pn("2026-12-11", "10:00"), R, SANS, F)).toEqual({ texte: "Résolue en 1 h 10", niveau: "fait" });
  });
});

describe("satisfaction (SUS)", () => {
  it("calcule le score de dix notes", () => {
    expect(scoreSus([5, 1, 5, 1, 5, 1, 5, 1, 5, 1])).toBe(100);
    expect(scoreSus([1, 5, 1, 5, 1, 5, 1, 5, 1, 5])).toBe(0);
    expect(scoreSus([3, 3, 3, 3, 3, 3, 3, 3, 3, 3])).toBe(50);
    expect(scoreSus([4, 2, 4, 2, 5, 1, 4, 2, 4, 3])).toBe(77.5);
    expect(() => scoreSus([5, 5, 5])).toThrow();
    expect(() => scoreSus([6, 1, 5, 1, 5, 1, 5, 1, 5, 1])).toThrow();
  });

  it("range le score en tranche et en appréciation", () => {
    expect(trancheSus(100)).toBe(9);
    expect(trancheSus(77.5)).toBe(7);
    expect(trancheSus(0)).toBe(0);
    expect(appreciationSus(77.5)).toBe("bon");
    expect(appreciationSus(68)).toBe("correct");
    expect(appreciationSus(90)).toBe("excellent");
  });
});

describe("mesure d'audience", () => {
  it("ne garde que le gabarit d'un chemin connu", () => {
    expect(gabarit("/inspection/missions/MI-2026-0004")).toBe("/inspection/missions/:n");
    expect(gabarit("/dossiers/0f8c3a2e-1b4d-4c6e-9a7f-2d5b8e1c4a90/pieces")).toBe("/dossiers/:id/pieces");
    expect(gabarit("/support/SUP-0001?fait=envoyee#x")).toBe("/support/:n");
    expect(gabarit("/referentiels/produits?id=abc")).toBe("/referentiels/produits");
    expect(gabarit("/vigilance/cas/Jean%20Dupont")).toBe("/vigilance/cas/:n");
    expect(gabarit("/mon-espace/a/b/c/d/e")).toBe("/mon-espace/a/b/c");
    expect(gabarit("/api/v1/produits")).toBeNull();
    expect(gabarit("https://ailleurs.example/aujourdhui")).toBeNull();
    expect(gabarit("/")).toBeNull();
  });

  it("met un nom sur un gabarit", () => {
    expect(libelleGabarit("/inspection/missions/:n")).toBe("Inspection › missions › une fiche");
    expect(libelleGabarit("/mon-espace/support")).toBe("Mon espace › support");
  });

  it("lit la mesure envoyée par le navigateur sans la croire", () => {
    expect(lireMesure({ chemin: "/aujourdhui", duree: 812.4 })).toEqual({ chemin: "/aujourdhui", duree: 812 });
    expect(lireMesure({ chemin: "/aujourdhui", duree: -5 })).toEqual({ chemin: "/aujourdhui", duree: null });
    expect(lireMesure({ chemin: "/aujourdhui", duree: "vite" })).toEqual({ chemin: "/aujourdhui", duree: null });
    expect(lireMesure({ duree: 3 })).toBeNull();
    expect(lireMesure(null)).toBeNull();
  });
});

describe("adoption", () => {
  it("calcule la part tenue dans SIRI d'un mois", () => {
    expect(partDansSiri({ mois: "2026-11-01", siri: 9, horsSiri: 1 }, null)).toBe(0.9);
    expect(partDansSiri({ mois: "2026-11-01", siri: 9, horsSiri: null }, null)).toBeNull();
    // Après la fin du papier, rien ne se tient hors SIRI.
    expect(partDansSiri({ mois: "2027-04-01", siri: 12, horsSiri: null }, "2027-03-31")).toBe(1);
    expect(partDansSiri({ mois: "2027-03-01", siri: 12, horsSiri: null }, "2027-03-31")).toBeNull();
    expect(partDansSiri({ mois: "2026-11-01", siri: 0, horsSiri: 0 }, null)).toBeNull();
  });

  it("recule de mois en mois", () => {
    expect(moisPrecedent("2026-12-01")).toBe("2026-11-01");
    expect(moisPrecedent("2027-01-01", 2)).toBe("2026-11-01");
    expect(moisPrecedent("2026-12-01", -1)).toBe("2027-01-01");
  });
});

describe("saisie unique", () => {
  it("regroupe les fiches de même clé et compte les doubles saisies", () => {
    const fiches = [
      { id: "1", libelle: "Laboratoires Fictifs SA", cle: cleOrga("Laboratoires Fictifs SA") },
      { id: "2", libelle: "LABORATOIRES FICTIFS S.A.", cle: cleOrga("LABORATOIRES FICTIFS S.A.") },
      { id: "3", libelle: "Autre Labo", cle: cleOrga("Autre Labo") },
      { id: "4", libelle: "Pharmacie du Port", cle: cleEtablissement("Pharmacie du Port", "Cotonou") },
      { id: "5", libelle: "Pharmacie du Port", cle: cleEtablissement("PHARMACIE DU PORT", "Porto-Novo") },
    ];
    const g = doublonsProbables(fiches);
    expect(g).toHaveLength(1);
    expect(g[0]!.fiches.map((f) => f.id)).toEqual(["1", "2"]);
    expect(partSaisieUnique(5, g)).toBe(0.8);
    expect(partSaisieUnique(0, [])).toBeNull();
  });
});
