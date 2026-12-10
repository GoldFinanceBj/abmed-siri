import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, peutConduireInvestigation, peutRendreInvestigation, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import {
  ajouterMandat,
  cloturerSeance,
  creerSeance,
  enregistrerInstance,
  envoyerConvocations,
  ficheSeance,
  ficheInstance,
  ouvrirSeance,
  procesVerbal,
  seanceDuMembre,
  signerDeclaration,
  type ContexteCommission,
} from "@/modules/homologation/commission";
import { articles } from "@/modules/homologation/commission-regles";
import { cloreCas, enregistrerCas, evaluerCas, listeCas, trierCas, type ContexteVigilance } from "@/modules/vigilance/cas";
import { schemaContenu } from "@/modules/vigilance/cas-regles";
import {
  annulerInvestigation,
  arreterAvisCas,
  comiteDuCas,
  designerEnqueteur,
  escaladerInvestigations,
  etatComite,
  inscrireCas,
  modifierPointCas,
  ouvrirInvestigation,
  rendreInvestigation,
  retirerPointCas,
  retirerSaisine,
  saisirComite,
} from "@/modules/vigilance/comites";
import { classificationDuCas, controlerAvisCas, controlerRapport, empecheClore, schemaRapportInvestigation } from "@/modules/vigilance/comites-regles";
import { controlerParametre, PARAMETRE_EXEMPLE } from "@/modules/vigilance/regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// MAPI et comités de vigilance (migration 0031, VIG-05, ACC-03) : règles
// pures (rapport d'investigation, classification, avis), puis le parcours
// sur une base réelle — investigation d'une MAPI (enquêteur, rapport figé,
// annulation, escalade), saisine du CTVPS, inscription à une séance,
// déclaration d'intérêts, avis arrêté en séance au quorum des membres sans
// lien, clôture qui l'applique au cas, procès-verbal, journal.

const JOUR = "2026-12-10";
const SEANCE = "2027-01-28";

const rapport = (x: object = {}) => ({
  equipe: "Équipe de zone sanitaire fictive",
  debut: "2026-12-08",
  vaccination: { date: "2026-12-05", lieu: "Centre de santé fictif", cadre: "routine" },
  vaccins: [{ nom: "Vaccin fictif DTC", lot: "VF2611", fabricant: null, peremption: "2027-06-30", diluant_lot: null }],
  chaine_froid: "conforme",
  pratiques: "conforme",
  vaccines_meme_lot: 40,
  autres_cas: 0,
  constats: "Fièvre élevée et convulsions le soir même ; chaîne du froid et pratiques vérifiées, sans écart ; aucun autre cas parmi les quarante enfants vaccinés.",
  hypothese: "produit",
  ...x,
});

const contenu = (x: object = {}) =>
  schemaContenu.parse({
    patient: { sexe: "M", age: 6, unite_age: "annee" },
    produits: [{ role: "suspect", nom: "Vaccin fictif DTC", lot: "VF2611", dose: 2, debut: "2026-12-05" }],
    effets: [{ description: "Fièvre élevée et convulsions le soir de la vaccination.", debut: "2026-12-05", criteres: ["hospitalisation"], issue: "retabli" }],
    lieu: "Centre de santé fictif",
    ...x,
  });

