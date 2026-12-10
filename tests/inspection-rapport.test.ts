import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, peutApprouverRapport, peutRedigerRapport, peutRelireRapport, peutSoumettreRapport, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import { creerStockage } from "@/lib/stockage";
import { publierCircuit } from "@/modules/circuits/moteur";
import { PARAMETRE_EXEMPLE } from "@/modules/inspection/exemple";
import { ficheMission, programmerMission, validerMission } from "@/modules/inspection/missions";
import {
  ajouterEcart,
  approuverRapport,
  constatsAVerser,
  enregistrerRapport,
  ficheRapport,
  finInspection,
  marquerDiscutes,
  modifierEcart,
  ouvrirRapport,
  relireRapport,
  remettrePreliminaire,
  renvoyerRapport,
  resumeRapports,
  retirerEcart,
  soumettreRapport,
  verserConstat,
  type ContexteRapport,
} from "@/modules/inspection/rapport";
import {
  bilan,
  blocagesSoumission,
  codesEcarts,
  conclusionRetenue,
  controlerEcart,
  echeances,
  motivationExigee,
  referenceDePoint,
  trierEcarts,
} from "@/modules/inspection/rapport-regles";
import type { Parametre } from "@/modules/inspection/regles";
import { synchroniser } from "@/modules/inspection/releve";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_MISSION_ESSAI } from "@/tests/donnees-essai";

// Rapport d'inspection par établissement : règles pures (codes des écarts,
// conclusion, échéances, contrôle d'un écart et de la soumission), puis le
// parcours sur base réelle : ouverture préremplie depuis le relevé, versement,
// arbre de gravité et motif, discussion, soumission, relecture, renvoi,
// approbation (niveau de risque de l'établissement), immuabilité, journal.

const P: Parametre = structuredClone(PARAMETRE_EXEMPLE);
const TEXTES = new Set(["LOI", "BPF", "BPD", "BPO", "BPL"]);

