import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  chargerCompte,
  peutControlerImport,
  peutDeciderImport,
  peutDemanderControleImport,
  peutEnregistrerImport,
  peutLireImport,
  peutProgrammerImport,
  type Compte,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { formatDate } from "@/lib/format";
import { verifierJournal } from "@/lib/journal";
import { PARAMETRE_EXEMPLE } from "@/modules/inspection/exemple";
import {
  controlerImport,
  deciderImport,
  deposerDemandeImport,
  enregistrerDemandeImport,
  escaladerImports,
  ficheImport,
  importsAProgrammer,
  inspecteursImport,
  listeImports,
  mesDemandesImport,
  programmerImport,
  verifierDecisionImport,
  type ContexteImport,
} from "@/modules/inspection/importations";
import {
  comparerImports,
  decisionProposee,
  finDeMois,
  IMPORTATION_DEFAUT,
  instantLocal,
  lireLots,
  margeLot,
  moisEntiers,
  numeroImportDeSaisie,
  preavisHeures,
  risqueImport,
  schemaDecisionImport,
  schemaDemandeImport,
  schemaDemandeImportInterne,
  schemaProgrammation,
} from "@/modules/inspection/importations-regles";
import type { Parametre } from "@/modules/inspection/regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Contrôle technique à l'importation (migration 0022, IP-POS-0002) : règles
// pures (préavis, marges de péremption, priorité par le risque, saisies), puis
// le parcours sur une base réelle — dépôt par l'importateur et saisie par un
// agent, droits, programmation par le risque, contrôle par l'inspecteur
// désigné, décision et vérification par la douane, escalade de l'échéancier,
// immuabilité et journal.

const H = 3_600_000;
const FUSEAU = "Africa/Porto-Novo";

