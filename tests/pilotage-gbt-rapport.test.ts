// Preuves GBT, indicateurs de l'offre (§ 6) et rapports : règles pures, sur
// un petit jeu de contrôle dont chaque valeur attendue est calculée à la main.
import { describe, expect, it } from "vitest";
import { CODES_GBT, FONCTIONS_GBT, indicateursGbt, preuvesProduites, type Constat } from "@/modules/pilotage/gbt-regles";
import { indicateursOffre, type Releve } from "@/modules/pilotage/indicateurs";
import { periode, periodeParDefaut, type Mesure, type Passage, type Trajet } from "@/modules/pilotage/regles";
import { preuvesHtml, rapportHtml, type ContenuRapport } from "@/modules/pilotage/rapport-html";

const feries = new Set(["2026-11-02"]);
const ctx = { jour: "2026-12-10", maintenant: Date.parse("2026-12-10T10:00:00Z"), feries };

const constat = (x: Partial<Constat> = {}): Constat => ({
  annee: 2026,
  procedures: { publiees: 4, fonctions: ["rs", "ri"] },
  decisions: 10,
  journal: { evenements: 100, anomalies: 0 },
  publics: { amm: 5, alertes: 1, etablissements: 2 },
  confiance: { voies: ["Confiance réglementaire"], accordees: 1, moyen: 30, normal: 90 },
  pieces: { pieces: 3, versions: 4, infectees: 0, enAttente: 0 },
  fonctions: [...FONCTIONS_GBT],
  referentiels: { produits: 9, etablissements: 7 },
  interfaces: { ouverts: 1, appels: 3 },
  suivi: { fonctions: [...FONCTIONS_GBT], rapports: 2 },
  versees: { "SR03.04": 1 },
  ...x,
});
const tout = { circuits: true, journal: true, interfaces: true, transfert: true };
const rien = { circuits: false, journal: false, interfaces: false, transfert: false };
const par = (l: ReturnType<typeof indicateursGbt>) => Object.fromEntries(l.map((g) => [g.code, g]));

describe("preuves GBT", () => {
  it("six indicateurs, tous prêts quand rien ne manque", () => {
    const l = indicateursGbt(constat(), tout);
    expect(l.map((g) => g.code)).toEqual(CODES_GBT);
    expect(l.every((g) => g.pret && g.manque.length === 0)).toBe(true);
    expect(preuvesProduites(l)).toEqual({ prets: 6, total: 6 });
  });

  it("SR03.04 attend la procédure signée versée par l'agence", () => {
    const g = par(indicateursGbt(constat({ versees: {} }), tout))["SR03.04"]!;
    expect(g.pret).toBe(false);
    expect(g.manque).toEqual(["Procédure écrite de la voie de confiance à verser (signée)."]);
    expect(g.preuves.map((p) => p.titre)).toContain("Délai moyen : 30 j ouvrés, contre 90 j");
  });

  it("SR02.02 exige des décisions dans l'année ; une anomalie du journal bloque SR02.02 et SR05.07", () => {
    const sans = par(indicateursGbt(constat({ decisions: 0 }), tout));
    expect(sans["SR02.02"]!.pret).toBe(false);
    const casse = par(indicateursGbt(constat({ journal: { evenements: 100, anomalies: 2 } }), tout));
    expect(casse["SR02.02"]!.pret).toBe(false);
    expect(casse["SR05.07"]!.pret).toBe(false);
    expect(casse["SR05.07"]!.manque[0]).toContain("2 anomalies");
  });

  it("SR09.08 et PERF disent ce qui manque, dans l'ordre de l'OMS", () => {
    const l = par(indicateursGbt(constat({ fonctions: ["rs", "ri", "vl"], suivi: { fonctions: ["rs"], rapports: 0 } }), tout));
    expect(l["SR09.08"]!.manque[0]).toMatch(/^Pas encore dans SIRI : Système national de réglementation, Licences/);
    expect(l["PERF"]!.manque).toHaveLength(2);
    expect(l["PERF"]!.manque[1]).toContain("Aucun rapport de pilotage");
  });

  it("un lien n'est montré qu'à qui peut l'ouvrir", () => {
    const liens = indicateursGbt(constat(), rien).flatMap((g) => g.preuves.map((p) => p.lien).filter(Boolean));
    expect(liens.some((l) => /parametrage|administration/.test(l!))).toBe(false);
    expect(liens).toContain("/etablissements");
  });
});

