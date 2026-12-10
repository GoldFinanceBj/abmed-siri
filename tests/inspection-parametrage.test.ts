import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "@/lib/base";
import { verifierJournal } from "@/lib/journal";
import { PARAMETRE_EXEMPLE } from "@/modules/inspection/exemple";
import {
  abandonnerBrouillon,
  controlerBrouillon,
  enregistrerBrouillon,
  etatParametrage,
  ouvrirBrouillon,
  parametreEnVigueur,
  publierBrouillon,
} from "@/modules/inspection/parametrage";
import {
  ajouterMois,
  codeDeLibelle,
  compter,
  conclusionCalculee,
  controlerParametre,
  delaiDe,
  delaiEnClair,
  enClair,
  graviteProposee,
  facteursRisque,
  noteRisque,
  reinspectionDue,
  rubriquesModifiees,
  type Parametre,
} from "@/modules/inspection/regles";
import type { Auteur } from "@/modules/referentiels/saisie";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Réglages de l'inspection : rien n'est tranché dans le code. Les seuils, la
// liste des conclusions, l'arbre de gravité et les délais se règlent ; la
// version publiée ne change plus.

const copie = (): Parametre => structuredClone(PARAMETRE_EXEMPLE);

describe("règles de l'inspection", () => {
  it("l'exemple est valide", () => {
    const r = controlerParametre(PARAMETRE_EXEMPLE);
    expect(r.ok ? [] : r.erreurs).toEqual([]);
  });

  it("calcule la conclusion selon les seuils réglés", () => {
    const p = PARAMETRE_EXEMPLE;
    expect(conclusionCalculee(p, { critiques: 0, majeurs: 0, mineurs: 4 })).toBe("conforme");
    expect(conclusionCalculee(p, { critiques: 0, majeurs: 2, mineurs: 0 })).toBe("conforme_suivi");
    expect(conclusionCalculee(p, { critiques: 1, majeurs: 0, mineurs: 0 })).toBe("non_conforme");
    expect(conclusionCalculee(p, { critiques: 0, majeurs: 6, mineurs: 0 })).toBe("non_conforme");
    expect(enClair(p)).toEqual(["Non conforme dès 1 critique ou 6 majeurs", "Conforme avec suivi dès 1 majeur", "Conforme sinon"]);
    // Un autre réglage, une autre conclusion : rien n'est écrit en dur.
    const q = copie();
    q.seuils[0]!.majeurs = 3;
    q.conclusions.push({ code: "reserve", libelle: "Conforme avec réserves", niveau: "warn", suite: null });
    q.seuils.push({ conclusion: "reserve", critiques: null, majeurs: null, mineurs: 5 });
    expect(conclusionCalculee(q, { critiques: 0, majeurs: 3, mineurs: 0 })).toBe("non_conforme");
    expect(conclusionCalculee(q, { critiques: 0, majeurs: 0, mineurs: 5 })).toBe("reserve");
  });

  it("propose une gravité d'après l'arbre : questions, combinaisons, cumuls", () => {
    const a = PARAMETRE_EXEMPLE.arbre;
    expect(graviteProposee(a, [])).toBe("mineur");
    expect(graviteProposee(a, ["deja_releve"])).toBe("mineur");
    expect(graviteProposee(a, ["exigence"])).toBe("majeur");
    expect(graviteProposee(a, ["deja_releve", "connu"])).toBe("majeur");
    expect(graviteProposee(a, ["immediat"])).toBe("critique");
    expect(graviteProposee(a, ["falsification"])).toBe("critique");
    expect(graviteProposee(a, ["nuire", "delivre"])).toBe("critique");
    // Arbre séquentiel (R03) : le premier « oui » classe selon son étape.
    const seq = copie().arbre;
    seq.combinaisons = [];
    seq.cumuls = [];
    seq.etapes[0]!.questions.forEach((q) => (q.gravite = "critique"));
    seq.etapes[1]!.questions.forEach((q) => (q.gravite = "majeur"));
    seq.etapes[2]!.questions.forEach((q) => (q.gravite = null));
    expect(graviteProposee(seq, ["nuire"])).toBe("critique");
    expect(graviteProposee(seq, ["repete"])).toBe("majeur");
    expect(graviteProposee(seq, ["integrite", "tracabilite"])).toBe("mineur");
  });

  it("module les délais selon la gravité, et selon le type s'il est réglé", () => {
    const p = copie();
    expect(delaiDe(p, "preliminaire", "ROUTINE", true)).toEqual({ valeur: 72, unite: "heures" });
    expect(delaiDe(p, "rapport", "ROUTINE", false)).toEqual({ valeur: 30, unite: "jours" });
    p.delais.push({ document: "rapport", type: "INOPINEE", critique: { valeur: 5, unite: "jours_ouvres" }, autre: { valeur: 10, unite: "jours_ouvres" } });
    expect(delaiDe(p, "rapport", "INOPINEE", true)).toEqual({ valeur: 5, unite: "jours_ouvres" });
    expect(delaiDe(p, "rapport", "ROUTINE", true)).toEqual({ valeur: 15, unite: "jours" });
    expect(delaiEnClair({ valeur: 72, unite: "heures" })).toBe("72 h");
    expect(delaiEnClair({ valeur: 1, unite: "jours_ouvres" })).toBe("1 jour ouvré");
    expect(delaiEnClair({ valeur: 10, unite: "jours_ouvres" })).toBe("10 jours ouvrés");
  });

  it("calcule la note de risque et la réinspection due", () => {
    const p = copie();
    expect(noteRisque(p, "eleve")).toBe(4.1);
    p.risque.poids_critique = 1;
    p.risque.poids_majeur = 0.25;
    expect(noteRisque(p, "moyen", compter(["critique", "majeur", "majeur", "mineur"]))).toBe(4.3);
    // Le détail du calcul : un facteur par terme, rien pour un poids nul ou sans écart.
    expect(facteursRisque(p, "moyen", compter(["critique", "majeur", "majeur", "mineur"]))).toEqual({
      note: 4.3,
      facteurs: [
        { libelle: "Niveau de risque moyen", points: 2.8 },
        { libelle: "1 écart critique × 1", points: 1 },
        { libelle: "2 écarts majeurs × 0,25", points: 0.5 },
      ],
    });
    p.risque.poids_critique = 0;
    expect(facteursRisque(p, "faible", { critiques: 3, majeurs: 0 })).toEqual({ note: 1.4, facteurs: [{ libelle: "Niveau de risque faible", points: 1.4 }] });
    expect(facteursRisque(p, "eleve", null).note).toBe(4.1);
    expect(reinspectionDue(p, "eleve", "2026-11-18")).toBe("2027-11-18");
    expect(reinspectionDue(p, "moyen", "2026-12-31")).toBe("2028-12-31");
    expect(ajouterMois("2027-01-31", 1)).toBe("2027-02-28");
  });

  it("refuse un réglage incohérent, avec une phrase qui dit quoi corriger", () => {
    const p = copie();
    p.seuils.push({ conclusion: "inconnue", critiques: null, majeurs: null, mineurs: null });
    p.delais = p.delais.filter((d) => d.document !== "cloture");
    p.arbre.combinaisons.push({ questions: ["nuire", "absente"], gravite: "majeur" });
    p.grilles.OFFICINE!.points.push({ ...p.grilles.OFFICINE!.points[0]! });
    p.equipe = { min: 4, max: 2, bloquant: false };
    const r = controlerParametre(p);
    expect(r.ok).toBe(false);
    expect(r.ok ? [] : r.erreurs).toEqual([
      "Seuil 3 : conclusion « inconnue » inconnue.",
      "Seuil 3 : indiquer au moins un nombre d'écarts.",
      "Combinaison 2 : question « absente » inconnue.",
      "Grille OFFICINE : point « pharmacien_titulaire » en double.",
      "Délais : indiquer le délai du « Clôture » pour tous les types d'inspection.",
      "Équipe : le minimum dépasse le maximum.",
    ]);
  });

  it("tire un code stable d'un libellé", () => {
    expect(codeDeLibelle("Chaîne du froid : enregistrement", [])).toBe("chaine_du_froid_enregistrement");
    expect(codeDeLibelle("Point", ["point", "point_2"])).toBe("point_3");
    expect(codeDeLibelle("—", [])).toBe("point");
  });

  it("dit quelles rubriques changent", () => {
    const p = copie();
    p.grilles.OFFICINE!.points[0]!.libelle = "Présence effective du pharmacien";
    p.seuils[0]!.majeurs = 4;
    delete p.grilles.DEPOT;
    expect(rubriquesModifiees(PARAMETRE_EXEMPLE, p)).toEqual(["Grille DEPOT retirée", "Grille OFFICINE", "Seuils"]);
    expect(rubriquesModifiees(null, p)).toEqual(["Première version"]);
  });
});