describe("règles des MAPI et des comités", () => {
  it("le rapport d'investigation : ce qui doit être dit, et dans l'ordre des jours", () => {
    const r = schemaRapportInvestigation.parse(rapport());
    expect(controlerRapport(r, JOUR)).toBeNull();
    expect(schemaRapportInvestigation.safeParse(rapport({ vaccins: [] })).success).toBe(false);
    expect(schemaRapportInvestigation.safeParse(rapport({ chaine_froid: "non_conforme" })).error?.issues[0]?.message).toMatch(/chaîne du froid/);
    expect(schemaRapportInvestigation.safeParse(rapport({ autres_cas: 41 })).error?.issues[0]?.message).toMatch(/dépasser/);
    expect(controlerRapport(schemaRapportInvestigation.parse(rapport({ debut: "2026-12-11" })), JOUR)).toMatch(/futur/);
    expect(controlerRapport(schemaRapportInvestigation.parse(rapport({ debut: "2026-12-04" })), JOUR)).toMatch(/après la vaccination/);
    const perime = rapport({ vaccins: [{ nom: "Vaccin fictif DTC", lot: "VF2401", peremption: "2026-11-30" }] });
    expect(controlerRapport(schemaRapportInvestigation.parse(perime), JOUR)).toMatch(/périmé/);
    expect(controlerRapport(schemaRapportInvestigation.parse({ ...perime, pratiques: "non_conforme", pratiques_constat: "Lot périmé en service." }), JOUR)).toBeNull();
  });

  it("classification d'une MAPI selon les réglages ; avis de l'instance ; ce qui empêche de clore", () => {
    expect(classificationDuCas("mapi", PARAMETRE_EXEMPLE).methode).toBe("OMS 2018 (MAPI)");
    expect(classificationDuCas("effet_indesirable", PARAMETRE_EXEMPLE)).toBe(PARAMETRE_EXEMPLE.imputabilite);
    const k = classificationDuCas("mapi", PARAMETRE_EXEMPLE);
    expect(controlerAvisCas({ classification: "a1", conclusion: "Réaction liée au vaccin, attendue." }, k)).toEqual({
      ok: true,
      avis: { code: "a1", libelle: "A1 · Réaction liée au produit vaccinal", conclusion: "Réaction liée au vaccin, attendue.", recommandation: null },
    });
    expect(controlerAvisCas({ classification: "probable", conclusion: "Imputable." }, k)).toMatchObject({ ok: false, erreur: expect.stringContaining("inconnue") });
    expect(controlerAvisCas({ classification: "a1", conclusion: "" }, k)).toMatchObject({ ok: false });
    expect(empecheClore({ investigation: true, saisine: false })).toMatch(/investigation/);
    expect(empecheClore({ investigation: false, saisine: true })).toMatch(/instance/);
    expect(empecheClore({ investigation: false, saisine: false })).toBeNull();
    const double = { ...PARAMETRE_EXEMPLE, mapi: { ...PARAMETRE_EXEMPLE.mapi, categories: [...PARAMETRE_EXEMPLE.mapi.categories, { code: "a1", libelle: "Autre" }] } };
    expect(controlerParametre(double)).toMatchObject({ ok: false });
    expect(controlerParametre({ ...PARAMETRE_EXEMPLE, comites: ["ctvps", "ctvps"] })).toMatchObject({ ok: false });
  });

  it("l'article suit le nom de l'instance : du CTVPS, de la CNHPS, de l'… devant une voyelle", () => {
    expect(articles({ sigle: "CTVPS", libelle: "Comité technique de vigilance" })).toEqual({ le: "le CTVPS", de: "du CTVPS", a: "au CTVPS" });
    expect(articles({ sigle: "CNHPS", libelle: "Commission nationale d'homologation" })).toEqual({ le: "la CNHPS", de: "de la CNHPS", a: "à la CNHPS" });
    expect(articles({ sigle: "CSM", libelle: "  Conseil scientifique" }).de).toBe("du CSM");
    expect(articles({ sigle: "AEM", libelle: "Assemblée des experts" }).a).toBe("à l'AEM");
    expect(articles({ sigle: "CTVPS" }).de).toBe("de l'instance CTVPS");
  });
});