describe("périodes des rapports", () => {
  it("le dernier mois ou trimestre terminé", () => {
    expect(periodeParDefaut("mensuel", "2026-12-10")).toBe("mois:2026-11");
    expect(periodeParDefaut("mensuel", "2027-01-05")).toBe("mois:2026-12");
    expect(periodeParDefaut("trimestriel", "2026-12-10")).toBe("trimestre:2026-3");
    expect(periodeParDefaut("trimestriel", "2027-02-01")).toBe("trimestre:2026-4");
  });

  it("un trimestre donné, jamais à venir", () => {
    const p = periode("trimestre:2026-3", "2026-12-10");
    expect(p).toMatchObject({ code: "trimestre:2026-3", libelle: "T3 2026", du: "2026-07-01", au: "2026-10-01", vs: "T2 2026", prec: { du: "2026-04-01", au: "2026-07-01" } });
    expect(periode("trimestre:2027-1", "2026-12-10").code).toBe("12m");
    expect(periode("trimestre:2026-5", "2026-12-10").code).toBe("12m");
  });
});

const pas = (x: Partial<Passage> & Pick<Passage, "etape" | "entree">): Passage => ({
  libelle: x.etape, famille: "abm", service: "Homologation", agent: null, sortie: null, echeance: null, limite: null, sortieLe: null, ...x,
});
const traj = (x: Partial<Trajet> & Pick<Trajet, "id" | "depot" | "passages">): Trajet => ({
  numero: x.id, lien: null, fonction: "rs", procedure: "amm", procedureLibelle: "AMM", objet: "Produit", voie: null, fin: null, issue: null, cible: null, ...x,
});

describe("indicateurs de l'offre", () => {
  // Novembre 2026 (férié le 02/11).
  const nov = { du: "2026-11-01", au: "2026-12-01" };
  // A : déposé le 02/11, recevable le 05/11 (3 j ouvrés : 03, 04, 05), puis 10 j d'agence, 5 j chez le demandeur : clos le 26/11.
  const A = traj({
    id: "A",
    depot: "2026-11-02",
    fin: "2026-11-26",
    issue: "AMM accordée",
    cible: 20,
    passages: [
      pas({ etape: "recevabilite", entree: "2026-11-02", sortie: "2026-11-05" }),
      pas({ etape: "questions", entree: "2026-11-05", sortie: "2026-11-12", famille: "dem" }),
      pas({ etape: "evaluation", entree: "2026-11-12", sortie: "2026-11-26" }),
    ],
  });
  // B : rejeté en novembre, sans délai global : compte pour la recevabilité, pas pour le délai d'instruction.
  const B = traj({ id: "B", depot: "2026-10-20", fin: "2026-11-10", issue: "Rejet", passages: [pas({ etape: "recevabilite", entree: "2026-10-20", sortie: "2026-11-10" })] });
  const releve: Releve = {
    actes: { realises: 4, inscrits: 4 },
    rapports: 2,
    programme: { annee: 2026, prevues: 8, realisees: 6 },
    suites: [{ fin: "2026-11-02", envoi: "2026-11-09" }, { fin: "2026-11-20", envoi: "2026-11-18" }],
    vigilance: { recus: 3, evalues: [{ recu: "2026-11-03", evalue: "2026-11-06" }] },
    agents: { total: 10, actifs: 7 },
    depassements: { total: 4, signales: 3 },
    parametrage: 2,
    gbt: { prets: 4, total: 6 },
  };
  const l = Object.fromEntries(indicateursOffre(releve, [A, B], nov, ctx).map((x) => [x.n, x]));

  it("numéros de l'offre, dans l'ordre", () => {
    expect(Object.keys(l).map(Number)).toEqual([17, 18, 19, 20, 22, 26, 27, 28, 29, 30, 31, 33, 35, 39]);
  });

  it("délais d'homologation : recevabilité, instruction, dans les délais", () => {
    // Recevabilités prononcées en novembre : A 3 j, B 15 j (21/10 → 10/11 : 15 j ouvrés) → 9 j.
    expect(l[28]!.valeur).toBe("9 j ouvrés");
    // A : agence 3 + 10 = 13 j ; moins la recevabilité 3 j → 10 j. B est un rejet.
    expect(l[26]!.valeur).toBe("10 j ouvrés");
    expect(l[27]!.valeur).toBe("100 %");
    expect(l[19]!.valeur).toBe("1");
  });

  it("taux et alertes sous la cible", () => {
    expect(l[17]).toMatchObject({ valeur: "100 %", alerte: false });
    expect(l[22]).toMatchObject({ valeur: "70 %", alerte: true });
    expect(l[29]!.valeur).toBe("75 %");
    expect(l[33]).toMatchObject({ valeur: "75 %", alerte: true });
    expect(l[39]).toMatchObject({ valeur: "67 %", alerte: true });
  });

  it("suites d'inspection et vigilance : une lettre partie avant la fin prévue compte zéro jour", () => {
    // 02/11 → 09/11 : 5 j ouvrés ; 20/11 → 18/11 : 0 → moyenne 3 (2,5 arrondi).
    expect(l[30]!.valeur).toBe("3 j ouvrés");
    expect(l[31]!.valeur).toBe("3 j ouvrés");
  });

  it("sans donnée : un tiret, jamais une division par zéro", () => {
    const vide = Object.fromEntries(
      indicateursOffre({ ...releve, actes: { realises: 0, inscrits: 0 }, agents: { total: 0, actifs: 0 }, programme: { annee: 2026, prevues: null, realisees: 0 }, suites: [], depassements: { total: 0, signales: 0 } }, [], nov, ctx).map((x) => [x.n, x]),
    );
    expect([vide[17]!.valeur, vide[22]!.valeur, vide[26]!.valeur, vide[29]!.valeur, vide[30]!.valeur, vide[33]!.valeur]).toEqual(["—", "—", "—", "—", "—", "—"]);
    expect(vide[29]!.detail).toContain("Pas de programme 2026 validé");
  });
});