describe("règles du rapport", () => {
  it("code et ordonne les écarts", () => {
    const l = [
      { id: "a", numero: 1, gravite: "majeur" as const },
      { id: "b", numero: 2, gravite: "critique" as const },
      { id: "c", numero: 3, gravite: "majeur" as const },
      { id: "d", numero: 4, gravite: "mineur" as const },
    ];
    expect(Object.fromEntries(codesEcarts(l))).toEqual({ a: "M1", b: "C1", c: "M2", d: "m1" });
    expect(trierEcarts(l).map((x) => x.id)).toEqual(["b", "a", "c", "d"]);
  });

  it("calcule la conclusion d'après les seuils", () => {
    expect(bilan(P, []).calculee).toBe("conforme");
    expect(bilan(P, ["mineur", "mineur"]).calculee).toBe("conforme");
    expect(bilan(P, ["majeur", "mineur"])).toEqual({ comptes: { critiques: 0, majeurs: 1, mineurs: 1 }, calculee: "conforme_suivi" });
    expect(bilan(P, Array(6).fill("majeur")).calculee).toBe("non_conforme");
    expect(bilan(P, ["critique"]).calculee).toBe("non_conforme");
  });

  it("tire le texte opposable de la référence d'un point", () => {
    expect(referenceDePoint("BPO 4.2", TEXTES)).toEqual({ texte: "BPO", article: "4.2" });
    expect(referenceDePoint("LOI, art. 40", TEXTES)).toEqual({ texte: "LOI", article: "art. 40" });
    expect(referenceDePoint("bpd 3.1", TEXTES)).toEqual({ texte: "BPD", article: "3.1" });
    expect(referenceDePoint("Déontologie, art. 31", TEXTES)).toBeNull();
    expect(referenceDePoint("", TEXTES)).toBeNull();
  });

  it("compte les échéances depuis la fin de l'inspection", () => {
    // Fin le mardi 12/01/2027 : 72 h → trois jours ouvrés ; 15 et 50 jours calendaires.
    expect(echeances(P, "ROUTINE", true, "2027-01-12", new Set()).map((e) => [e.document, e.le])).toEqual([
      ["preliminaire", "2027-01-15"],
      ["rapport", "2027-01-27"],
      ["cloture", "2027-03-03"],
    ]);
    // Sans écart critique : 120 h → cinq jours ouvrés, le week-end et un jour férié sautés.
    expect(echeances(P, "ROUTINE", false, "2027-01-12", new Set(["2027-01-18"]))[0]!.le).toBe("2027-01-20");
  });

  it("contrôle un écart : texte, arbre, motif, discussion", () => {
    const o = { textes: TEXTES, jour: "2027-01-13", graviteTerrain: null };
    const base = { texte: "BPO", article: "7.1", constat: "Préparations sans registre.", gravite: "mineur" };
    expect(controlerEcart(P, { ...base, texte: "XYZ" }, o)).toMatchObject({ ok: false, erreur: expect.stringMatching(/inconnu/) });
    expect(controlerEcart(P, { ...base, texte: "" }, o)).toMatchObject({ ok: false, erreur: expect.stringMatching(/Sans référence opposable/) });
    expect(controlerEcart(P, { ...base, reponses: ["autre"] }, o)).toMatchObject({ ok: false, erreur: expect.stringMatching(/arbre de gravité a changé/) });
    // Sans réponse ni gravité de terrain, l'arbre propose « mineur ».
    expect(controlerEcart(P, base, o)).toMatchObject({ ok: true, ecart: { proposee_par: "arbre", gravite_proposee: "mineur", motif_gravite: null } });
    // Nuire + délivré : combinaison critique ; retenir « majeur » exige un motif.
    const arbre = { ...base, reponses: ["nuire", "delivre", "nuire"], gravite: "majeur" };
    expect(controlerEcart(P, arbre, o)).toMatchObject({ ok: false, erreur: expect.stringMatching(/proposée \(critique\)/) });
    expect(controlerEcart(P, { ...arbre, motif_gravite: "Un seul lot, non délivré." }, o)).toMatchObject({
      ok: true,
      ecart: { reponses: ["nuire", "delivre"], gravite_proposee: "critique", gravite: "majeur", motif_gravite: "Un seul lot, non délivré." },
    });
    // Venu du relevé sans réponse : la gravité du terrain est proposée ; le motif tombe quand on la retient.
    const terrain = { ...o, graviteTerrain: "majeur" as const };
    expect(controlerEcart(P, { ...base, gravite: "majeur", motif_gravite: "inutile" }, terrain)).toMatchObject({
      ok: true,
      ecart: { proposee_par: "releve", gravite_proposee: "majeur", motif_gravite: null },
    });
    // Discussion avec l'établissement.
    const d = { ...base, discute: true };
    expect(controlerEcart(P, d, o)).toMatchObject({ ok: false, erreur: expect.stringMatching(/quand/) });
    expect(controlerEcart(P, { ...d, discute_le: "2027-01-14", discute_avec: "Dr Fictif" }, o)).toMatchObject({ ok: false, erreur: expect.stringMatching(/futur/) });
    expect(controlerEcart(P, { ...d, discute_le: "2027-01-12", discute_avec: "" }, o)).toMatchObject({ ok: false, erreur: expect.stringMatching(/avec qui/) });
    expect(controlerEcart(P, { ...d, discute_le: "2027-01-12", discute_avec: "Dr Fictif" }, o)).toMatchObject({ ok: true, ecart: { discute_le: "2027-01-12" } });
    // Non discuté : bloqué dès l'inscription si les réglages le veulent.
    expect(controlerEcart({ ...P, non_discute: "inscription" }, base, o)).toMatchObject({ ok: false, erreur: expect.stringMatching(/non discuté/) });
  });

  it("conclusion retenue, motivation et blocages de la soumission", () => {
    const motivee = { ...P, mode: "motivee" as const };
    expect(conclusionRetenue(P, "conforme", "non_conforme")).toBe("non_conforme");
    expect(conclusionRetenue(motivee, "conforme", "non_conforme")).toBe("conforme");
    expect(conclusionRetenue(motivee, "inconnue", "non_conforme")).toBe("non_conforme");
    expect(motivationExigee(P, "conforme", "conforme")).toBe(true);
    expect(motivationExigee(motivee, "conforme", "conforme")).toBe(false);
    expect(motivationExigee(motivee, "conforme", "conforme_suivi")).toBe(true);
    const ecarts = [
      { id: "a", numero: 1, gravite: "majeur" as const, discute_le: "2027-01-12" },
      { id: "b", numero: 2, gravite: "mineur" as const, discute_le: null },
      { id: "c", numero: 3, gravite: "majeur" as const, discute_le: null },
    ];
    const b = blocagesSoumission(P, { niveau_risque: null, conclusion: null, motivation: "" }, ecarts);
    expect(b).toHaveLength(3);
    expect(b[0]).toMatch(/^M2, m1 n'ont pas été discutés/);
    expect(blocagesSoumission(motivee, { niveau_risque: "moyen", conclusion: null, motivation: "" }, ecarts.map((e) => ({ ...e, discute_le: "2027-01-12" })))).toEqual([]);
    expect(blocagesSoumission(motivee, { niveau_risque: "moyen", conclusion: "conforme", motivation: "" }, [])).toEqual([]);
    expect(blocagesSoumission(motivee, { niveau_risque: "moyen", conclusion: "non_conforme", motivation: " " }, [])).toEqual([
      "La conclusion retenue diffère de la conclusion calculée : motivez-la.",
    ]);
  });
});

describe.skipIf(!ESSAI_PG_URL)("rapport d'inspection (base réelle)", () => {
  const JOUR_PROG = "2026-12-09";
  const JOUR = "2027-01-13";
  const REF = "MIS 2027-T1-01";
  // Le relevé n'envoie ici ni photo ni signature dessinée : le stockage n'est pas sollicité.
  const s3 = creerStockage({ endpoint: "http://127.0.0.1:9", region: "us-east-1", bucket: "inutile", cle: "x", secret: "x" });
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  const ctx = (k: string): ContexteRapport => ({ sql, compte: c[k]!, jour: JOUR, fuseau: "Africa/Porto-Novo", adresseIp: "192.0.2.40" });
  let etab = "";
  let missionId = "";

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_inspection_rapport");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('inspecteur', 'Inspecteur', 'agent', 'agents'), ('chef_service', 'Chef de service', 'agent', 'agents'),
        ('directeur_inspection', 'Directeur de l''inspection', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.inspecteur!}, 'inspection.programmer'), (${r.inspecteur!}, 'inspection.inspecter'),
      (${r.chef_service!}, 'inspection.relire'), (${r.directeur_inspection!}, 'inspection.valider')`;
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'koffi@essai.invalid', 'Dossou', 'Koffi'), ('agents', 'awa@essai.invalid', 'Tossou', 'Awa'),
        ('agents', 'tanguy@essai.invalid', 'Sabi', 'Tanguy'), ('agents', 'chantal@essai.invalid', 'Hounkpè', 'Chantal'),
        ('agents', 'herve@essai.invalid', 'Agossou', 'Hervé')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.koffi!}, ${r.inspecteur!}, '2026-01-01'), (${id.awa!}, ${r.inspecteur!}, '2026-01-01'),
      (${id.tanguy!}, ${r.inspecteur!}, '2026-01-01'), (${id.chantal!}, ${r.chef_service!}, '2026-01-01'),
      (${id.herve!}, ${r.directeur_inspection!}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;
    const [e] = await sql<{ id: string }[]>`
      insert into etablissement (nom, categorie, commune, responsable_nom, responsable_qualite, niveau_risque)
      values ('Pharmacie Fictive du Marché', 'OFFICINE', 'Cotonou', 'Dr Fictif', 'Pharmacien titulaire', 'moyen') returning id`;
    etab = e!.id;
    await publierCircuit(sql, { code: "inspection", fonction: "ri", libelle: "Mission d'inspection", definition: CIRCUIT_MISSION_ESSAI, compteId: null });
    await sql`insert into parametre_inspection (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(P)}, now())`;
    const m = await programmerMission(sql, { compteId: id.koffi!, adresseIp: null }, { etablissements: [etab], type: "ROUTINE", equipe: [id.koffi!, id.awa!], debut: "2027-01-11", fin: "2027-01-12", soumettre: true }, JOUR_PROG);
    expect(m).toMatchObject({ reference: REF, statut: "a_valider" });
    missionId = (await sql<{ id: string }[]>`select id from mission where reference = ${REF}`)[0]!.id;
  });

  afterAll(async () => {
    await sql?.end();
  });

  const terrain = (k: string) => ({ sql, stockage: s3, compte: c[k]!, jour: JOUR, adresseIp: null });
  const k = (point: string, statut: "conforme" | "ecart", gravite: string | null, commentaire = "") => ({
    etablissement: etab,
    point,
    base: 0,
    statut,
    gravite,
    commentaire,
    saisi_le: "2027-01-11T10:05:00+01:00",
    resolution: null,
  });

  it("droits : l'équipe rédige, le principal soumet, le chef de service relit, le directeur approuve", async () => {
    const equipe = [id.koffi!, id.awa!];
    expect([peutRedigerRapport(c.koffi!, equipe), peutRedigerRapport(c.awa!, equipe), peutRedigerRapport(c.tanguy!, equipe)]).toEqual([true, true, false]);
    expect([peutSoumettreRapport(c.koffi!, equipe), peutSoumettreRapport(c.awa!, equipe)]).toEqual([true, false]);
    expect([peutRelireRapport(c.chantal!), peutRelireRapport(c.herve!), peutRelireRapport(c.koffi!)]).toEqual([true, false, false]);
    expect([peutApprouverRapport(c.herve!), peutApprouverRapport(c.chantal!)]).toEqual([true, false]);
    // Mission pas encore validée : pas de rapport.
    await expect(ouvrirRapport(ctx("koffi"), REF, etab)).rejects.toThrow(/pas validée/);
    await validerMission(sql, { compteId: id.herve!, adresseIp: null }, REF, JOUR_PROG);
    await expect(ouvrirRapport(ctx("tanguy"), REF, etab)).rejects.toBeInstanceOf(Introuvable);
    await expect(ouvrirRapport(ctx("koffi"), REF, randomUUID())).rejects.toBeInstanceOf(Introuvable);
  });

  it("s'ouvre prérempli des écarts du relevé dont la référence est connue", async () => {
    await synchroniser(terrain("koffi"), REF, {
      constats: [
        k("pharmacien_titulaire", "conforme", null),
        k("thermosensibles", "ecart", "majeur", "Pas de relevé de température depuis 9 jours."),
        k("affichage", "ecart", "mineur", "Tarifs non affichés."),
      ],
      jalons: [{ etablissement: etab, jalon: "cloture", fait_le: "2027-01-12T16:05:00+01:00" }],
      signatures: [
        {
          id: randomUUID(),
          etablissement: etab,
          objet: "cloture",
          nom: "M. Adjoint Fictif",
          qualite: "Pharmacien adjoint",
          refus: true,
          fichier: null,
          motif_refus: "Conteste l'écart sur les températures.",
          signee_le: "2027-01-12T16:02:00+01:00",
        },
      ],
    });
    const f = (await ficheMission(sql, REF))!;
    expect(await finInspection(sql, f, etab, "Africa/Porto-Novo")).toBe("2027-01-12");
    expect(await ficheRapport(sql, missionId, etab)).toBeNull();

    expect(await ouvrirRapport(ctx("awa"), REF, etab)).toEqual({ verses: 1, restants: 1 });
    await expect(ouvrirRapport(ctx("koffi"), REF, etab)).rejects.toThrow(/déjà ouvert/);
    const r = (await ficheRapport(sql, missionId, etab))!;
    expect(r).toMatchObject({ statut: "redaction", diffusion: "restreinte", niveauRisque: null, conclusion: null, cree: { par: "Awa Tossou" } });
    expect(r.ecarts).toHaveLength(1);
    expect(r.ecarts[0]).toMatchObject({
      code: "M1",
      point: "thermosensibles",
      texte: "BPO",
      texteLibelle: "Bonnes pratiques officinales",
      article: "4.2",
      constat: "Conservation des produits thermosensibles : Pas de relevé de température depuis 9 jours.",
      proposeePar: "releve",
      graviteProposee: "majeur",
      gravite: "majeur",
      discuteLe: "2027-01-12",
      discuteAvec: "M. Adjoint Fictif, Pharmacien adjoint (a refusé de signer la clôture)",
    });
    // « Déontologie » n'est pas un texte de la nomenclature : l'écart attend qu'on choisisse sa référence.
    const reste = await constatsAVerser(sql, f, etab, "Africa/Porto-Novo");
    expect(reste.map((x) => [x.point, x.gravite, x.suggestion, x.discussion?.le])).toEqual([["affichage", "mineur", null, "2027-01-12"]]);
  });

  let affichage = "";
  let preparations = "";

  it("verse, ajoute, modifie et retire des écarts tant que le rapport est en rédaction", async () => {
    const f = (await ficheMission(sql, REF))!;
    const [a] = await constatsAVerser(sql, f, etab, "Africa/Porto-Novo");
    await expect(verserConstat(ctx("tanguy"), REF, etab, a!.constatId, {})).rejects.toBeInstanceOf(Introuvable);
    const saisie = { texte: "LOI", article: "art. 31 (déontologie)", constat: a!.constat, gravite: "mineur" };
    affichage = await verserConstat(ctx("koffi"), REF, etab, a!.constatId, saisie);
    await expect(verserConstat(ctx("koffi"), REF, etab, a!.constatId, saisie)).rejects.toThrow(/déjà au rapport/);
    expect(await constatsAVerser(sql, f, etab, "Africa/Porto-Novo")).toEqual([]);

    // Hors grille : l'arbre propose ; s'en écarter exige un motif.
    const prep = { texte: "BPO", article: "7.1", constat: "Préparations magistrales sans registre.", reponses: ["nuire", "delivre"], gravite: "majeur" };
    await expect(ajouterEcart(ctx("koffi"), REF, etab, prep)).rejects.toThrow(/proposée \(critique\)/);
    await expect(ajouterEcart(ctx("koffi"), REF, etab, { ...prep, texte: "XYZ" })).rejects.toThrow(/inconnu/);
    preparations = await ajouterEcart(ctx("koffi"), REF, etab, { ...prep, motif_gravite: "Une seule préparation, non délivrée." });
    const doublon = await ajouterEcart(ctx("awa"), REF, etab, { texte: "BPO", constat: "Doublon saisi par erreur.", gravite: "mineur" });

    let r = (await ficheRapport(sql, missionId, etab))!;
    expect(r.ecarts.map((e) => [e.code, e.numero, e.gravite, e.proposeePar])).toEqual([
      ["M1", 1, "majeur", "releve"],
      ["M2", 3, "majeur", "arbre"],
      ["m1", 2, "mineur", "releve"],
      ["m2", 4, "mineur", "arbre"],
    ]);
    expect(r.ecarts.find((e) => e.id === preparations)).toMatchObject({ graviteProposee: "critique", motifGravite: "Une seule préparation, non délivrée.", reponses: ["nuire", "delivre"] });

    // Ramené à la gravité proposée : le motif tombe.
    await modifierEcart(ctx("awa"), REF, etab, preparations, { ...prep, gravite: "critique", motif_gravite: "plus utile" });
    await retirerEcart(ctx("koffi"), REF, etab, doublon);
    await expect(retirerEcart(ctx("koffi"), REF, etab, doublon)).rejects.toThrow(/plus au rapport/);
    await expect(retirerEcart(ctx("koffi"), REF, etab, "pas-un-id")).rejects.toBeInstanceOf(Introuvable);
    r = (await ficheRapport(sql, missionId, etab))!;
    expect(r.ecarts.map((e) => [e.code, e.gravite, e.motifGravite, e.modifiePar])).toEqual([
      ["C1", "critique", null, "Awa Tossou"],
      ["M1", "majeur", null, null],
      ["m1", "mineur", null, null],
    ]);
    // Le numéro et l'origine d'un écart ne changent pas.
    await expect(sql`update ecart_inspection set numero = 9 where id = ${affichage}`).rejects.toThrow(/ne changent pas/);
  });

  it("ne part pas sans discussion, risque et motivation ; le principal soumet", async () => {
    await expect(soumettreRapport(ctx("awa"), REF, etab)).rejects.toBeInstanceOf(Introuvable);
    await expect(soumettreRapport(ctx("koffi"), REF, etab)).rejects.toThrow(/C1, m1 n'ont pas été discutés.*niveau de risque.*Motivez/s);

    await expect(marquerDiscutes(ctx("koffi"), REF, etab, { le: "2027-01-14", avec: "Dr Fictif" })).rejects.toThrow(/futur/);
    expect(await marquerDiscutes(ctx("koffi"), REF, etab, { le: "2027-01-13", avec: "Dr Fictif, pharmacien titulaire (téléphone)" })).toBe(2);
    await expect(marquerDiscutes(ctx("koffi"), REF, etab, { le: "2027-01-13", avec: "Dr Fictif" })).rejects.toThrow(/déjà discutés/);

    await expect(enregistrerRapport(ctx("koffi"), REF, etab, { diffusion: "partout" })).rejects.toBeInstanceOf(ErreurMetier);
    await enregistrerRapport(ctx("awa"), REF, etab, {
      observations: "Officine tenue ; chaîne du froid non surveillée.",
      niveau_risque: "eleve",
      diffusion: "restreinte",
      conclusion: "conforme", // ignorée en mode « calculée »
      motivation: "Écart critique sur les préparations magistrales.",
    });

    await expect(remettrePreliminaire(ctx("awa"), REF, etab)).rejects.toBeInstanceOf(Introuvable);
    await remettrePreliminaire(ctx("koffi"), REF, etab);
    await expect(remettrePreliminaire(ctx("koffi"), REF, etab)).rejects.toThrow(/déjà remis/);

    expect(await soumettreRapport(ctx("koffi"), REF, etab)).toEqual({ conclusion: "non_conforme" });
    const r = (await ficheRapport(sql, missionId, etab))!;
    expect(r).toMatchObject({ statut: "soumis", conclusion: "non_conforme", conclusionCalculee: "non_conforme", soumis: { par: "Koffi Dossou" }, preliminaire: { par: "Koffi Dossou" } });

    // Soumis : plus rien ne change, ni par l'application ni en base.
    await expect(modifierEcart(ctx("koffi"), REF, etab, affichage, { texte: "LOI", constat: "Autre.", gravite: "mineur" })).rejects.toThrow(/a changé entre-temps/);
    await expect(sql`update ecart_inspection set constat = 'Autre.' where id = ${affichage}`).rejects.toThrow(/plus en rédaction/);
    await expect(sql`update rapport_inspection set observations = 'Autre.' where id = ${r.id}`).rejects.toThrow(/renvoyer en rédaction/);
  });

  it("relu, renvoyé avec motif, resoumis, puis approuvé : l'établissement prend le niveau de risque", async () => {
    await expect(approuverRapport(ctx("herve"), REF, etab)).rejects.toThrow(/attend la relecture/);
    await expect(relireRapport(ctx("koffi"), REF, etab)).rejects.toBeInstanceOf(Introuvable);
    await relireRapport(ctx("chantal"), REF, etab);
    // Le chef de service ne renvoie qu'un rapport soumis ; le directeur, aussi un rapport relu.
    await expect(renvoyerRapport(ctx("chantal"), REF, etab, "Reprendre m1.")).rejects.toThrow(/a changé entre-temps/);
    await expect(renvoyerRapport(ctx("herve"), REF, etab, " ")).rejects.toThrow(/à reprendre/);
    await renvoyerRapport(ctx("herve"), REF, etab, "Citer l'article exact du code de déontologie pour m1.");
    let r = (await ficheRapport(sql, missionId, etab))!;
    expect(r).toMatchObject({ statut: "redaction", motifRenvoi: "Citer l'article exact du code de déontologie pour m1.", soumis: null, relu: null, conclusion: null, conclusionCalculee: null });

    await modifierEcart(ctx("koffi"), REF, etab, affichage, {
      texte: "LOI",
      article: "art. 31 du code de déontologie",
      constat: "Affichage obligatoire : tarifs non affichés.",
      gravite: "mineur",
      discute: true,
      discute_le: "2027-01-13",
      discute_avec: "Dr Fictif, pharmacien titulaire (téléphone)",
    });
    await soumettreRapport(ctx("koffi"), REF, etab);
    await relireRapport(ctx("chantal"), REF, etab);
    await approuverRapport(ctx("herve"), REF, etab);

    r = (await ficheRapport(sql, missionId, etab))!;
    expect(r).toMatchObject({ statut: "approuve", conclusion: "non_conforme", niveauRisque: "eleve", approuve: { par: "Hervé Agossou" }, relu: { par: "Chantal Hounkpè" } });
    expect(r.historique.map((h) => h.geste)).toEqual(["ouverture", "preliminaire", "soumission", "relecture", "renvoi", "soumission", "relecture", "approbation"]);
    expect(r.historique[4]).toMatchObject({ par: "Hervé Agossou", motif: "Citer l'article exact du code de déontologie pour m1." });
    const [e] = await sql<{ niveau_risque: string }[]>`select niveau_risque from etablissement where id = ${etab}`;
    expect(e!.niveau_risque).toBe("eleve");
    expect(Object.fromEntries(await resumeRapports(sql, missionId))).toEqual({ [etab]: { statut: "approuve", conclusion: "non_conforme", ecarts: 3, critiques: 1 } });

    // Chaque étape garde la copie du rapport et de ses écarts à cet instant.
    const copies = await sql<{ geste: string; n: number; statut: string }[]>`
      select geste, jsonb_array_length(copie->'ecarts')::int as n, copie->'rapport'->>'statut' as statut
      from rapport_inspection_etape where rapport_id = ${r.id} order by fait_le`;
    expect(copies[0]).toEqual({ geste: "ouverture", n: 1, statut: "redaction" });
    expect(copies.at(-1)).toEqual({ geste: "approbation", n: 3, statut: "approuve" });
  });

  it("approuvé, il ne change plus ; journal intact", async () => {
    const r = (await ficheRapport(sql, missionId, etab))!;
    await expect(renvoyerRapport(ctx("herve"), REF, etab, "Trop tard.")).rejects.toThrow(/a changé entre-temps/);
    await expect(sql`update rapport_inspection set motivation = 'Autre.' where id = ${r.id}`).rejects.toThrow(/approuvé ne change plus/);
    await expect(sql`update rapport_inspection set statut = 'redaction' where id = ${r.id}`).rejects.toThrow(/approuvé ne change plus/);
    await expect(sql`delete from rapport_inspection`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`delete from ecart_inspection where id = ${preparations}`).rejects.toThrow(/plus en rédaction/);
    await expect(sql`update rapport_inspection_etape set motif = 'x'`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`truncate rapport_inspection_etape`).rejects.toThrow(/ne s'effacent pas/);
    // Seul passage permis : approuvé → diffusé, à contenu identique (lettres de transmission, #39b).
    await sql`update rapport_inspection set statut = 'diffuse' where id = ${r.id}`;

    const ops = await sql<{ op: string }[]>`select details->>'operation' as op from evenement where entite = 'rapport_inspection' order by id`;
    expect(ops.map((x) => x.op)).toEqual([
      "rapport_ouvert",
      "ecart_verse",
      "ecart_ajoute",
      "ecart_ajoute",
      "ecart_modifie",
      "ecart_retire",
      "ecarts_discutes",
      "rapport_enregistre",
      "preliminaire_remis",
      "rapport_soumis",
      "rapport_relu",
      "rapport_renvoye",
      "ecart_modifie",
      "rapport_soumis",
      "rapport_relu",
      "rapport_approuve",
    ]);
    const [retire] = await sql<{ constat: string }[]>`select details->>'constat' as constat from evenement where details->>'operation' = 'ecart_retire'`;
    expect(retire!.constat).toBe("Doublon saisi par erreur.");
    const [maj] = await sql<{ changements: unknown }[]>`select details->'changements' as changements from evenement where entite = 'etablissement' and action = 'maj'`;
    expect(maj!.changements).toEqual({ niveau_risque: { avant: "moyen", apres: "eleve" } });
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