describe.skipIf(!ESSAI_PG_URL)("MAPI et comités (base réelle)", () => {
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  const membres: Compte[] = [];
  const mandats: string[] = [];
  let mapi = "";
  let autre = "";
  let seanceId = "";
  const ctx = (k: string, jour = JOUR): ContexteVigilance => ({ sql, compte: c[k]!, jour, adresseIp: "192.0.2.81" });
  const cc = (compte: Compte, jour = JOUR): ContexteCommission => ({ sql, compte, jour, adresseIp: "192.0.2.82" });
  const notifs = async (k: string) => (await sql<{ titre: string }[]>`select titre from notification where compte_id = ${id[k]!} order by cree_le, titre`).map((x) => x.titre);
  const casId = async (numero: string) => (await sql<{ id: string }[]>`select id from cas_vigilance where numero = ${numero}`)[0]!.id;
  const slug = (numero: string) => numero.replace("VIG ", "");

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_vigilance_comites");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('trieur', 'Responsable de la vigilance', 'agent', 'agents'), ('evaluateur', 'Évaluateur', 'agent', 'agents'),
        ('secretariat_ctvps', 'Secrétariat du CTVPS', 'agent', 'agents'), ('admin_instances', 'Administration des instances', 'administration', 'agents'),
        ('lecteur', 'Lecteur', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.trieur!}, 'vigilance.trier'), (${r.evaluateur!}, 'vigilance.evaluer'), (${r.admin_instances!}, 'administration.instances'), (${r.lecteur!}, 'vigilance.lire')`;
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'bea@essai.invalid', 'Akpovi', 'Béa'), ('agents', 'eli@essai.invalid', 'Houngbo', 'Éli'),
        ('agents', 'ines@essai.invalid', 'Sossou', 'Inès'), ('agents', 'sec@essai.invalid', 'Dossou', 'Sec'),
        ('agents', 'admin@essai.invalid', 'Admin', 'Essai'), ('agents', 'lou@essai.invalid', 'Kiki', 'Lou')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.bea!}, ${r.trieur!}, '2026-01-01'), (${id.eli!}, ${r.evaluateur!}, '2026-01-01'), (${id.ines!}, ${r.evaluateur!}, '2026-01-01'),
      (${id.sec!}, ${r.secretariat_ctvps!}, '2026-01-01'), (${id.admin!}, ${r.admin_instances!}, '2026-01-01'), (${id.lou!}, ${r.lecteur!}, '2026-01-01')`;
    for (let i = 1; i <= 4; i++) {
      const [m] = await sql<{ id: string }[]>`insert into compte (espace, courriel, nom, prenom) values ('agents', ${`membre${i}@essai.invalid`}, ${`Membre${i}`}, 'Essai') returning id`;
      membres.push((await chargerCompte(sql, "bj", m!.id, JOUR))!);
    }
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;
    await sql`insert into parametre_vigilance (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json({ ...PARAMETRE_EXEMPLE, comites: ["ctvps"] })}, now())`;

    // Le CTVPS, ses quatre membres, quorum de trois.
    expect(await enregistrerInstance(cc(c.admin!), null, { code: "ctvps", libelle: "Comité technique de vigilance", sigle: "CTVPS", role_secretariat: "secretariat_ctvps", quorum: 3 })).toMatchObject({ ok: true });
    const [i] = await sql<{ id: string }[]>`select id from instance where code = 'ctvps'`;
    for (const [k, m] of membres.entries()) {
      expect(await ajouterMandat(cc(c.admin!), i!.id, { compte_id: m.id, qualite: k ? "membre" : "president", discipline: `Discipline ${k + 1}`, debut: "2026-01-01", fin: "2028-12-31" })).toEqual({ ok: true, documents: [] });
    }
    const fi = await ficheInstance(sql, c.admin!, "ctvps", JOUR);
    mandats.push(...membres.map((m) => fi.mandats.find((x) => x.compteId === m.id)!.id));

    // Deux MAPI graves, triées vers l'évaluatrice Éli ; un effet indésirable non vaccinal.
    const saisie = { canal: "fiche", declarant: "medecin", nature: "mapi", declarant_nom: "Dr Déclarant Fictif", declarant_contact: "centre.fictif@essai.invalid" };
    mapi = (await enregistrerCas(ctx("bea"), { ...saisie, contenu: contenu() })).numero;
    autre = (await enregistrerCas(ctx("bea"), { ...saisie, contenu: contenu({ patient: { sexe: "F", age: 2, unite_age: "annee" } }) })).numero;
    for (const n of [mapi, autre]) await trierCas(ctx("bea"), slug(n), { decision: "valide", nature: "mapi", grave: "oui", evaluateur: id.eli });
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("les droits : le tri et l'évaluateur du cas conduisent l'investigation ; l'enquêteur rend son rapport", () => {
    expect([peutConduireInvestigation(c.bea!, id.eli!), peutConduireInvestigation(c.eli!, id.eli!), peutConduireInvestigation(c.ines!, id.eli!), peutConduireInvestigation(c.lou!, id.eli!)]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect([peutRendreInvestigation(c.ines!, id.eli!, id.ines!), peutRendreInvestigation(c.lou!, id.eli!, id.ines!), peutRendreInvestigation(c.eli!, id.eli!, id.ines!)]).toEqual([true, false, true]);
  });

  it("l'investigation d'une MAPI : enquêteur prévenu, une seule à la fois, le cas ne se clôt pas", async () => {
    await expect(ouvrirInvestigation(ctx("lou"), slug(mapi), { enqueteur: id.ines })).rejects.toBeInstanceOf(Introuvable);
    await expect(ouvrirInvestigation(ctx("eli"), slug(mapi), { enqueteur: id.sec })).rejects.toThrow(/enquêteur/);
    await ouvrirInvestigation(ctx("eli"), slug(mapi), { enqueteur: id.ines, consignes: "Vérifier la chaîne du froid du centre et les autres enfants du même lot." });
    await expect(ouvrirInvestigation(ctx("bea"), slug(mapi), { enqueteur: id.ines })).rejects.toThrow(/déjà en cours/);
    expect(await notifs("ines")).toEqual([`Cas ${mapi} : investigation de la MAPI à rendre avant le 17/12/2026`]);
    const [i] = await sql<{ rendre_avant: string }[]>`select rendre_avant::text from investigation_mapi`;
    expect(i!.rendre_avant).toBe("2026-12-17");
    expect((await listeCas(sql, c.eli!)).find((x) => x.numero === mapi)?.attente).toBe("investigation");

    await evaluerCas(ctx("eli"), slug(mapi), {
      version: 1,
      criteres: ["hospitalisation"],
      codage: [{ effet: 0, terme: "Convulsion fébrile", code: null }],
      imputabilite: [{ produit: 0, effet: 0, categorie: "probable" }],
      avis: "Convulsions fébriles le soir de la vaccination, évolution favorable.",
    });
    await expect(cloreCas(ctx("eli"), slug(mapi))).rejects.toThrow(/investigation est en cours/);
  });

  it("le rapport rendu ne change plus ; l'évaluatrice est prévenue", async () => {
    await expect(rendreInvestigation(ctx("lou"), slug(mapi), rapport())).rejects.toBeInstanceOf(Introuvable);
    await expect(rendreInvestigation(ctx("ines"), slug(mapi), rapport({ debut: "2026-12-11" }))).rejects.toBeInstanceOf(ErreurMetier);
    await rendreInvestigation(ctx("ines"), slug(mapi), rapport());
    expect(await notifs("eli")).toContain(`Cas ${mapi} : le rapport d'investigation est rendu`);
    await expect(sql`update investigation_mapi set rapport = '{}'::jsonb where cas_id = ${await casId(mapi)}`).rejects.toThrow();
    await expect(sql`delete from investigation_mapi`).rejects.toThrow();
    const e = await etatComite(sql, await casId(mapi));
    expect(e.investigation).toBeNull();
    expect(e.investigations[0]).toMatchObject({ enqueteur: "Inès Sossou", renduePar: "Inès Sossou", rapport: { hypothese: "produit", vaccins: [{ lot: "VF2611" }] } });
  });

  it("autre enquêteur, annulation motivée, escalade une fois par échéance", async () => {
    await ouvrirInvestigation(ctx("bea"), slug(autre), { enqueteur: id.eli });
    await designerEnqueteur(ctx("bea"), slug(autre), { enqueteur: id.ines });
    expect(await escaladerInvestigations(sql, "2026-12-17")).toBe(0);
    expect(await escaladerInvestigations(sql, "2026-12-18")).toBe(1);
    expect(await escaladerInvestigations(sql, "2026-12-19")).toBe(0);
    expect(await notifs("bea")).toContain(`Cas ${autre} : le délai de l'investigation est dépassé`);
    await expect(annulerInvestigation(ctx("bea"), slug(autre), { motif: "" })).rejects.toBeInstanceOf(ErreurMetier);
    await annulerInvestigation(ctx("bea"), slug(autre), { motif: "Le centre de santé a déjà conduit l'enquête : rapport reçu par courrier." });
    const gestes = await sql<{ nature: string }[]>`select nature from geste_cas where cas_id = ${await casId(autre)} order by ordre`;
    expect(gestes.map((g) => g.nature)).toEqual(expect.arrayContaining(["investigation", "escalade", "investigation_annulee"]));
  });

  it("la saisine du CTVPS : par l'évaluatrice du cas, vers une instance désignée, une à la fois", async () => {
    const k = await comiteDuCas(sql, c.eli!, { id: await casId(mapi), nature: "mapi", etat: "evaluation", evaluateurId: id.eli!, validele: new Date() }, JOUR);
    expect(k.droits).toMatchObject({ ouvrir: true, saisir: true, retirer: false });
    expect(k.instances).toEqual([{ code: "ctvps", sigle: "CTVPS", libelle: "Comité technique de vigilance" }]);
    await expect(saisirComite(ctx("ines"), slug(mapi), { instance: "ctvps", question: "Classer la MAPI." })).rejects.toBeInstanceOf(Introuvable);
    await expect(saisirComite(ctx("eli"), slug(mapi), { instance: "cnhps", question: "Classer la MAPI." })).rejects.toThrow(/désignée/);
    await saisirComite(ctx("eli"), slug(mapi), { instance: "ctvps", question: "Classer cette MAPI et dire si le lot VF2611 doit rester en service." });
    await expect(saisirComite(ctx("eli"), slug(mapi), { instance: "ctvps", question: "Encore." })).rejects.toThrow(/attend déjà/);
    expect(await notifs("sec")).toEqual([`Cas ${mapi} soumis au CTVPS : à inscrire à une séance`]);
    await expect(cloreCas(ctx("eli"), slug(mapi))).rejects.toThrow(/avis d'une instance/);
  });

  it("le secrétariat inscrit le cas ; la saisine ne se retire plus ; rapporteur parmi l'évaluatrice et l'enquêtrice", async () => {
    const r = await creerSeance(cc(c.sec!), "ctvps", { libelle: "Session 1 de 2027", date: SEANCE, debut: "09:00", fin: "12:00", forme: "en_ligne", visio: "https://visio.invalid/ctvps" });
    expect(r).toMatchObject({ ok: true });
    seanceId = (r as { id: string }).id;
    let f = await ficheSeance(sql, c.sec!, seanceId, JOUR);
    expect(f.casPrets.map((x) => x.numero)).toEqual([mapi]);
    await inscrireCas(cc(c.sec!), seanceId, f.casPrets[0]!.saisineId);
    await expect(inscrireCas(cc(c.sec!), seanceId, f.casPrets[0]!.saisineId)).rejects.toThrow(/déjà inscrit/);
    await expect(retirerSaisine(ctx("eli"), slug(mapi), { motif: "Plus utile." })).rejects.toThrow(/inscrit à une séance/);
    expect((await listeCas(sql, c.eli!)).find((x) => x.numero === mapi)?.attente).toBe("inscrit");

    f = await ficheSeance(sql, c.sec!, seanceId, JOUR);
    const p = f.cas[0]!;
    expect(p).toMatchObject({ numero: mapi, rapporteurId: id.eli, methode: "OMS 2018 (MAPI)" });
    expect(p.rapporteurs.map((x) => x.code)).toEqual(expect.arrayContaining([id.eli, id.ines, id.sec]));
    expect(await modifierPointCas(cc(c.sec!), p.id, { rapporteur: membres[0]!.id })).toMatchObject({ ok: false, erreurs: { rapporteur: expect.any(String) } });
    expect(await modifierPointCas(cc(c.sec!), p.id, { rapporteur: id.ines, synthese: "Investigation rendue : pas d'écart de chaîne du froid ; aucun autre cas sur quarante enfants." })).toEqual({ ok: true, documents: [] });
    expect(f.seance.points).toBe(1);
  });

  it("les convocations ; le membre déclare ses liens et ne lit que le résumé, sans identité", async () => {
    expect(await envoyerConvocations(cc(c.sec!), seanceId)).toMatchObject({ ok: true });
    expect(await notifs("ines")).toEqual(expect.arrayContaining([expect.stringContaining("CTVPS")]));
    let v = await seanceDuMembre(sql, membres[0]!, seanceId);
    expect(v.cas).toEqual([expect.objectContaining({ numero: mapi, aDeclarer: true, resume: null, produits: "Vaccin fictif DTC" })]);
    expect(await signerDeclaration(cc(membres[0]!), seanceId, { conflits: [v.cas[0]!.casId!], precisions: "Ancien consultant du fabricant." })).toMatchObject({ ok: true, conflits: 1 });
    for (const m of membres.slice(1)) expect(await signerDeclaration(cc(m), seanceId, { conflits: [] })).toMatchObject({ ok: true, conflits: 0 });
    v = await seanceDuMembre(sql, membres[0]!, seanceId);
    expect(v.cas[0]).toMatchObject({ conflit: true, resume: null, question: null });
    v = await seanceDuMembre(sql, membres[1]!, seanceId);
    expect(v.cas[0]).toMatchObject({ conflit: false, question: expect.stringContaining("VF2611"), resume: { patient: "masculin, 6 ans", investigation: { hypothese: expect.any(String) } } });
    expect(JSON.stringify(v)).not.toMatch(/Déclarant Fictif|centre\.fictif/);
  });

  it("en séance : l'avis s'arrête au quorum des membres sans lien, dans la classification des MAPI", async () => {
    const p = (await ficheSeance(sql, c.sec!, seanceId, JOUR)).cas[0]!;
    await expect(arreterAvisCas(cc(c.sec!), p.id, { classification: "a1", conclusion: "Réaction attendue." })).rejects.toThrow(/en séance/);
    expect(await ouvrirSeance(cc(c.sec!, SEANCE), seanceId, { presents: mandats })).toEqual({ ok: true, documents: [], dossiers: 0 });
    await expect(arreterAvisCas(cc(membres[1]!, SEANCE), p.id, { classification: "a1", conclusion: "x" })).rejects.toBeInstanceOf(Introuvable);
    expect(await arreterAvisCas(cc(c.sec!, SEANCE), p.id, { classification: "probable", conclusion: "Imputable." })).toMatchObject({ ok: false, erreurs: { avis: expect.stringContaining("inconnue") } });
    expect(await arreterAvisCas(cc(c.sec!, SEANCE), p.id, { classification: "a2", conclusion: "Réaction liée au vaccin." })).toEqual({ ok: true, documents: [] });
    expect(
      await arreterAvisCas(cc(c.sec!, SEANCE), p.id, {
        classification: "a1",
        conclusion: "Réaction liée au produit vaccinal, attendue (convulsion fébrile) ; pas de défaut de qualité.",
        recommandation: "Maintenir le lot VF2611 ; rappeler la conduite à tenir en cas de fièvre.",
      }),
    ).toEqual({ ok: true, documents: [] });
    const f = await ficheSeance(sql, c.sec!, seanceId, SEANCE);
    expect(f.cas[0]).toMatchObject({ votants: 3, deports: ["Essai Membre1"], classification: "a1" });
    await expect(retirerPointCas(cc(c.sec!, SEANCE), p.id, "Reporté.")).rejects.toThrow(/avis est arrêté/);
  });

  it("la clôture applique l'avis au cas, prévient l'évaluatrice, et le procès-verbal le reprend ; le cas se clôt", async () => {
    expect(await cloturerSeance(cc(c.sec!, SEANCE), seanceId)).toMatchObject({ ok: true, appliques: 1, reportes: 0 });
    const e = await etatComite(sql, await casId(mapi));
    expect(e.saisine).toBeNull();
    expect(e.saisines[0]!.avis).toMatchObject({ classification: "a1", libelle: "A1 · Réaction liée au produit vaccinal", date: SEANCE });
    expect((await listeCas(sql, c.eli!)).find((x) => x.numero === mapi)).toMatchObject({ attente: null, avisComite: "A1 · Réaction liée au produit vaccinal" });
    expect((await notifs("eli")).some((t) => t.includes("CTVPS"))).toBe(true);
    const pv = await procesVerbal(sql, c.sec!, seanceId);
    expect(pv.contenu.cas).toEqual([
      expect.objectContaining({ numero: mapi, classification: "A1 · Réaction liée au produit vaccinal", deports: ["Essai Membre1"], recommandation: expect.stringContaining("VF2611"), retrait: null }),
    ]);
    expect(JSON.stringify(pv.contenu)).not.toMatch(/Déclarant Fictif|centre\.fictif/);
    await expect(sql`update point_vigilance set classification = 'c' where seance_id = ${seanceId}`).rejects.toThrow();
    await expect(sql`update saisine_comite set avis_le = null`).rejects.toThrow();
    await cloreCas(ctx("eli"), slug(mapi));
    const gestes = (await sql<{ nature: string }[]>`select nature from geste_cas where cas_id = ${await casId(mapi)} order by ordre`).map((g) => g.nature);
    expect(gestes).toEqual(expect.arrayContaining(["investigation", "investigation_rendue", "saisine", "inscription", "avis_comite", "cloture"]));
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