const mesure = (x: Partial<Mesure> = {}): Mesure => ({
  unite: "d", entres: 3, entresP: 1, sortis: 2, sortisP: 1, delais: 50, delaisP: 100, cours: 1, retard: 1, moyen: 12, moyenP: 10, cible: 20,
  familles: { abm: 10, ins: 2, sig: 0, dem: 3 }, ...x,
});
const contenu = (x: Partial<ContenuRapport> = {}): ContenuRapport => ({
  nature: "mensuel",
  pays: { nom: "Bénin", agence: "ABMed", nomAgence: "Agence Béninoise du Médicament et des autres produits de santé" },
  produitLe: "10/12/2026 à 08:00",
  auteur: "Ada Essai",
  per: { libelle: "Novembre 2026", vs: "octobre 2026", du: "2026-11-01", au: "2026-12-01" },
  enCours: false,
  m: mesure(),
  ecarts: { entres: 200, sortis: 100, delais: -50 },
  fonctions: [{ titre: "Homologation", mesure: mesure(), procedures: [{ titre: "AMM <exemple>", mesure: mesure() }, { titre: "Variation", mesure: mesure() }] }, { titre: "Essais cliniques", mesure: null, procedures: [] }],
  indicateurs: [],
  gbt: [{ code: "SR03.04", question: "Confiance ?", pret: false, manque: ["Procédure à verser."] }],
  retards: [{ numero: "HOM-2026-00012", procedure: "AMM", etape: "Évaluation", jours: 4 }],
  retardsTotal: 1,
  ...x,
});

describe("rapports PDF (HTML)", () => {
  it("le rapport mensuel nomme les dossiers en retard et échappe le texte", () => {
    const { html, titre, pied } = rapportHtml(contenu());
    expect(titre).toBe("Rapport mensuel de pilotage · Novembre 2026");
    expect(html).toContain("HOM-2026-00012");
    expect(html).toContain("AMM &lt;exemple&gt;");
    expect(html).not.toContain("AMM <exemple>");
    expect(html).toContain("par Ada Essai");
    expect(html).toContain("+200 % vs octobre 2026");
    expect(pied).toContain('class="pageNumber"');
  });

  it("le rapport de la tutelle ne nomme ni agent ni dossier", () => {
    const { html, titre } = rapportHtml(contenu({ nature: "trimestriel", auteur: null, retards: null, retardsTotal: 3 }));
    expect(titre).toBe("Rapport trimestriel de la tutelle · Novembre 2026");
    expect(html).not.toContain("HOM-2026");
    expect(html).not.toContain("Ada Essai");
    expect(html).toContain("3 dossiers en retard à ce jour.");
  });

  it("le dossier de preuves liste les pièces avec leur empreinte", () => {
    const { html, titre } = preuvesHtml({
      pays: contenu().pays,
      produitLe: "10/12/2026 à 08:00",
      auteur: "Ada Essai",
      annee: 2026,
      indicateurs: [
        {
          code: "SR03.04", intitule: "Procédures écrites", question: "Confiance ?", pret: true, attendue: "Procédure signée",
          preuves: [{ titre: "Voie paramétrée", sous: "Décision de référence" }], manque: [],
          pieces: [{ libelle: "Procédure signée", version: 1, nom: "proc.pdf", deposeeLe: "10/12/2026 à 07:04", par: "Ada Essai", sha256: "ab".repeat(32) }],
        },
      ],
    });
    expect(titre).toBe("Preuves GBT SR03.04 · 2026");
    expect(html).toContain("ab".repeat(32));
    expect(html).toContain("Prêt");
  });
});
