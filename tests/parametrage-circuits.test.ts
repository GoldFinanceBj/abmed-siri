import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "@/lib/base";
import { verifierJournal } from "@/lib/journal";
import { ouvrirDossier } from "@/modules/circuits/moteur";
import {
  abandonnerBrouillon,
  codeEtapeDe,
  creerCircuit,
  ecartsDefinition,
  enregistrerEtape,
  enregistrerTransition,
  etapeSaisie,
  etatBrouillon,
  ficheCircuit,
  lireBrouillon,
  ordreParcours,
  ouvrirBrouillon,
  publierBrouillon,
  reglerBrouillon,
  retirerEtape,
  retirerTransition,
} from "@/modules/parametrage/circuits";
import type { Auteur } from "@/modules/referentiels/saisie";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_ESSAI } from "@/tests/donnees-essai";

// Paramétrage des circuits : un brouillon modifiable, contrôlé avant
// publication ; la publication remplace la version en vigueur sans toucher
// aux dossiers en cours, et le journal dit ce qui a changé.

const ETAPE = {
  code: "",
  libelle: "Évaluation technique",
  acteur: "agence",
  role: "evaluateur",
  delai: "15",
  unite: "ouvres",
  relances: "1; 3 3",
  escalade_apres: "",
  escalade_role: "",
  finale: false,
  issue: "",
};

describe("saisie d'une étape", () => {
  it("tire les codes des noms", () => {
    expect(codeEtapeDe("Déclarer recevable")).toBe("declarer_recevable");
    expect(codeEtapeDe("Évaluation (2e tour)")).toBe("evaluation_2e_tour");
  });

  it("contrôle l'étape seule, avec une phrase qui dit quoi corriger", () => {
    expect(etapeSaisie(ETAPE, null)).toEqual({
      code: "evaluation_technique",
      libelle: "Évaluation technique",
      acteur: "agence",
      role: "evaluateur",
      delai: { jours: 15, unite: "ouvres" },
      relances: [3, 1],
      finale: false,
    });
    expect(etapeSaisie({ ...ETAPE, code: "autre" }, "garde")).toMatchObject({ code: "garde" });
    expect(() => etapeSaisie({ ...ETAPE, role: "" }, null)).toThrow(/Choisir le rôle/);
    expect(() => etapeSaisie({ ...ETAPE, acteur: "demandeur" }, null)).toThrow(/ne s'indique que pour une étape de l'agence/);
    expect(() => etapeSaisie({ ...ETAPE, delai: "" }, null)).toThrow(/suppose un délai/);
    expect(() => etapeSaisie({ ...ETAPE, escalade_apres: "2" }, null)).toThrow(/à la fois le nombre de jours et le rôle/);
    expect(() => etapeSaisie({ ...ETAPE, relances: "trois" }, null)).toThrow(/séparés par des virgules/);
    expect(() => etapeSaisie({ ...ETAPE, finale: true }, null)).toThrow(/ni délai, ni relance/);
    expect(() => etapeSaisie({ ...ETAPE, issue: "clos" }, null)).toThrow(/Seule une étape finale/);
    expect(() => etapeSaisie({ ...ETAPE, delai: "2,5" }, null)).toThrow(/nombre entier/);
    expect(etapeSaisie({ ...ETAPE, libelle: "Accordé", acteur: "systeme", role: "", delai: "", relances: "", finale: true, issue: "clos" }, null)).toEqual({
      code: "accorde",
      libelle: "Accordé",
      acteur: "systeme",
      relances: [],
      finale: true,
      issue: "clos",
    });
  });

  it("range les étapes dans l'ordre du parcours", () => {
    // Une étape insérée entre deux autres passe avant celle qui la suit.
    const insere = lireBrouillon({
      initiale: "a",
      etapes: ["a", "b", "c"].map((code) => ({ code, libelle: code, acteur: "systeme", relances: [], finale: code === "b" })),
      transitions: [
        { de: "a", vers: "c", action: "x", libelle: "x", motif: "facultatif", documents: [] },
        { de: "c", vers: "b", action: "y", libelle: "y", motif: "facultatif", documents: [] },
        { de: "a", vers: "b", action: "z", libelle: "z", motif: "facultatif", documents: [] },
      ],
    });
    expect(ordreParcours(insere).map((x) => x.etape.code)).toEqual(["a", "c", "b"]);
    const d = lireBrouillon({
      ...CIRCUIT_ESSAI,
      etapes: [...CIRCUIT_ESSAI.etapes, { code: "isolee", libelle: "Isolée", acteur: "systeme", relances: [], finale: true }],
    });
    expect(ordreParcours(d).map((x) => `${x.etape.code}${x.horsParcours ? "*" : ""}`)).toEqual([
      "recevabilite",
      "decision",
      "complements",
      "accorde",
      "rejete",
      "abandon",
      "isolee*",
    ]);
  });

  it("dit ce qui change d'une version à l'autre", () => {
    const apres = structuredClone(CIRCUIT_ESSAI);
    apres.etapes[0]!.delai = { jours: 10, unite: "ouvres" };
    apres.transitions = apres.transitions.filter((t) => t.action !== "abandonner");
    apres.delai_global = undefined;
    expect(ecartsDefinition(lireBrouillon(CIRCUIT_ESSAI), lireBrouillon(apres))).toEqual({
      etapes: { ajoutees: [], retirees: [], modifiees: ["recevabilite"] },
      transitions: { ajoutees: [], retirees: ["complements/abandonner"], modifiees: [] },
      delai_global: { avant: { jours: 20, unite: "ouvres" }, apres: null },
    });
  });
});