describe.skipIf(!ESSAI_PG_URL)("réglages de l'inspection en base", () => {
  let sql: Sql;
  let qui: Auteur;

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_inspection_param");
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('agents', 'inspection@essai.invalid', 'Paramétreur', 'Un') returning id`;
    qui = { compteId: c!.id, adresseIp: "192.0.2.9" };
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("part de l'exemple, contrôle le brouillon contre la base, puis publie", async () => {
    expect(await parametreEnVigueur(sql)).toBeNull();
    const n = await ouvrirBrouillon(sql, qui);
    expect(n).toBe(1);
    expect(await ouvrirBrouillon(sql, qui)).toBe(1);
    const e = await etatParametrage(sql);
    expect(e.enVigueur).toBeNull();
    expect(e.brouillon?.numero).toBe(1);

    // Le circuit des missions n'existe pas encore : publication refusée.
    const c1 = await controlerBrouillon(sql, e.brouillon!.contenu);
    expect(c1.erreurs).toEqual(["Circuit des missions « inspection » inconnu (Paramétrage → Circuits)."]);
    expect(c1.avertissements).toContain(
      "Catégorie « IMPORTATEUR » sans grille : ses établissements ne pourront pas être inspectés sur grille.",
    );
    await expect(publierBrouillon(sql, qui, 1)).rejects.toThrow("Publication refusée : 1 point(s) à corriger");

    // Une forme invalide n'est pas enregistrée.
    const mauvais = { ...copie(), conclusions: [] };
    await expect(enregistrerBrouillon(sql, 1, mauvais)).rejects.toThrow("Réglage invalide (conclusions)");
    // Un numéro périmé non plus.
    await expect(enregistrerBrouillon(sql, 7, copie())).rejects.toThrow("publié ou abandonné entre-temps");

    const p = copie();
    p.circuit = null;
    p.delais.push({ document: "rapport", type: "INCONNU", critique: { valeur: 5, unite: "jours" }, autre: { valeur: 10, unite: "jours" } });
    await enregistrerBrouillon(sql, 1, p);
    const c2 = await controlerBrouillon(sql, p);
    expect(c2.erreurs).toEqual(["Délais : type d'inspection « INCONNU » inconnu (Paramétrage → Nomenclatures)."]);
    expect(c2.avertissements).toContain("Aucun circuit des missions : les missions ne pourront pas être programmées.");

    p.delais.pop();
    await enregistrerBrouillon(sql, 1, p);
    expect(await publierBrouillon(sql, qui, 1)).toBe(1);
    const v = await parametreEnVigueur(sql);
    expect(v?.numero).toBe(1);
    expect(v?.parametre.seuils[0]).toEqual({ conclusion: "non_conforme", critiques: 1, majeurs: 6, mineurs: null });
  });

  it("une version publiée ne se modifie ni ne s'efface ; un nouveau brouillon la remplace", async () => {
    await expect(sql`update parametre_inspection set contenu = '{}'::jsonb where numero = 1`).rejects.toThrow("ne se modifie pas");
    await expect(sql`delete from parametre_inspection where numero = 1`).rejects.toThrow("ne s'efface pas");
    // Depuis 0013, les missions désignent leurs réglages : un truncate simple bute
    // sur la clé étrangère, un truncate en cascade sur les déclencheurs.
    await expect(sql`truncate parametre_inspection`).rejects.toThrow("foreign key");
    await expect(sql`truncate parametre_inspection cascade`).rejects.toThrow("ne s'effacent pas");

    expect(await ouvrirBrouillon(sql, qui)).toBe(2);
    const e = await etatParametrage(sql);
    const p = e.brouillon!.contenu as Parametre;
    p.seuils[0]!.majeurs = 4;
    p.grilles.OFFICINE!.points[0]!.libelle = "Présence effective du pharmacien titulaire";
    await enregistrerBrouillon(sql, 2, p);
    // Un brouillon abandonné disparaît ; la version en vigueur reste.
    await abandonnerBrouillon(sql, qui, 2);
    expect((await parametreEnVigueur(sql))?.numero).toBe(1);
    expect((await etatParametrage(sql)).brouillon).toBeNull();

    expect(await ouvrirBrouillon(sql, qui)).toBe(2);
    await enregistrerBrouillon(sql, 2, p);
    expect(await publierBrouillon(sql, qui, 2)).toBe(2);
    const f = await etatParametrage(sql);
    expect(f.enVigueur?.numero).toBe(2);
    expect(f.historique.map((x) => [x.numero, x.statut])).toEqual([
      [2, "publiee"],
      [1, "retiree"],
    ]);

    const j = await sql<{ details: Record<string, unknown> }[]>`
      select details from evenement where action = 'parametrage' and entite = 'inspection' order by id`;
    expect(j.map((x) => x.details.operation)).toEqual(["brouillon", "publication", "brouillon", "abandon_brouillon", "brouillon", "publication"]);
    expect(j.at(-1)!.details).toMatchObject({ version: 2, remplace: 1, rubriques: ["Grille OFFICINE", "Seuils"] });
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