describe("règles du contrôle à l'importation", () => {
  it("heure du pays, préavis et fin de mois", () => {
    expect(instantLocal("2026-12-10", "08:30", FUSEAU).toISOString()).toBe("2026-12-10T07:30:00.000Z");
    expect(instantLocal("2026-01-15", "12:00", "Europe/Paris").toISOString()).toBe("2026-01-15T11:00:00.000Z");
    expect(instantLocal("2026-07-15", "12:00", "Europe/Paris").toISOString()).toBe("2026-07-15T10:00:00.000Z");
    expect(preavisHeures(new Date(0), new Date(72 * H))).toBe(72);
    expect(preavisHeures(new Date(0), new Date(71.5 * H))).toBe(71);
    expect(preavisHeures(new Date(2 * H), new Date(0.5 * H))).toBe(-2);
    expect([finDeMois("2027-02"), finDeMois("2028-02"), finDeMois("2026-12")]).toEqual(["2027-02-28", "2028-02-29", "2026-12-31"]);
  });

  it("marges de péremption : mois entiers par défaut, règle générale ou part de la durée de vie", () => {
    expect([moisEntiers("2026-12-15", "2027-06-30"), moisEntiers("2026-12-31", "2027-06-30"), moisEntiers("2026-12-15", "2026-11-30")]).toEqual([6, 5, -1]);
    const r = IMPORTATION_DEFAUT;
    expect(margeLot({ peremption: "2027-06", motif: "homologue", duree_vie_mois: null }, "2026-12-15", r)).toMatchObject({ reste: 6, min: 6, ok: true });
    expect(margeLot({ peremption: "2027-05", motif: "homologue", duree_vie_mois: null }, "2026-12-15", r)).toMatchObject({ reste: 5, min: 6, ok: false });
    expect(margeLot({ peremption: "2028-12", motif: "a_homologuer", duree_vie_mois: 36 }, "2026-12-15", r)).toMatchObject({ reste: 24, min: 24, ok: true });
    expect(margeLot({ peremption: "2028-11", motif: "a_homologuer", duree_vie_mois: 36 }, "2026-12-15", r)).toMatchObject({ reste: 23, min: 24, ok: false });
    expect(margeLot({ peremption: "2027-12", motif: "a_homologuer", duree_vie_mois: 12 }, "2026-12-15", { ...r, fraction_numerateur: 1, fraction_denominateur: 2 })).toMatchObject({ min: 6, ok: true });
    expect(margeLot({ peremption: "2026-11", motif: "homologue", duree_vie_mois: null }, "2026-12-15", r).reste).toBe(-1);
  });

  it("priorité proposée par le risque, ordre de traitement et décision proposée", () => {
    const sans = { preavisRespecte: true, chaineFroid: false, lotsAHomologuer: 0, lotsHorsMarge: 0, antecedents: 0 };
    expect(risqueImport(sans)).toEqual({ niveau: "faible", raisons: [] });
    expect(risqueImport({ ...sans, chaineFroid: true })).toEqual({ niveau: "moyen", raisons: ["produits sous chaîne du froid"] });
    expect(risqueImport({ ...sans, preavisRespecte: false, lotsAHomologuer: 2 }).niveau).toBe("moyen");
    expect(risqueImport({ ...sans, antecedents: 1, chaineFroid: true })).toEqual({
      niveau: "eleve",
      raisons: ["1 consignation ou refoulement sur douze mois", "produits sous chaîne du froid"],
    });
    expect(risqueImport({ ...sans, lotsHorsMarge: 2, preavisRespecte: false }).raisons).toEqual(["2 lots sous la marge de péremption", "préavis non respecté"]);
    const l = (n: string, etat: "a_programmer" | "decide", priorite: "faible" | "moyen" | "eleve", j: number) => ({ n, etat, priorite, arrivee: new Date(j * 86_400_000) });
    const tri = [l("a", "decide", "eleve", 1), l("b", "a_programmer", "faible", 1), l("c", "a_programmer", "eleve", 9), l("d", "a_programmer", "eleve", 3)].sort(comparerImports);
    expect(tri.map((x) => x.n)).toEqual(["d", "c", "b", "a"]);
    expect(decisionProposee({ documentaire: true, physique: true, lotsNonConformes: 0, lots: 3 })).toBe("mainlevee");
    expect(decisionProposee({ documentaire: true, physique: false, lotsNonConformes: 1, lots: 3 })).toBe("consignation");
    expect(decisionProposee({ documentaire: true, physique: true, lotsNonConformes: 3, lots: 3 })).toBe("refoulement");
    expect(decisionProposee({ documentaire: false, physique: true, lotsNonConformes: 0, lots: 3 })).toBe("refoulement");
  });

  it("saisies : froid sans température, lot en double, durée de vie d'un produit à homologuer, décision motivée", () => {
    const lot = { produit: "Amoxicilline Fictive 500 mg", produit_id: "", lot: "L-001", peremption: "2028-06", motif: "homologue", duree_vie_mois: "", quantite: "1 000 boîtes" };
    const d = {
      etablissement: "00000000-0000-4000-8000-000000000001",
      autorisation_numero: "",
      provenance: "Inde",
      point_entree: "port",
      lieu_controle: "Magasin sous douane",
      arrivee_jour: "2026-12-20",
      arrivee_heure: "09:00",
      chaine_froid: "",
      temperature: "",
      observations: "",
      lots: [lot],
    };
    expect(schemaDemandeImport.parse(d)).toMatchObject({ chaine_froid: false, autorisation_numero: null, lots: [{ produit_id: null, duree_vie_mois: null }] });
    expect(schemaDemandeImport.safeParse({ ...d, chaine_froid: "on" }).success).toBe(false);
    expect(schemaDemandeImport.safeParse({ ...d, chaine_froid: "on", temperature: "2 à 8 °C" }).success).toBe(true);
    expect(schemaDemandeImport.safeParse({ ...d, lots: [lot, { ...lot, lot: "l-001" }] }).error?.issues[0]?.message).toMatch(/déclaré deux fois/);
    expect(schemaDemandeImport.safeParse({ ...d, lots: [{ ...lot, motif: "a_homologuer" }] }).error?.issues[0]?.message).toMatch(/durée de vie/);
    expect(schemaDemandeImport.safeParse({ ...d, lots: [] }).success).toBe(false);
    expect(schemaDemandeImport.safeParse({ ...d, lots: [{ ...lot, peremption: "2028-13" }] }).success).toBe(false);
    expect(schemaDemandeImportInterne.safeParse({ ...d, canal: "portail" }).success).toBe(false);
    expect(schemaDemandeImportInterne.safeParse({ ...d, canal: "courriel" }).success).toBe(true);
    expect(schemaProgrammation.safeParse({ priorite: "moyen", inspecteurs: [], controle_prevu: "2026-12-12" }).success).toBe(false);
    expect(schemaDecisionImport.safeParse({ decision: "consignation", motif: "" }).success).toBe(false);
    expect(schemaDecisionImport.parse({ decision: "mainlevee", motif: "" })).toEqual({ decision: "mainlevee", motif: null });
    expect([lireLots(""), lireLots("pas du json"), lireLots('{"a":1}'), lireLots('[{"lot":"x"}]')]).toEqual([[], [], [], [{ lot: "x" }]]);
    expect([numeroImportDeSaisie("2026-0001"), numeroImportDeSaisie("imp-2026-0012"), numeroImportDeSaisie(" IMP 2026-0042 "), numeroImportDeSaisie("2026-12")]).toEqual([
      "IMP 2026-0001",
      "IMP 2026-0012",
      "IMP 2026-0042",
      null,
    ]);
  });
});

