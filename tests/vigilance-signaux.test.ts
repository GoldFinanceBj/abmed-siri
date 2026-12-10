import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, peutOuvrirSignal, peutPiloterSignal, peutRattacherCas, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import { publierCircuit } from "@/modules/circuits/moteur";
import { CIRCUIT_MESURE_EXEMPLE, ROLES_HOMOLOGATION_EXEMPLE } from "@/modules/homologation/circuit-exemple";
import {
  ajouterMandat,
  cloturerSeance,
  creerSeance,
  enregistrerInstance,
  envoyerConvocations,
  ficheInstance,
  ficheSeance,
  ouvrirSeance,
  procesVerbal,
  seanceDuMembre,
  signerDeclaration,
  type ContexteCommission,
} from "@/modules/homologation/commission";
import { ouvrirMesure } from "@/modules/homologation/depot";
import { PARAMETRE_EXEMPLE as PARAMETRE_HOMOLOGATION } from "@/modules/homologation/exemple";
import { enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/homologation/parametrage";
import { enregistrerCas, trierCas, type ContexteVigilance } from "@/modules/vigilance/cas";
import { schemaContenu } from "@/modules/vigilance/cas-regles";
import { arreterAvisCas, inscrireCas } from "@/modules/vigilance/comites";
import { classificationDuCas } from "@/modules/vigilance/comites-regles";
import { controlerParametre, PARAMETRE_EXEMPLE } from "@/modules/vigilance/regles";
import {
  annulerMesure,
  cloreSignal,
  constaterMesure,
  deciderMesure,
  designerPilote,
  detacherCas,
  escaladerSignaux,
  ficheSignal,
  listeSignaux,
  mesureATransmettre,
  mettreAJourConstat,
  ouvrirSignal,
  rattacherCas,
  rattacherCasASignal,
  reprendreSignal,
  retirerSaisineSignal,
  saisirInstanceSignal,
  signauxAFaire,
  signauxDuCas,
  surveillerSignal,
  validerSignal,
} from "@/modules/vigilance/signaux";
import { gestesDuSignal, mesureEnPlace, numeroSignal, numeroSignalDeSaisie, prochainPoint, slugSignal, type Situation } from "@/modules/vigilance/signaux-regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Signaux et mesures (migration 0032, VIG-07, SUR-02) : règles pures (numéros,
// prochain point, gestes permis selon l'état, mesure en place), puis le
// parcours sur une base réelle — ouverture sur un produit du référentiel avec
// les cas qui le fondent, pilote, validation, constat, cas rattachés depuis le
// signal ou depuis le cas, avis du CTVPS exigé avant toute mesure (saisine,
// séance, avis arrêté, appliqué à la clôture), mesures (suivi ; suspension
// ouverte à l'homologation et constatée sur l'AMM), échéancier, clôture,
// immuabilité et journal.

const JOUR = "2026-12-10";
const SEANCE = "2027-01-28";
const APRES = "2027-02-01";

const situation = (x: Partial<Situation> = {}): Situation => ({
  etat: "analyse",
  saisineOuverte: false,
  avisObtenu: true,
  avisRequis: null,
  mesuresOuvertes: 0,
  instancesSaisissables: 1,
  ...x,
});

describe("règles des signaux", () => {
  it("numéros, saisie libre, prochain point de surveillance", () => {
    expect(numeroSignal(2026, 3)).toBe("SIG 2026-03");
    expect(numeroSignal(2026, 112)).toBe("SIG 2026-112");
    expect(slugSignal("SIG 2026-03")).toBe("2026-03");
    expect(["2026-03", "sig 2026-03", "SIG-2026-03", " SIG 2026-03 "].map(numeroSignalDeSaisie)).toEqual(Array(4).fill("SIG 2026-03"));
    expect(numeroSignalDeSaisie("VIG 2026-0003")).toBeNull();
    expect(prochainPoint("2026-12-10", 6)).toBe("2027-06-10");
    expect(prochainPoint("2026-08-31", 6)).toBe("2027-02-28");
    expect(prochainPoint("2027-11-30", 3)).toBe("2028-02-29");
  });

  it("les gestes suivent l'état ; l'avis préalable d'une instance retient la mesure", () => {
    expect(gestesDuSignal(situation({ etat: "validation" }))).toMatchObject({ valider: true, saisir: false, decider: false, clore: true, conclusions: ["non_confirme"] });
    expect(gestesDuSignal(situation())).toMatchObject({ valider: false, surveiller: true, reprendre: false, saisir: true, decider: true, clore: true });
    expect(gestesDuSignal(situation({ instancesSaisissables: 0 })).saisir).toBe(false);
    const retenu = gestesDuSignal(situation({ avisRequis: "du CTVPS", avisObtenu: false }));
    expect(retenu.decider).toBe(false);
    expect(retenu.deciderEmpeche).toMatch(/avis du CTVPS avant toute mesure/);
    expect(gestesDuSignal(situation({ etat: "avis", saisineOuverte: true }))).toMatchObject({ retirerSaisine: true, decider: false, surveiller: false, clore: false });
    expect(gestesDuSignal(situation({ etat: "avis", saisineOuverte: true })).cloreEmpeche).toMatch(/retirez d'abord la saisine/);
    expect(gestesDuSignal(situation({ etat: "avis" }))).toMatchObject({ decider: true, surveiller: true, reprendre: true, saisir: false });
    expect(gestesDuSignal(situation({ etat: "surveillance" }))).toMatchObject({ reprendre: true, surveiller: false, decider: false, saisir: false });
    const enCours = gestesDuSignal(situation({ etat: "mesure", mesuresOuvertes: 1 }));
    expect(enCours).toMatchObject({ decider: true, clore: false, conclusions: ["confirme"] });
    expect(enCours.cloreEmpeche).toMatch(/constatez-les ou annulez-les/);
    expect(gestesDuSignal(situation({ etat: "clos" }))).toMatchObject({ constat: false, clore: false, rattacher: false, decider: false });
  });

  it("une suspension ou un retrait se lit sur le statut de l'AMM", () => {
    expect(mesureEnPlace("suivi", null)).toBe(true);
    expect([mesureEnPlace("suspension", "valide"), mesureEnPlace("suspension", "suspendue"), mesureEnPlace("suspension", "retiree")]).toEqual([false, true, true]);
    expect([mesureEnPlace("retrait", "suspendue"), mesureEnPlace("retrait", "retiree")]).toEqual([false, true]);
  });

  it("réglages des signaux : avis et mesures sans doublon ; l'instance préalable parmi les instances saisies", () => {
    expect(controlerParametre(PARAMETRE_EXEMPLE)).toMatchObject({ ok: true });
    expect(classificationDuCas("signal", PARAMETRE_EXEMPLE)).toEqual({ methode: "Avis sur un signal", categories: PARAMETRE_EXEMPLE.signaux.avis });
    const s = PARAMETRE_EXEMPLE.signaux;
    expect(controlerParametre({ ...PARAMETRE_EXEMPLE, signaux: { ...s, mesures: [...s.mesures, { ...s.mesures[0]!, libelle: "Autre libellé" }] } })).toMatchObject({ ok: false });
    expect(controlerParametre({ ...PARAMETRE_EXEMPLE, signaux: { ...s, avis_prealable: "ctvps" } })).toMatchObject({ ok: false });
    expect(controlerParametre({ ...PARAMETRE_EXEMPLE, comites: ["ctvps"], signaux: { ...s, avis_prealable: "ctvps" } })).toMatchObject({ ok: true });
  });
});

describe.skipIf(!ESSAI_PG_URL)("signaux et mesures (base réelle)", () => {
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  const membres: Compte[] = [];
  const mandats: string[] = [];
  const cas: string[] = [];
  let produit = "";
  let amm = "";
  let seanceId = "";
  let sig1 = "";
  let sig2 = "";
  let suivi = "";
  let suspension = "";
  let dossierSuspension = "";
  const ctx = (k: string, jour = JOUR): ContexteVigilance => ({ sql, compte: c[k]!, jour, adresseIp: "192.0.2.91" });
  const cc = (compte: Compte, jour = JOUR): ContexteCommission => ({ sql, compte, jour, adresseIp: "192.0.2.92" });
  const notifs = async (k: string) => (await sql<{ titre: string; lien: string }[]>`select titre, lien from notification where compte_id = ${id[k]!} order by cree_le, titre`);
  const titres = async (k: string) => (await notifs(k)).map((x) => x.titre);
  const slugCas = (numero: string) => numero.replace("VIG ", "");
  const gestes = async (numero: string) =>
    (await sql<{ nature: string }[]>`select g.nature from geste_signal g join signal_vigilance s on s.id = g.signal_id where s.numero = ${numero} order by g.ordre`).map((g) => g.nature);
  const contenu = (effet: string) =>
    schemaContenu.parse({
      patient: { sexe: "F", age: 34, unite_age: "annee" },
      produits: [{ role: "suspect", nom: "Amoxi Signal 500 mg", lot: "AS2611", debut: "2026-11-20" }],
      effets: [{ description: effet, debut: "2026-11-22", criteres: ["hospitalisation"], issue: "retabli" }],
    });

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_vigilance_signaux");
    await sql`insert into role ${sql(ROLES_HOMOLOGATION_EXEMPLE.map((r) => ({ code: r.code, libelle: r.libelle, profil: r.profil, espace: "agents" })))}`;
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('trieur', 'Responsable de la vigilance', 'agent', 'agents'), ('evaluateur', 'Évaluateur', 'agent', 'agents'),
        ('pilote_signaux', 'Pilote des signaux', 'agent', 'agents'), ('secretariat_ctvps', 'Secrétariat du CTVPS', 'agent', 'agents'),
        ('admin_instances', 'Administration des instances', 'administration', 'agents'), ('lecteur', 'Lecteur', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.trieur!}, 'vigilance.trier'), (${r.evaluateur!}, 'vigilance.evaluer'), (${r.pilote_signaux!}, 'vigilance.signaux'),
      (${r.admin_instances!}, 'administration.instances'), (${r.lecteur!}, 'vigilance.lire')`;
    await sql`insert into role_droit (role_id, droit) select id, 'homologation.mesures' from role where code = 'collaborateur_homologation'`;
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'bea@essai.invalid', 'Akpovi', 'Béa'), ('agents', 'eli@essai.invalid', 'Houngbo', 'Éli'),
        ('agents', 'pia@essai.invalid', 'Agossou', 'Pia'), ('agents', 'paul@essai.invalid', 'Zinsou', 'Paul'),
        ('agents', 'sec@essai.invalid', 'Dossou', 'Sec'), ('agents', 'admin@essai.invalid', 'Admin', 'Essai'),
        ('agents', 'lou@essai.invalid', 'Kiki', 'Lou'), ('agents', 'collab@essai.invalid', 'Adjovi', 'Collab')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.bea!}, ${r.trieur!}, '2026-01-01'), (${id.eli!}, ${r.evaluateur!}, '2026-01-01'), (${id.pia!}, ${r.pilote_signaux!}, '2026-01-01'),
      (${id.paul!}, ${r.pilote_signaux!}, '2026-01-01'), (${id.sec!}, ${r.secretariat_ctvps!}, '2026-01-01'),
      (${id.admin!}, ${r.admin_instances!}, '2026-01-01'), (${id.lou!}, ${r.lecteur!}, '2026-01-01')`;
    await sql`insert into affectation (compte_id, role_id, debut) select ${id.collab!}, id, '2026-01-01' from role where code = 'collaborateur_homologation'`;
    for (let i = 1; i <= 3; i++) {
      const [m] = await sql<{ id: string }[]>`insert into compte (espace, courriel, nom, prenom) values ('agents', ${`membre${i}@essai.invalid`}, ${`Membre${i}`}, 'Essai') returning id`;
      membres.push((await chargerCompte(sql, "bj", m!.id, JOUR))!);
    }
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;

    // Réglages de la vigilance : le CTVPS est saisi, et son avis est exigé avant toute mesure.
    const reglages = { ...PARAMETRE_EXEMPLE, comites: ["ctvps"], signaux: { ...PARAMETRE_EXEMPLE.signaux, avis_prealable: "ctvps" } };
    await sql`insert into parametre_vigilance (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(reglages)}, now())`;
    expect(await enregistrerInstance(cc(c.admin!), null, { code: "ctvps", libelle: "Comité technique de vigilance", sigle: "CTVPS", role_secretariat: "secretariat_ctvps", quorum: 2 })).toMatchObject({ ok: true });
    const [i] = await sql<{ id: string }[]>`select id from instance where code = 'ctvps'`;
    for (const [k, m] of membres.entries()) {
      expect(await ajouterMandat(cc(c.admin!), i!.id, { compte_id: m.id, qualite: k ? "membre" : "president", discipline: `Discipline ${k + 1}`, debut: "2026-01-01", fin: "2028-12-31" })).toEqual({ ok: true, documents: [] });
    }
    const fi = await ficheInstance(sql, c.admin!, "ctvps", JOUR);
    mandats.push(...membres.map((m) => fi.mandats.find((x) => x.compteId === m.id)!.id));

    // Le produit au référentiel, son AMM en vigueur ; l'homologation prête à ouvrir une mesure.
    const [o] = await sql<{ id: string }[]>`insert into organisation (types, raison_sociale, sigle) values (array['titulaire'], 'Laboratoire du signal', 'LABSIG') returning id`;
    const [p] = await sql<{ id: string }[]>`insert into produit (nom, titulaire_id, forme) values ('Amoxi Signal 500 mg', ${o!.id}, 'gélule') returning id`;
    produit = p!.id;
    const [a] = await sql<{ id: string }[]>`
      insert into autorisation (type, numero, organisation_id, produit_id, statut, delivree_le, expire_le, publiee_le)
      values ('amm', 'AMM-BJ-2024-0101', ${o!.id}, ${produit}, 'valide', '2024-01-10', '2029-01-09', '2024-01-15') returning id`;
    amm = a!.id;
    await publierCircuit(sql, { code: "homologation-mesure", fonction: "rs", libelle: "Homologation : mesures", definition: CIRCUIT_MESURE_EXEMPLE, compteId: id.collab! });
    const qui = { compteId: id.collab!, adresseIp: "192.0.2.93" };
    await ouvrirBrouillon(sql, qui);
    const homologation = structuredClone(PARAMETRE_HOMOLOGATION);
    for (const t of homologation.types) if (t.famille === "mesure") t.circuit = "homologation-mesure";
    await enregistrerBrouillon(sql, 1, homologation);
    await publierBrouillon(sql, qui, 1);

    // Trois cas valides sur le produit, triés vers l'évaluatrice Éli ; un quatrième reste à trier.
    const saisie = { canal: "fiche", declarant: "medecin", nature: "effet_indesirable", declarant_nom: "Dr Déclarant Fictif", declarant_contact: "centre@essai.invalid" };
    for (const e of ["Éruption bulleuse étendue après dix jours de traitement.", "Décollement cutané, hospitalisation.", "Atteinte des muqueuses et fièvre.", "Prurit isolé."]) {
      cas.push((await enregistrerCas(ctx("bea"), { ...saisie, contenu: contenu(e) })).numero);
    }
    for (const n of cas.slice(0, 3)) await trierCas(ctx("bea"), slugCas(n), { decision: "valide", nature: "effet_indesirable", grave: "oui", evaluateur: id.eli });
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("les droits : le droit des signaux ouvre ; le pilote (ou son suppléé) conduit ; l'évaluateur du cas rattache", () => {
    expect([peutOuvrirSignal(c.pia!), peutOuvrirSignal(c.eli!), peutOuvrirSignal(c.lou!)]).toEqual([true, false, false]);
    expect([peutPiloterSignal(c.pia!, id.pia!), peutPiloterSignal(c.paul!, id.pia!), peutPiloterSignal(c.eli!, id.eli!)]).toEqual([true, false, false]);
    expect([peutRattacherCas(c.eli!, id.eli!), peutRattacherCas(c.eli!, id.bea!), peutRattacherCas(c.paul!, null), peutRattacherCas(c.lou!, null)]).toEqual([true, false, true, false]);
  });

  it("ouverture : produit du référentiel, cas valides, numéro de l'année ; le pilote désigné est prévenu", async () => {
    const o = { produit, effet: "Nécrolyse épidermique toxique", code_meddra: "10044223", origine: "notifications", cas: [cas[0]!, cas[1]!] };
    await expect(ouvrirSignal(ctx("lou"), o)).rejects.toBeInstanceOf(Introuvable);
    await expect(ouvrirSignal(ctx("eli"), o)).rejects.toBeInstanceOf(Introuvable);
    await expect(ouvrirSignal(ctx("pia"), { ...o, produit: "00000000-0000-4000-8000-000000000000" })).rejects.toThrow(/référentiel/);
    await expect(ouvrirSignal(ctx("pia"), { ...o, cas: [cas[3]!] })).rejects.toThrow(/pas un cas valide/);
    await expect(ouvrirSignal(ctx("pia"), { ...o, cas: ["VIG 2026-9999"] })).rejects.toThrow(/n'existe pas/);
    await expect(ouvrirSignal(ctx("pia"), { ...o, pilote: id.eli })).rejects.toThrow(/ne pilote pas/);
    await expect(ouvrirSignal(ctx("pia"), { ...o, code_meddra: "1234" })).rejects.toThrow(/huit chiffres/);
    sig1 = (await ouvrirSignal(ctx("pia"), { ...o, cas: [cas[0]!, cas[1]!, cas[0]!] })).numero;
    expect(sig1).toBe("SIG 2026-01");
    sig2 = (await ouvrirSignal(ctx("pia"), { produit, effet: "Hépatite cholestatique", origine: "litterature", precision_origine: "Revue fictive, 2026", pilote: id.paul })).numero;
    expect(sig2).toBe("SIG 2026-02");
    expect(await titres("paul")).toEqual([`Signal ${sig2} : vous en êtes le pilote`]);
    expect(await titres("pia")).toEqual([]);

    const l = await listeSignaux(sql, c.lou!);
    expect(l.find((x) => x.numero === sig1)).toMatchObject({ titre: "Amoxi Signal 500 mg · Nécrolyse épidermique toxique", etat: "validation", nbCas: 2, pilote: "Pia Agossou" });
    await expect(listeSignaux(sql, c.collab!)).rejects.toBeInstanceOf(Introuvable);
    expect(await signauxAFaire(sql, c.pia!, JOUR)).toBe(1);
    expect(await signauxAFaire(sql, c.paul!, JOUR)).toBe(1);
  });

  it("seul le pilote valide ; le constat évolue ; un autre agent du droit change de pilote", async () => {
    await expect(validerSignal(ctx("paul"), slugSignal(sig1), {})).rejects.toBeInstanceOf(Introuvable);
    await expect(validerSignal(ctx("lou"), slugSignal(sig1), {})).rejects.toBeInstanceOf(Introuvable);
    await validerSignal(ctx("pia"), slugSignal(sig1), { constat: "Deux cas graves de nécrolyse en un mois, délai d'apparition cohérent." });
    await expect(validerSignal(ctx("pia"), slugSignal(sig1), {})).rejects.toThrow(/rechargez/);
    await mettreAJourConstat(ctx("pia"), slugSignal(sig1), { constat: "Trois cas graves de nécrolyse en un mois ; délai d'apparition cohérent ; aucun cas antérieur au Bénin." });
    await designerPilote(ctx("paul"), slugSignal(sig1), { pilote: id.paul });
    expect((await ficheSignal(sql, c.pia!, slugSignal(sig1))).droits.piloter).toBe(false);
    await designerPilote(ctx("paul"), slugSignal(sig1), { pilote: id.pia });
    expect(await titres("pia")).toEqual([`Signal ${sig1} : vous en êtes le pilote`]);
    await expect(designerPilote(ctx("eli"), slugSignal(sig1), { pilote: id.pia })).rejects.toBeInstanceOf(Introuvable);
    const f = await ficheSignal(sql, c.pia!, slugSignal(sig1));
    expect(f).toMatchObject({ etat: "analyse", constat: expect.stringContaining("Trois cas"), titulaire: "Laboratoire du signal", codeMeddra: "10044223" });
    expect(f.droits).toMatchObject({ piloter: true, valider: false, saisir: true, decider: false, deciderEmpeche: expect.stringContaining("avis du CTVPS") });
    expect((await ficheSignal(sql, c.lou!, slugSignal(sig1))).droits).toMatchObject({ piloter: false, saisir: false, designer: false });
  });

  it("cas rattachés depuis le signal ou depuis le cas ; un rattachement se défait avec un motif", async () => {
    await rattacherCas(ctx("pia"), slugSignal(sig1), { cas: cas[2]! });
    await expect(rattacherCas(ctx("pia"), slugSignal(sig1), { cas: cas[2]! })).rejects.toThrow(/déjà rattaché/);
    await expect(rattacherCasASignal(ctx("lou"), slugCas(cas[2]!), { signal: sig2 })).rejects.toBeInstanceOf(Introuvable);
    await rattacherCasASignal(ctx("eli"), slugCas(cas[2]!), { signal: sig2 });
    expect(await titres("paul")).toContain(`Signal ${sig2} : le cas ${cas[2]} y est rattaché`);
    const casId = (await sql<{ id: string }[]>`select id from cas_vigilance where numero = ${cas[2]!}`)[0]!.id;
    const vu = await signauxDuCas(sql, c.eli!, casId);
    expect(vu.lies.map((x) => x.numero)).toEqual([sig2, sig1]);
    expect(vu.ouverts).toEqual([]);
    await expect(detacherCas(ctx("paul"), slugSignal(sig2), { cas: cas[2]!, motif: "" })).rejects.toBeInstanceOf(ErreurMetier);
    await detacherCas(ctx("paul"), slugSignal(sig2), { cas: cas[2]!, motif: "Cas sans lien avec une atteinte hépatique." });
    await expect(detacherCas(ctx("paul"), slugSignal(sig2), { cas: cas[2]!, motif: "Encore." })).rejects.toThrow(/n'est pas rattaché/);
    expect((await ficheSignal(sql, c.pia!, slugSignal(sig1))).cas.map((x) => x.numero)).toEqual(cas.slice(0, 3));
    await expect(sql`delete from signal_cas`).rejects.toThrow();
  });

  it("l'avis du CTVPS est exigé avant toute mesure : saisine par le pilote, retrait tant que rien n'est inscrit", async () => {
    await expect(deciderMesure(ctx("pia"), slugSignal(sig1), { type: "information", description: "Mise à jour du RCP." })).rejects.toThrow(/avis du CTVPS avant toute mesure/);
    await expect(saisirInstanceSignal(ctx("pia"), slugSignal(sig1), { instance: "cnhps", question: "Avis." })).rejects.toThrow(/désignée/);
    await saisirInstanceSignal(ctx("pia"), slugSignal(sig1), { instance: "ctvps", question: "Le signal est-il confirmé ? Quelle mesure ?" });
    expect(await titres("sec")).toEqual([`Signal ${sig1} soumis au CTVPS : à inscrire à une séance`]);
    await expect(saisirInstanceSignal(ctx("pia"), slugSignal(sig1), { instance: "ctvps", question: "Encore." })).rejects.toThrow(/rechargez/);
    await expect(cloreSignal(ctx("pia"), slugSignal(sig1), { conclusion: "non_confirme", motif: "Rien." })).rejects.toThrow(/retirez d'abord la saisine/);
    await retirerSaisineSignal(ctx("pia"), slugSignal(sig1), { motif: "La question doit préciser la population concernée." });
    expect((await ficheSignal(sql, c.pia!, slugSignal(sig1))).etat).toBe("analyse");
    await saisirInstanceSignal(ctx("pia"), slugSignal(sig1), {
      instance: "ctvps",
      question: "Le signal de nécrolyse avec Amoxi Signal 500 mg est-il confirmé ? Quelle mesure pour les adultes ?",
    });
    expect((await listeSignaux(sql, c.pia!)).find((x) => x.numero === sig1)).toMatchObject({ etat: "avis", saisine: "saisine" });
  });

  it("en séance : le signal à l'ordre du jour, pilote rapporteur, avis dans les catégories des signaux, appliqué à la clôture", async () => {
    const r = await creerSeance(cc(c.sec!), "ctvps", { libelle: "Session 1 de 2027", date: SEANCE, debut: "09:00", fin: "12:00", forme: "en_ligne", visio: "https://visio.invalid/ctvps" });
    seanceId = (r as { id: string }).id;
    let f = await ficheSeance(sql, c.sec!, seanceId, JOUR);
    expect(f.casPrets).toEqual([expect.objectContaining({ numero: sig1, objet: "signal" })]);
    await inscrireCas(cc(c.sec!), seanceId, f.casPrets[0]!.saisineId);
    await expect(retirerSaisineSignal(ctx("pia"), slugSignal(sig1), { motif: "Plus utile." })).rejects.toThrow(/inscrit à une séance/);
    expect((await listeSignaux(sql, c.pia!)).find((x) => x.numero === sig1)?.saisine).toBe("inscrit");
    f = await ficheSeance(sql, c.sec!, seanceId, JOUR);
    expect(f.cas[0]).toMatchObject({ numero: sig1, objet: "signal", nature: "signal", rapporteurId: id.pia, methode: "Avis sur un signal" });

    expect(await envoyerConvocations(cc(c.sec!), seanceId)).toMatchObject({ ok: true });
    for (const m of membres) expect(await signerDeclaration(cc(m), seanceId, { conflits: [] })).toMatchObject({ ok: true, conflits: 0 });
    const v = await seanceDuMembre(sql, membres[1]!, seanceId);
    expect(v.cas[0]).toMatchObject({ numero: sig1, resume: { signal: { origine: expect.stringContaining("Cas reçus"), cas: 3 } } });
    expect(JSON.stringify(v)).not.toMatch(/Déclarant Fictif|centre@essai/);

    expect(await ouvrirSeance(cc(c.sec!, SEANCE), seanceId, { presents: mandats })).toMatchObject({ ok: true });
    const p = f.cas[0]!;
    expect(await arreterAvisCas(cc(c.sec!, SEANCE), p.id, { classification: "a1", conclusion: "x" })).toMatchObject({ ok: false });
    expect(
      await arreterAvisCas(cc(c.sec!, SEANCE), p.id, {
        classification: "confirme",
        conclusion: "Signal confirmé : nécrolyse épidermique toxique, lien plausible.",
        recommandation: "Modifier le RCP ; suspendre l'AMM le temps de la réévaluation.",
      }),
    ).toEqual({ ok: true, documents: [] });
    expect(await cloturerSeance(cc(c.sec!, SEANCE), seanceId)).toMatchObject({ ok: true, appliques: 1, reportes: 0 });
    expect(await titres("pia")).toContain(`Signal ${sig1} : avis du CTVPS (Signal confirmé : une mesure s'impose)`);
    const pv = await procesVerbal(sql, c.sec!, seanceId);
    expect(pv.contenu.cas).toEqual([expect.objectContaining({ numero: sig1, classification: "Signal confirmé : une mesure s'impose" })]);

    const fs = await ficheSignal(sql, c.pia!, slugSignal(sig1));
    expect(fs.comite.saisines[0]!.avis).toMatchObject({ classification: "confirme", date: SEANCE });
    expect(fs.droits).toMatchObject({ decider: true, surveiller: true, reprendre: true, saisir: false });
  });

  it("mesures : suivi daté ; la suspension vise l'AMM du produit et prévient l'homologation", async () => {
    await expect(deciderMesure(ctx("paul", APRES), slugSignal(sig1), { type: "information", description: "Mise à jour du RCP." })).rejects.toBeInstanceOf(Introuvable);
    await expect(deciderMesure(ctx("pia", APRES), slugSignal(sig1), { type: "inconnue", description: "x x x" })).rejects.toThrow(/réglages/);
    await expect(deciderMesure(ctx("pia", APRES), slugSignal(sig1), { type: "information", description: "Mise à jour.", echeance: "2027-01-31" })).rejects.toThrow(/passée/);
    suivi = (
      await deciderMesure(ctx("pia", APRES), slugSignal(sig1), {
        type: "information",
        description: "Ajouter la nécrolyse épidermique toxique aux effets indésirables du RCP et de la notice.",
        echeance: "2027-03-31",
      })
    ).id;
    await expect(deciderMesure(ctx("pia", APRES), slugSignal(sig1), { type: "suspension", description: "Suspendre l'AMM." })).rejects.toThrow(/choisissez-la/);
    suspension = (
      await deciderMesure(ctx("pia", APRES), slugSignal(sig1), { type: "suspension", autorisation: amm, description: "Suspendre l'AMM le temps de la réévaluation du rapport bénéfice/risque." })
    ).id;
    const n = (await notifs("collab")).find((x) => x.titre.includes(sig1))!;
    expect(n).toEqual({ titre: `Signal ${sig1} : « Suspension de l'AMM » demandée pour l'AMM AMM-BJ-2024-0101`, lien: `/dossiers/mesure/signal/${suspension}` });
    expect(await mesureATransmettre(sql, suspension)).toMatchObject({ signal: sig1, effet: "suspension", autorisationId: amm });
    expect(await mesureATransmettre(sql, suivi)).toBeNull();
    await expect(cloreSignal(ctx("pia", APRES), slugSignal(sig1), { conclusion: "confirme", motif: "Mesures prises." })).rejects.toThrow(/constatez-les/);
    await expect(constaterMesure(ctx("pia", APRES), slugSignal(sig1), suspension, { bilan: "AMM suspendue." })).rejects.toThrow(/ouvrez d'abord la mesure à l'homologation/);
  });

  it("l'homologation ouvre le dossier de suspension pour le signal : même AMM, même effet, une fois", async () => {
    const o = { typeCode: "suspension", autorisationId: amm, origine: `Vigilance, signal ${sig1}`, formulaire: { faits: "Signal confirmé par le CTVPS." }, mesureSignalId: suspension };
    const ctxH = { sql, compte: c.collab!, jour: APRES, adresseIp: "192.0.2.94" };
    await expect(ouvrirMesure(ctxH, { ...o, typeCode: "retrait" })).rejects.toThrow(/même effet/);
    await expect(ouvrirMesure(ctxH, { ...o, mesureSignalId: suivi })).rejects.toThrow(/autre AMM|même effet/);
    dossierSuspension = (await ouvrirMesure(ctxH, o)).numero;
    expect(await sql`select mesure_signal_id from demande_homologation h join dossier d on d.id = h.dossier_id where d.numero = ${dossierSuspension}`).toEqual([{ mesure_signal_id: suspension }]);
    expect(await mesureATransmettre(sql, suspension)).toBeNull();
    expect(await titres("pia")).toContain(`Signal ${sig1} : dossier ${dossierSuspension} ouvert à l'homologation (« Suspension de l'AMM »)`);
    const m = (await ficheSignal(sql, c.pia!, slugSignal(sig1))).mesures.find((x) => x.id === suspension)!;
    expect(m).toMatchObject({ dossier: { numero: dossierSuspension, statut: "en_cours" }, enPlace: false, autorisation: { numero: "AMM-BJ-2024-0101" } });
    await expect(annulerMesure(ctx("pia", APRES), slugSignal(sig1), suspension, { motif: "Finalement non." })).rejects.toThrow(/s'abandonne d'abord là/);
    await expect(constaterMesure(ctx("pia", APRES), slugSignal(sig1), suspension, { bilan: "AMM suspendue." })).rejects.toThrow(new RegExp(`acte du dossier ${dossierSuspension}`));
    await expect(sql`update demande_homologation set mesure_signal_id = null where mesure_signal_id = ${suspension}`).rejects.toThrow();
  });

  it("échéancier : la mesure en retard est signalée une fois ; la mise en œuvre se constate, la suspension sur l'AMM", async () => {
    expect(await escaladerSignaux(sql, "2027-03-31")).toBe(0);
    expect(await escaladerSignaux(sql, "2027-04-01")).toBe(1);
    expect(await escaladerSignaux(sql, "2027-04-02")).toBe(0);
    expect(await titres("pia")).toContain(`Signal ${sig1} : « Modification du RCP et de la notice » n'est pas mise en œuvre à son échéance`);
    await constaterMesure(ctx("pia", "2027-04-02"), slugSignal(sig1), suivi, { bilan: "RCP et notice mis à jour, publiés le 01/04/2027." });
    await expect(constaterMesure(ctx("pia", "2027-04-02"), slugSignal(sig1), suivi, { bilan: "Encore." })).rejects.toThrow(/déjà mise en œuvre/);
    // L'acte de suspension est signé (parcours éprouvé par les tests de l'homologation) : l'AMM est suspendue.
    await sql`update autorisation set statut = 'suspendue' where id = ${amm}`;
    await constaterMesure(ctx("pia", "2027-04-02"), slugSignal(sig1), suspension, { bilan: "AMM suspendue par l'acte signé ; titulaire notifié." });
    await expect(sql`update mesure_signal set bilan = 'autre' where id = ${suivi}`).rejects.toThrow();
    await expect(sql`delete from mesure_signal`).rejects.toThrow();
  });

  it("clôture : confirmé après les mesures ; le signal clos ne change plus", async () => {
    await expect(cloreSignal(ctx("pia", "2027-04-02"), slugSignal(sig1), { conclusion: "non_confirme", motif: "Rien." })).rejects.toThrow(/se clôt comme confirmé/);
    await cloreSignal(ctx("pia", "2027-04-02"), slugSignal(sig1), { conclusion: "confirme", motif: "Signal confirmé ; RCP modifié et AMM suspendue." });
    await expect(mettreAJourConstat(ctx("pia", "2027-04-02"), slugSignal(sig1), { constat: "Encore un mot." })).rejects.toThrow(/clos/);
    await expect(rattacherCasASignal(ctx("eli", "2027-04-02"), slugCas(cas[0]!), { signal: sig1 })).rejects.toThrow(/clos/);
    await expect(sql`update signal_vigilance set titre = 'Autre titre' where numero = ${sig1}`).rejects.toThrow();
    await expect(sql`delete from signal_vigilance`).rejects.toThrow();
    expect(await gestes(sig1)).toEqual([
      "ouverture", "validation", "analyse", "pilote", "pilote", "rattachement", "saisine", "saisine_retiree", "saisine", "inscription",
      "avis_comite", "mesure", "mesure", "transmission", "escalade", "mesure_appliquee", "mesure_appliquee", "cloture",
    ]);
    expect((await ficheSignal(sql, c.lou!, slugSignal(sig1))).droits).toMatchObject({ piloter: false, clore: false });
  });

  it("surveillance prolongée jusqu'à un point daté, signalé une fois ; reprise ; clôture non confirmée", async () => {
    await expect(surveillerSignal(ctx("paul"), slugSignal(sig2), { revoir_le: "2027-06-10", motif: "x x x" })).rejects.toThrow(/rechargez/);
    await validerSignal(ctx("paul"), slugSignal(sig2), {});
    await expect(surveillerSignal(ctx("paul"), slugSignal(sig2), { revoir_le: JOUR, motif: "Attendre." })).rejects.toThrow(/après aujourd'hui/);
    await surveillerSignal(ctx("paul"), slugSignal(sig2), { revoir_le: "2027-06-10", motif: "Un seul cas publié : attendre les notifications du semestre." });
    expect(await escaladerSignaux(sql, "2027-06-09")).toBe(0);
    expect(await escaladerSignaux(sql, "2027-06-10")).toBe(1);
    expect(await escaladerSignaux(sql, "2027-06-11")).toBe(0);
    expect(await titres("paul")).toContain(`Signal ${sig2} : le point de surveillance est atteint`);
    expect(await signauxAFaire(sql, c.paul!, "2027-06-10")).toBe(1);
    await reprendreSignal(ctx("paul", "2027-06-10"), slugSignal(sig2), { motif: "Aucun cas nouveau en six mois." });
    await surveillerSignal(ctx("paul", "2027-06-10"), slugSignal(sig2), { revoir_le: "2027-12-10", motif: "Un semestre encore." });
    expect(await escaladerSignaux(sql, "2027-12-10")).toBe(1);
    await reprendreSignal(ctx("paul", "2027-12-10"), slugSignal(sig2), { motif: "Toujours aucun cas nouveau." });
    await cloreSignal(ctx("paul", "2027-12-10"), slugSignal(sig2), { conclusion: "non_confirme", motif: "Aucun cas nouveau en un an : signal non confirmé." });
    expect((await listeSignaux(sql, c.lou!)).map((x) => [x.numero, x.etat, x.conclusion])).toEqual([
      [sig2, "clos", "non_confirme"],
      [sig1, "clos", "confirme"],
    ]);
  });

  it("le journal ne reprend ni le constat ni le contenu des cas ; il reste intègre", async () => {
    const j = await sql<{ details: Record<string, unknown> }[]>`select details from evenement where entite = 'signal_vigilance'`;
    expect(j.length).toBeGreaterThan(20);
    expect(JSON.stringify(j)).not.toMatch(/nécrolyse|Trois cas|Déclarant/i);
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