describe.skipIf(!ESSAI_PG_URL)("circuits en base", () => {
  let sql: Sql;
  let qui: Auteur;

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_param_circuits");
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('agents', 'circuits@essai.invalid', 'Paramétreur', 'Un') returning id`;
    qui = { compteId: c!.id, adresseIp: "192.0.2.9" };
    const [r] = await sql<{ id: string }[]>`
      insert into role (code, libelle, profil, espace) values ('evaluateur', 'Évaluateur', 'agent', 'agents') returning id`;
    await sql`insert into role (code, libelle, profil, espace) values ('chef_service', 'Chef de service', 'agent', 'agents')`;
    await sql`insert into affectation (compte_id, role_id, debut) values (${c!.id}, ${r!.id}, '2026-01-01')`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  const journal = async () => {
    const [e] = await sql<{ details: Record<string, unknown> }[]>`
      select details from evenement where entite = 'circuit' order by id desc limit 1`;
    return e!.details;
  };

  it("crée un circuit en brouillon, le complète et le publie", async () => {
    expect(await creerCircuit(sql, qui, { code: " LI-Officine ", fonction: "li", libelle: "Ouverture d'une officine" })).toBe("li-officine");
    expect(await journal()).toMatchObject({ operation: "creation", code: "li-officine", fonction: "li" });
    await expect(creerCircuit(sql, qui, { code: "li-officine", fonction: "li", libelle: "Autre" })).rejects.toThrow(/déjà celui d'un circuit/);
    await expect(creerCircuit(sql, qui, { code: "x", fonction: "li", libelle: "Court" })).rejects.toThrow(/2 à 61 caractères/);

    let f = (await ficheCircuit(sql, "li-officine"))!;
    expect(f.enVigueur).toBeNull();
    expect(f.brouillon!.numero).toBe(1);
    // Le squelette n'a pas de rôle : la publication est refusée, la raison est dite.
    expect((await etatBrouillon(sql, f.brouillon!.definition, f.fonction)).erreurs).toEqual(["Étape « instruction » : indiquer le rôle qui agit."]);
    await expect(publierBrouillon(sql, qui, "li-officine", 1)).rejects.toThrow(/1 point\(s\) à corriger/);

    await enregistrerEtape(sql, "li-officine", "instruction", { ...ETAPE, libelle: "Instruction", role: "inconnu", relances: "" });
    f = (await ficheCircuit(sql, "li-officine"))!;
    expect((await etatBrouillon(sql, f.brouillon!.definition, f.fonction)).erreurs).toEqual([
      "Rôle « inconnu » inconnu ou inactif : le créer dans Paramétrage → Rôles.",
    ]);
    await enregistrerEtape(sql, "li-officine", "instruction", {
      ...ETAPE, libelle: "Instruction", relances: "2", escalade_apres: "3", escalade_role: "chef_service",
    });
    expect(await enregistrerEtape(sql, "li-officine", null, { ...ETAPE, libelle: "Visite des locaux", role: "evaluateur", relances: "" })).toBe("visite_des_locaux");
    await expect(enregistrerEtape(sql, "li-officine", null, { ...ETAPE, libelle: "Visite des locaux" })).rejects.toThrow(/porte déjà le code/);
    await enregistrerEtape(sql, "li-officine", null, { ...ETAPE, libelle: "Refusé", acteur: "systeme", role: "", delai: "", relances: "", finale: true, issue: "clos" });
    // Une étape non reliée est signalée.
    f = (await ficheCircuit(sql, "li-officine"))!;
    expect((await etatBrouillon(sql, f.brouillon!.definition, f.fonction)).erreurs).toContain("Étape « visite_des_locaux » : aucune suite, et elle n'est pas finale.");

    expect(await enregistrerTransition(sql, "li-officine", null, { de: "instruction", vers: "visite_des_locaux", action: "", libelle: "Programmer la visite", motif: "facultatif", documents: [] })).toBe(
      "instruction/programmer_la_visite",
    );
    await enregistrerTransition(sql, "li-officine", null, { de: "visite_des_locaux", vers: "cloture", action: "", libelle: "Autoriser", motif: "interdit", documents: [] });
    await enregistrerTransition(sql, "li-officine", null, { de: "visite_des_locaux", vers: "refuse", action: "", libelle: "Refuser", motif: "obligatoire", documents: [] });
    await expect(
      enregistrerTransition(sql, "li-officine", null, { de: "refuse", vers: "cloture", action: "", libelle: "Rouvrir", motif: "facultatif", documents: [] }),
    ).rejects.toThrow(/finale n'a pas de suite/);
    await expect(
      enregistrerTransition(sql, "li-officine", null, { de: "instruction", vers: "cloture", action: "", libelle: "Autre", motif: "facultatif", documents: ["inexistant"] }),
    ).resolves.toBe("instruction/autre");
    f = (await ficheCircuit(sql, "li-officine"))!;
    expect((await etatBrouillon(sql, f.brouillon!.definition, f.fonction)).erreurs).toEqual([
      "Modèle de document « inexistant » inconnu ou inactif (Paramétrage → Modèles).",
    ]);
    // Les déclencheurs sont ceux de la fonction : l'inspection en a, pas encore les licences.
    await expect(
      enregistrerTransition(sql, "li-officine", null, { de: "instruction", vers: "cloture", action: "", libelle: "Suivre", motif: "facultatif", documents: [], declencheur: "visites_closes" }),
    ).rejects.toThrow(/Déclencheur inconnu pour cette fonction/);
    await expect(
      enregistrerTransition(sql, "li-officine", null, { de: "instruction", vers: "cloture", action: "", libelle: "Suivre", motif: "obligatoire", documents: [], declencheur: "visites_closes" }),
    ).rejects.toThrow(/ne peut pas exiger de motif/);
    await retirerTransition(sql, "li-officine", "instruction/autre");
    await retirerTransition(sql, "li-officine", "instruction/clore");
    await expect(retirerEtape(sql, "li-officine", "instruction")).rejects.toThrow(/étape initiale/);
    await reglerBrouillon(sql, "li-officine", { libelle: "Autorisation d'ouverture d'une officine", initiale: "instruction", delai_global: "60", unite: "ouvres" });

    f = (await ficheCircuit(sql, "li-officine"))!;
    expect(await etatBrouillon(sql, f.brouillon!.definition, f.fonction)).toEqual({
      erreurs: [],
      avertissements: ["Personne n'a aujourd'hui le rôle « chef_service » : ses tâches n'auraient pas de titulaire."],
    });
    await expect(publierBrouillon(sql, qui, "li-officine", 2)).rejects.toThrow(/a changé entre-temps/);
    expect(await publierBrouillon(sql, qui, "li-officine", 1)).toBe(1);
    const j = await journal();
    expect(j).toMatchObject({
      operation: "publication",
      version: 1,
      remplace: null,
      libelle: { avant: "Ouverture d'une officine", apres: "Autorisation d'ouverture d'une officine" },
      changements: {
        etapes: { ajoutees: ["instruction", "cloture", "visite_des_locaux", "refuse"], retirees: [], modifiees: [] },
        initiale: { avant: null, apres: "instruction" },
      },
    });
    f = (await ficheCircuit(sql, "li-officine"))!;
    expect(f.libelle).toBe("Autorisation d'ouverture d'une officine");
    expect(f.brouillon).toBeNull();
    // La version publiée ne garde que la définition contrôlée.
    expect(f.enVigueur!.definition).not.toHaveProperty("libelle");
    await expect(enregistrerEtape(sql, "li-officine", null, ETAPE)).rejects.toThrow(/publié ou abandonné entre-temps/);
  });

  it("garde aux dossiers en cours la version sous laquelle ils ont été ouverts", async () => {
    const dossier = await ouvrirDossier(sql, { circuitCode: "li-officine", objet: "Officine fictive", dateDepot: "2027-01-04", compteId: qui.compteId });
    expect(await ouvrirBrouillon(sql, qui, "li-officine")).toBe(2);
    expect(await ouvrirBrouillon(sql, qui, "li-officine")).toBe(2);
    expect(await journal()).toMatchObject({ operation: "brouillon", version: 2 });
    await enregistrerEtape(sql, "li-officine", "visite_des_locaux", { ...ETAPE, libelle: "Visite des locaux", delai: "20", relances: "" });
    expect(await publierBrouillon(sql, qui, "li-officine", 2)).toBe(2);
    expect(await journal()).toMatchObject({
      remplace: 1,
      changements: { etapes: { ajoutees: [], retirees: [], modifiees: ["visite_des_locaux"] }, transitions: { ajoutees: [], retirees: [], modifiees: [] } },
    });
    const f = (await ficheCircuit(sql, "li-officine"))!;
    expect(f.versions.map((v) => [v.numero, v.statut, v.en_cours])).toEqual([
      [2, "publiee", 0],
      [1, "retiree", 1],
    ]);
    const [d] = await sql<{ numero: number }[]>`
      select v.numero from dossier d join circuit_version v on v.id = d.circuit_version_id where d.id = ${dossier.id}`;
    expect(d!.numero).toBe(1);

    await ouvrirBrouillon(sql, qui, "li-officine");
    await abandonnerBrouillon(sql, qui, "li-officine");
    expect(await journal()).toMatchObject({ operation: "abandon_brouillon", version: 3 });
    expect((await ficheCircuit(sql, "li-officine"))!.brouillon).toBeNull();
    await expect(abandonnerBrouillon(sql, qui, "li-officine")).rejects.toThrow(/plus de brouillon/);
  });

  it("laisse le journal intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