describe.skipIf(!ESSAI_PG_URL)("contrôle à l'importation (base réelle)", () => {
  /** Jour du pays, décalé de n jours. */
  const jourDans = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: FUSEAU }).format(new Date(Date.now() + n * 86_400_000));
  /** Mois « AAAA-MM » décalé de k mois. */
  const moisDans = (jour: string, k: number) => {
    const [a, m] = jour.split("-").map(Number);
    const t = a! * 12 + (m! - 1) + k;
    return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
  };
  const JOUR = jourDans(0);
  const AN = JOUR.slice(0, 4);
  const P: Parametre = structuredClone(PARAMETRE_EXEMPLE);
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  let etab = "";
  let etab2 = "";
  let suspendu = "";
  let prodA = "";
  let prodB = "";
  const ctx = (k: string): ContexteImport => ({ sql, compte: c[k]!, jour: JOUR, fuseau: FUSEAU, adresseIp: "192.0.2.71" });
  const notifs = async (k: string) =>
    (await sql<{ type: string; titre: string; lien: string | null }[]>`select type, titre, lien from notification where compte_id = ${id[k]!} order by cree_le, titre`).map((x) => [
      x.type,
      x.titre,
      x.lien,
    ]);
  const ARRIVEE = jourDans(5);
  const lot = (x: object = {}) => ({ produit: "Amoxiessai 500", produit_id: prodA, lot: "AMX-001", peremption: moisDans(ARRIVEE, 24), motif: "homologue", duree_vie_mois: "", quantite: "6 000 boîtes", ...x });
  const brut = (x: object = {}) => ({
    etablissement: etab,
    autorisation_numero: "AIM-FICT-01",
    provenance: "Inde",
    point_entree: "port",
    lieu_controle: "Magasin sous douane, zone portuaire",
    arrivee_jour: ARRIVEE,
    arrivee_heure: "09:00",
    chaine_froid: "",
    temperature: "",
    observations: "Conteneur fictif",
    lots: [lot(), lot({ produit: "Gélules hors référentiel", produit_id: "", lot: "GHR-7" })],
    ...x,
  });

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_inspection_importations");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('inspecteur', 'Inspecteur', 'agent', 'agents'), ('directeur_inspection', 'Directeur de l''inspection', 'agent', 'agents'),
        ('lecteur', 'Lecteur de l''inspection', 'agent', 'agents'), ('homologation', 'Agent de l''homologation', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.inspecteur!}, 'inspection.inspecter'), (${r.inspecteur!}, 'inspection.importations'),
      (${r.directeur_inspection!}, 'inspection.valider'), (${r.lecteur!}, 'inspection.lire'), (${r.homologation!}, 'dossiers.ouvrir')`;
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'koffi@essai.invalid', 'Dossou', 'Koffi'), ('agents', 'awa@essai.invalid', 'Tossou', 'Awa'),
        ('agents', 'herve@essai.invalid', 'Agossou', 'Hervé'), ('agents', 'zoe@essai.invalid', 'Adjovi', 'Zoé'),
        ('agents', 'paul@essai.invalid', 'Zinsou', 'Paul'),
        ('usagers', 'imp1@essai.invalid', 'Importateur', 'Un'), ('usagers', 'imp2@essai.invalid', 'Importateur', 'Deux')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.koffi!}, ${r.inspecteur!}, '2026-01-01'), (${id.awa!}, ${r.inspecteur!}, '2026-01-01'),
      (${id.herve!}, ${r.directeur_inspection!}, '2026-01-01'), (${id.zoe!}, ${r.lecteur!}, '2026-01-01'),
      (${id.paul!}, ${r.homologation!}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;
    const etabs = await sql<{ id: string; nom: string }[]>`
      insert into etablissement (nom, categorie, commune, statut) values
        ('Grossiste Fictif du Sud', 'GROSSISTE', 'Cotonou', 'actif'), ('Dépôt Fictif du Nord', 'GROSSISTE', 'Parakou', 'actif'),
        ('Répartiteur Fictif Suspendu', 'GROSSISTE', 'Porto-Novo', 'suspendu')
      returning id, nom`;
    [etab, etab2, suspendu] = etabs.map((x) => x.id) as [string, string, string];
    const produits = await sql<{ id: string }[]>`insert into produit (nom) values ('Amoxiessai 500'), ('Ceftriaxone Modèle 1 g') returning id`;
    [prodA, prodB] = produits.map((x) => x.id) as [string, string];
    await sql`insert into autorisation (type, numero, produit_id, statut, delivree_le) values
      ('amm', 'AMM-FICT-01', ${prodA}, 'valide', '2024-01-01'), ('amm', 'AMM-FICT-02', ${prodB}, 'suspendue', '2023-01-01')`;
    await sql`insert into autorisation (type, numero, etablissement_id, statut, delivree_le) values
      ('autorisation_importation', 'AIM-FICT-01', ${etab}, 'valide', '2026-01-01'),
      ('autorisation_importation', 'AIM-FICT-02', ${etab2}, 'valide', '2026-01-01'),
      ('autorisation_importation', 'AIM-FICT-03', ${etab}, 'expiree', '2025-01-01')`;
    await sql`insert into parametre_inspection (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(P)}, now())`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("les droits : l'importateur dépose et lit ses demandes ; la direction programme et décide ; l'inspecteur désigné contrôle", () => {
    expect([peutEnregistrerImport(c.zoe!), peutEnregistrerImport(c.paul!), peutEnregistrerImport(c.imp1!)]).toEqual([true, false, false]);
    expect([peutProgrammerImport(c.herve!), peutProgrammerImport(c.koffi!)]).toEqual([true, false]);
    expect([peutControlerImport(c.koffi!, [id.koffi!]), peutControlerImport(c.koffi!, [id.awa!]), peutControlerImport(c.zoe!, [id.zoe!])]).toEqual([true, false, false]);
    expect([peutDeciderImport(c.herve!), peutDeciderImport(c.koffi!)]).toEqual([true, false]);
    expect([peutDemanderControleImport(c.imp1!), peutDemanderControleImport(c.koffi!)]).toEqual([true, false]);
    expect([peutLireImport(c.imp1!, id.imp1!), peutLireImport(c.imp2!, id.imp1!), peutLireImport(c.imp1!, null), peutLireImport(c.zoe!, null), peutLireImport(c.paul!, null)]).toEqual([
      true,
      false,
      false,
      true,
      false,
    ]);
  });

  let premiere = "";

  it("l'importateur dépose : numéro, préavis, marges, priorité, direction prévenue, journal sans observations", async () => {
    const d = await deposerDemandeImport(ctx("imp1"), brut());
    premiere = d.numero;
    expect(d.numero).toBe(`IMP ${AN}-0001`);
    expect(d.exige).toBe(72);
    expect(d.preavis).toBeGreaterThanOrEqual(4 * 24);
    const [x] = await sql<{ canal: string; demandeur_id: string; saisi_par: string | null; autorisation_id: string | null; risque_propose: string; raisons_risque: string[] }[]>`
      select canal, demandeur_id, saisi_par, autorisation_id, risque_propose, raisons_risque from controle_import where numero = ${premiere}`;
    expect(x).toMatchObject({ canal: "portail", demandeur_id: id.imp1, saisi_par: null, risque_propose: "faible", raisons_risque: [] });
    expect(x!.autorisation_id).not.toBeNull();
    const lots = await sql<{ rang: number; produit_id: string | null; marge_min_mois: number; marge_ok: boolean; conforme: boolean | null }[]>`
      select rang, produit_id, marge_min_mois, marge_ok, conforme from controle_import_lot l join controle_import c on c.id = l.controle_id where c.numero = ${premiere} order by rang`;
    expect(lots).toEqual([
      { rang: 1, produit_id: prodA, marge_min_mois: 6, marge_ok: true, conforme: null },
      { rang: 2, produit_id: null, marge_min_mois: 6, marge_ok: true, conforme: null },
    ]);
    expect(await notifs("herve")).toEqual([["importation", `Contrôle à l'importation ${premiere} : arrivée le ${formatDate(ARRIVEE)}`, `/inspection/importations/${AN}-0001`]]);
    expect(await notifs("koffi")).toEqual([]);
    const [ev] = await sql<{ compte_id: string; details: Record<string, unknown> }[]>`select compte_id, details from evenement where entite = 'importation' and entite_id = ${premiere}`;
    expect(ev).toMatchObject({ compte_id: id.imp1, details: { operation: "depot", canal: "portail", lots: 2, priorite_proposee: "faible" } });
    expect(JSON.stringify(ev!.details)).not.toMatch(/Conteneur/);
  });

  it("refuse ce qui ne tient pas : mauvais espace, établissement suspendu, autorisation d'un autre, arrivée trop lointaine", async () => {
    await expect(deposerDemandeImport(ctx("koffi"), brut())).rejects.toBeInstanceOf(Introuvable);
    await expect(enregistrerDemandeImport(ctx("imp1"), brut({ canal: "courriel" }))).rejects.toBeInstanceOf(Introuvable);
    await expect(enregistrerDemandeImport(ctx("paul"), brut({ canal: "courriel" }))).rejects.toBeInstanceOf(Introuvable);
    await expect(deposerDemandeImport(ctx("imp1"), brut({ etablissement: suspendu, autorisation_numero: "" }))).rejects.toThrow(/suspendu/);
    await expect(deposerDemandeImport(ctx("imp1"), brut({ autorisation_numero: "AIM-FICT-02" }))).rejects.toThrow(/n'est pas délivrée/);
    await expect(deposerDemandeImport(ctx("imp1"), brut({ arrivee_jour: jourDans(400) }))).rejects.toThrow(/plus d'un an/);
    await expect(deposerDemandeImport(ctx("imp1"), brut({ arrivee_jour: jourDans(-40) }))).rejects.toThrow(/plus d'un mois/);
    await expect(deposerDemandeImport(ctx("imp1"), brut({ chaine_froid: "on" }))).rejects.toBeInstanceOf(ErreurMetier);
    expect(await importsAProgrammer(sql)).toBe(1);
  });

  let seconde = "";

  it("un agent enregistre une demande reçue par courriel : préavis court, autorisation expirée, AMM suspendue, lot hors marge → priorité élevée", async () => {
    const d = await enregistrerDemandeImport(
      ctx("zoe"),
      brut({
        canal: "courriel",
        autorisation_numero: "aim-fict-03",
        arrivee_jour: jourDans(1),
        chaine_froid: "on",
        temperature: "2 à 8 °C",
        lots: [
          lot({ produit: "Ceftriaxone Modèle 1 g", produit_id: prodB, lot: "CEF-1", peremption: moisDans(jourDans(1), 24) }),
          lot({ produit: "Vaccin fictif", produit_id: "", lot: "VF-1", motif: "a_homologuer", duree_vie_mois: "36", peremption: moisDans(jourDans(1), 30) }),
          lot({ lot: "AMX-002", peremption: moisDans(jourDans(1), 3) }),
        ],
      }),
    );
    seconde = d.numero;
    expect(seconde).toBe(`IMP ${AN}-0002`);
    expect(d.preavis).toBeLessThan(72);
    const [x] = await sql<{ canal: string; saisi_par: string; risque_propose: string; raisons_risque: string[] }[]>`
      select canal, saisi_par, risque_propose, raisons_risque from controle_import where numero = ${seconde}`;
    expect(x).toEqual({
      canal: "courriel",
      saisi_par: id.zoe,
      risque_propose: "eleve",
      raisons_risque: [
        "autorisation d'importation non valable",
        "1 lot d'un produit sans AMM valable",
        "1 lot sous la marge de péremption",
        "produits sous chaîne du froid",
        "produits à homologuer",
        "préavis non respecté",
      ],
    });
    const lots = await sql<{ marge_min_mois: number; marge_ok: boolean }[]>`
      select marge_min_mois, marge_ok from controle_import_lot l join controle_import c on c.id = l.controle_id where c.numero = ${seconde} order by rang`;
    expect(lots).toEqual([
      { marge_min_mois: 6, marge_ok: true },
      { marge_min_mois: 24, marge_ok: true },
      { marge_min_mois: 6, marge_ok: false },
    ]);
    expect((await notifs("herve")).at(-1)).toEqual([
      "importation_retard",
      `Contrôle à l'importation ${seconde} : arrivée le ${formatDate(jourDans(1))}, préavis de ${d.preavis} h (72 h exigées)`,
      `/inspection/importations/${AN}-0002`,
    ]);
  });

  it("la liste par le risque et les fiches : l'inspection lit tout ; l'importateur, sa demande sans les notes ; ailleurs, rien", async () => {
    const l = await listeImports(sql, c.zoe!, false);
    expect(l.map((x) => [x.numero, x.priorite, x.prioriteConfirmee, x.etat, x.horsMarge])).toEqual([
      [seconde, "eleve", false, "a_programmer", 1],
      [premiere, "faible", false, "a_programmer", 0],
    ]);
    const f = await ficheImport(sql, c.zoe!, `${AN}-0002`);
    expect(f.raisons.length).toBe(6);
    expect(f.lotsDetail.map((x) => x.amm?.statut ?? null)).toEqual(["suspendue", null, "valide"]);
    expect(f.lotsDetail[0]!.amm).toEqual({ numero: "AMM-FICT-02", statut: "suspendue", expireLe: null });
    expect(f.historique.map((x) => x.operation)).toEqual(["depot"]);
    const g = await ficheImport(sql, c.imp1!, `IMP ${AN}-0001`);
    expect(g).toMatchObject({ numero: premiere, raisons: [], designes: [], historique: [], demandeur: "Un Importateur" });
    await expect(ficheImport(sql, c.imp2!, `${AN}-0001`)).rejects.toBeInstanceOf(Introuvable);
    await expect(ficheImport(sql, c.imp1!, `${AN}-0002`)).rejects.toBeInstanceOf(Introuvable);
    await expect(ficheImport(sql, c.paul!, `${AN}-0001`)).rejects.toBeInstanceOf(Introuvable);
    await expect(ficheImport(sql, c.zoe!, "n'importe quoi")).rejects.toBeInstanceOf(Introuvable);
    await expect(listeImports(sql, c.paul!, false)).rejects.toBeInstanceOf(Introuvable);
    expect((await mesDemandesImport(sql, c.imp1!)).map((x) => x.numero)).toEqual([premiere]);
    expect(await mesDemandesImport(sql, c.imp2!)).toEqual([]);
    expect(await mesDemandesImport(sql, c.koffi!)).toEqual([]);
    expect((await inspecteursImport(sql, JOUR)).map((x) => x.nom)).toEqual(["Koffi Dossou", "Awa Tossou"]);
  });

  it("la direction programme par le risque : inspecteurs habilités, date après la demande ; inspecteurs et importateur prévenus", async () => {
    const p = { priorite: "moyen", inspecteurs: [id.koffi!], controle_prevu: jourDans(4) };
    await expect(programmerImport(ctx("koffi"), `${AN}-0001`, p)).rejects.toBeInstanceOf(Introuvable);
    await expect(programmerImport(ctx("herve"), `${AN}-0001`, { ...p, inspecteurs: [] })).rejects.toThrow(/Désignez/);
    await expect(programmerImport(ctx("herve"), `${AN}-0001`, { ...p, inspecteurs: [id.zoe!] })).rejects.toThrow(/habilités/);
    await expect(programmerImport(ctx("herve"), `${AN}-0001`, { ...p, controle_prevu: jourDans(-3) })).rejects.toThrow(/précéder/);
    await programmerImport(ctx("herve"), `${AN}-0001`, p);
    const quand = formatDate(jourDans(4));
    expect(await notifs("koffi")).toEqual([["importation", `Contrôle à l'importation ${premiere} le ${quand} : vous êtes désigné`, `/inspection/importations/${AN}-0001`]]);
    expect(await notifs("imp1")).toEqual([["importation", `Contrôle ${premiere} programmé le ${quand}`, `/mon-espace/importations/${AN}-0001`]]);
    // Reprogrammé à deux : seule la nouvelle désignée est prévenue.
    await programmerImport(ctx("herve"), `${AN}-0001`, { ...p, inspecteurs: [id.koffi!, id.awa!] });
    expect((await notifs("koffi")).length).toBe(1);
    expect((await notifs("awa")).map((x) => x[1])).toEqual([`Contrôle à l'importation ${premiere} le ${quand} : vous êtes désigné`]);
    const f = await ficheImport(sql, c.zoe!, `${AN}-0001`);
    expect(f).toMatchObject({ etat: "programme", priorite: "moyen", prioriteConfirmee: true, inspecteurs: ["Koffi Dossou", "Awa Tossou"], controlePrevu: jourDans(4) });
    expect(await importsAProgrammer(sql)).toBe(1);
  });

  let code = "";

  it("l'inspecteur désigné contrôle ; la direction décide une consignation ; la douane vérifie le code", async () => {
    const f = await ficheImport(sql, c.koffi!, `${AN}-0001`);
    const [l1, l2] = f.lotsDetail.map((x) => x.id) as [string, string];
    const k = { documentaire: "conforme", physique: "non_conforme", lots_non_conformes: [l2], constats: "Étiquetage du lot GHR-7 non conforme ; reste conforme." };
    await expect(controlerImport(ctx("zoe"), `${AN}-0001`, k)).rejects.toThrow(/inspecteur désigné/);
    await expect(controlerImport(ctx("koffi"), `${AN}-0002`, k)).rejects.toThrow(/pas encore programmé/);
    await expect(controlerImport(ctx("koffi"), `${AN}-0001`, { ...k, lots_non_conformes: [crypto.randomUUID()] })).rejects.toThrow(/n'appartient pas/);
    await expect(deciderImport(ctx("herve"), `${AN}-0001`, { decision: "mainlevee" })).rejects.toThrow(/pas encore inscrit/);
    await controlerImport(ctx("koffi"), `${AN}-0001`, k);
    await expect(controlerImport(ctx("awa"), `${AN}-0001`, k)).rejects.toThrow(/déjà inscrit/);
    await expect(programmerImport(ctx("herve"), `${AN}-0001`, { priorite: "eleve", inspecteurs: [id.awa!], controle_prevu: jourDans(4) })).rejects.toThrow(/ne change plus/);
    const lots = await sql<{ id: string; conforme: boolean }[]>`select id, conforme from controle_import_lot where id in ${sql([l1, l2])} order by rang`;
    expect(lots).toEqual([
      { id: l1, conforme: true },
      { id: l2, conforme: false },
    ]);
    expect((await notifs("herve")).at(-1)).toEqual(["importation", `Contrôle ${premiere} effectué : décision à prendre`, `/inspection/importations/${AN}-0001`]);

    await expect(deciderImport(ctx("koffi"), `${AN}-0001`, { decision: "consignation", motif: "x" })).rejects.toBeInstanceOf(Introuvable);
    await expect(deciderImport(ctx("herve"), `${AN}-0001`, { decision: "mainlevee" })).rejects.toThrow(/consignez ou refoulez/);
    await expect(deciderImport(ctx("herve"), `${AN}-0001`, { decision: "consignation", motif: "" })).rejects.toThrow(/se motive/);
    code = (await deciderImport(ctx("herve"), `${AN}-0001`, { decision: "consignation", motif: "Lot GHR-7 consigné jusqu'à réétiquetage." })).code;
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    await expect(deciderImport(ctx("herve"), `${AN}-0001`, { decision: "refoulement", motif: "Autre" })).rejects.toThrow(/déjà rendue/);
    expect((await notifs("imp1")).at(-1)).toEqual(["decision", `Décision sur votre importation ${premiere}`, `/mon-espace/importations/${AN}-0001`]);
    expect((await notifs("awa")).at(-1)?.[1]).toBe(`Décision rendue sur ${premiere}`);
    expect(await verifierDecisionImport(sql, code)).toMatchObject({
      numero: premiere,
      importateur: "Grossiste Fictif du Sud",
      decision: "consignation",
      lots: 2,
      consignes: [{ produit: "Gélules hors référentiel", lot: "GHR-7" }],
    });
    expect(await verifierDecisionImport(sql, "ABCD-EFGH-JKMN")).toBeNull();
    // L'importateur lit la décision et son code, pas les constats ni les noms.
    const g = await ficheImport(sql, c.imp1!, `${AN}-0001`);
    expect(g).toMatchObject({ etat: "decide", decision: "consignation", decisionRendue: { code, par: "" }, controle: { constats: "", par: "" } });
    const h = await ficheImport(sql, c.zoe!, `${AN}-0001`);
    expect(h.historique.map((x) => x.operation)).toEqual(["depot", "programmation", "programmation", "controle", "decision"]);
  });

  it("refoulement d'un envoi non conforme ; mainlevée d'un envoi conforme, qu'on ne peut consigner ; antécédents comptés", async () => {
    await programmerImport(ctx("herve"), `${AN}-0002`, { priorite: "eleve", inspecteurs: [id.awa!], controle_prevu: jourDans(1) });
    await controlerImport(ctx("awa"), `${AN}-0002`, { documentaire: "non_conforme", physique: "conforme", lots_non_conformes: [], constats: "Autorisation d'importation expirée." });
    expect((await ficheImport(sql, c.zoe!, `${AN}-0002`)).lotsDetail.map((x) => x.conforme)).toEqual([true, true, false]);
    await deciderImport(ctx("herve"), `${AN}-0002`, { decision: "refoulement", motif: "Autorisation d'importation expirée." });

    const d = await deposerDemandeImport(ctx("imp2"), brut({ lots: [lot({ lot: "AMX-777" })] }));
    expect(d.numero).toBe(`IMP ${AN}-0003`);
    const [x] = await sql<{ risque_propose: string; raisons_risque: string[] }[]>`select risque_propose, raisons_risque from controle_import where numero = ${d.numero}`;
    expect(x).toEqual({ risque_propose: "moyen", raisons_risque: ["2 consignations ou refoulements sur douze mois"] });
    await programmerImport(ctx("herve"), `${AN}-0003`, { priorite: "moyen", inspecteurs: [id.koffi!], controle_prevu: jourDans(5) });
    await controlerImport(ctx("koffi"), `${AN}-0003`, { documentaire: "conforme", physique: "conforme", constats: "Conforme." });
    await expect(deciderImport(ctx("herve"), `${AN}-0003`, { decision: "consignation", motif: "Pourquoi pas" })).rejects.toThrow(/rien à consigner/);
    const m = await deciderImport(ctx("herve"), `${AN}-0003`, { decision: "mainlevee", motif: "ignoré" });
    expect(await verifierDecisionImport(sql, m.code)).toMatchObject({ decision: "mainlevee", lots: 1, consignes: [] });
    const [y] = await sql<{ motif_decision: string | null }[]>`select motif_decision from controle_import where numero = ${d.numero}`;
    expect(y!.motif_decision).toBeNull();
    expect((await listeImports(sql, c.zoe!, true)).map((z) => z.etat)).toEqual(["decide", "decide", "decide"]);
    expect(await listeImports(sql, c.zoe!, false)).toEqual([]);
  });

  it("l'échéancier prévient la direction d'une arrivée passée sans contrôle programmé, une fois", async () => {
    const d = await enregistrerDemandeImport(ctx("zoe"), brut({ canal: "sur_place", arrivee_jour: jourDans(-2), lots: [lot({ lot: "AMX-900" })] }));
    expect(d.preavis).toBeLessThan(0);
    expect(await escaladerImports(sql, JOUR)).toBe(1);
    expect(await escaladerImports(sql, JOUR)).toBe(0);
    expect((await notifs("herve")).at(-1)).toEqual([
      "importation_retard",
      `Contrôle à l'importation ${d.numero} : les produits sont arrivés, contrôle non programmé`,
      `/inspection/importations/${d.numero.slice(4)}`,
    ]);
    const [ev] = await sql<{ details: { operation: string } }[]>`select details from evenement where action = 'escalade' and entite_id = ${d.numero}`;
    expect(ev!.details.operation).toBe("escalade_programmation");
    await expect(sql`update controle_import set escalade_le = now() where numero = ${d.numero}`).rejects.toThrow(/déjà inscrite/);
  });

  it("immuabilité : la demande ne change pas, chaque geste s'inscrit une fois, rien ne s'efface", async () => {
    await expect(sql`update controle_import set provenance = 'Chine' where numero = ${premiere}`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`update controle_import set decision = 'mainlevee' where numero = ${premiere}`).rejects.toThrow(/déjà rendue/);
    await expect(sql`update controle_import set constats = 'Autres' where numero = ${premiere}`).rejects.toThrow(/déjà inscrit/);
    await expect(sql`update controle_import set priorite = 'faible' where numero = ${premiere}`).rejects.toThrow(/ne change plus/);
    await expect(sql`delete from controle_import where numero = ${premiere}`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`truncate controle_import cascade`).rejects.toThrow(/ne s'effacent pas/);
    const [l] = await sql<{ id: string; controle_id: string }[]>`
      select l.id, l.controle_id from controle_import_lot l join controle_import c on c.id = l.controle_id where c.numero = ${premiere} and l.rang = 1`;
    await expect(sql`update controle_import_lot set quantite = '1 boîte' where id = ${l!.id}`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`update controle_import_lot set conforme = false where id = ${l!.id}`).rejects.toThrow(/déjà inscrit/);
    await expect(sql`delete from controle_import_lot where id = ${l!.id}`).rejects.toThrow(/ne s'efface pas/);
    await expect(
      sql`insert into controle_import_lot (controle_id, rang, produit, lot, peremption, motif, quantite, marge_reste_mois, marge_min_mois, marge_ok)
          values (${l!.controle_id}, 9, 'Ajout tardif', 'X-1', '2030-01-01', 'homologue', '1', 30, 6, true)`,
    ).rejects.toThrow(/avec la demande/);
    await expect(sql`delete from controle_import_inspecteur where controle_id = ${l!.controle_id}`).rejects.toThrow(/ne changent plus/);
    await expect(sql`update controle_import_inspecteur set ordre = ordre + 10 where controle_id = ${l!.controle_id}`).rejects.toThrow(/ne se modifie pas/);
  });

  it("le journal reste intègre", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
