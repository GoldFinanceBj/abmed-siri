import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { chargerCompte, peutEvaluerCas, peutSaisirCas, peutTrierCas, peutVoirDeclarant, peutVoirVigilance, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import {
  ajouterInformation,
  casDuPortail,
  cloreCas,
  completerDepuisPortail,
  compteursCas,
  declarerDepuisPortail,
  demanderComplement,
  deposerDeclarationPublique,
  DECLARATIONS_PAR_HEURE,
  designerEvaluateur,
  enregistrerCas,
  escaladerCas,
  evaluateursAuChoix,
  evaluerCas,
  ficheCas,
  ficheCasPortail,
  fusionnerCas,
  listeCas,
  prendreCas,
  suiviCas,
  trierCas,
  type ContexteVigilance,
} from "@/modules/vigilance/cas";
import {
  contenuDeLaDeclaration,
  controlerContenu,
  controlerEvaluation,
  criteresMinimaux,
  echeanceCas,
  numeroDeSaisie,
  ressemblance,
  schemaContenu,
  schemaDeclarationPublique,
  schemaTri,
  type Contenu,
} from "@/modules/vigilance/cas-regles";
import { controlerParametre, PARAMETRE_EXEMPLE } from "@/modules/vigilance/regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Cas de vigilance (migration 0030, VIG-01 à VIG-04) : règles pures, puis le
// parcours sur une base réelle — guichet public (numéro, code de suivi,
// limite par adresse), saisie par un agent, portail du titulaire, droits,
// tri (information demandée, valide, non retenu), doublons et fusion,
// évaluation de la dernière version, clôture, réouverture, escalades,
// immuabilité et journal.

const JOUR = "2026-12-10";
const declaration = (x: object = {}) => ({
  declarant: "patient",
  produit: "Amoxifictif 500 mg",
  lot: "AX2611",
  effet: "Éruption cutanée et démangeaisons deux jours après le début du traitement.",
  debut: "2026-12-07",
  criteres: [],
  sexe: "F",
  age: "34",
  unite_age: "",
  lieu: "Cotonou",
  declarant_nom: "Déclarante Fictive",
  declarant_contact: "+229 00 00 00 01",
  ...x,
});
const contenu = (x: Partial<z.input<typeof schemaContenu>> = {}): Contenu =>
  schemaContenu.parse({
    patient: { sexe: "M", age: 6, unite_age: "annee" },
    produits: [{ role: "suspect", nom: "Vaccin fictif DTC", lot: "VF2611", dose: 2 }],
    effets: [{ description: "Fièvre élevée et convulsions le soir de la vaccination.", debut: "2026-12-05", criteres: ["hospitalisation"], issue: "retabli" }],
    ...x,
  });

describe("règles des cas de vigilance", () => {
  it("la déclaration publique devient une première version", () => {
    const d = schemaDeclarationPublique.parse(declaration());
    expect(d).toMatchObject({ declarant: "patient", nature: "effet_indesirable", age: 34, unite_age: null, lot: "AX2611" });
    const c = contenuDeLaDeclaration(d);
    expect(c.patient).toMatchObject({ sexe: "F", age: 34, unite_age: "annee", initiales: null });
    expect(c.produits).toEqual([expect.objectContaining({ role: "suspect", nom: "Amoxifictif 500 mg", lot: "AX2611", autorisation_id: null })]);
    expect(c.effets[0]).toMatchObject({ debut: "2026-12-07", criteres: [], issue: "inconnue" });
    expect(schemaDeclarationPublique.safeParse(declaration({ site_web: "http://x" })).success).toBe(false);
    expect(schemaDeclarationPublique.safeParse(declaration({ produit: "" })).success).toBe(false);
    expect(schemaDeclarationPublique.safeParse(declaration({ criteres: ["inconnu"] })).success).toBe(false);
  });

  it("contrôles du contenu : futur, produit suspect, dates dans l'ordre, âge, grossesse", () => {
    expect(controlerContenu(contenu(), JOUR)).toBeNull();
    expect(controlerContenu(contenu({ effets: [{ ...contenu().effets[0]!, debut: "2026-12-11" }] }), JOUR)).toMatch(/futur/);
    expect(controlerContenu(contenu({ produits: [{ ...contenu().produits[0]!, role: "concomitant" }] }), JOUR)).toMatch(/suspect/);
    expect(controlerContenu(contenu({ produits: [{ ...contenu().produits[0]!, debut: "2026-12-05", fin: "2026-12-01" }] }), JOUR)).toMatch(/finit avant/);
    expect(controlerContenu(contenu({ patient: { ...contenu().patient, unite_age: null } }), JOUR)).toMatch(/unité/);
    expect(controlerContenu(contenu({ patient: { ...contenu().patient, grossesse: true } }), JOUR)).toMatch(/Grossesse/);
  });

  it("critères minimaux : un patient anonyme du formulaire sans coordonnées n'est pas un déclarant identifiable", () => {
    const c = contenuDeLaDeclaration(schemaDeclarationPublique.parse(declaration()));
    expect(criteresMinimaux(c, { declarant: "patient", canal: "formulaire", contact: false })).toEqual({ patient: true, declarant: false, produit: true, effet: true });
    expect(criteresMinimaux(c, { declarant: "patient", canal: "formulaire", contact: true }).declarant).toBe(true);
    expect(criteresMinimaux(c, { declarant: "pharmacien", canal: "formulaire", contact: false }).declarant).toBe(true);
    expect(criteresMinimaux(contenu({ patient: schemaContenu.shape.patient.parse({}) }), { declarant: "medecin", canal: "fiche", contact: false }).patient).toBe(false);
  });

  it("doublons : même produit suspect et un indice de plus", () => {
    const a = contenu();
    const b = contenu({ effets: [{ ...a.effets[0]!, debut: "2026-12-20" }], patient: { ...a.patient, age: 7 } });
    expect(ressemblance(a, b, 30)).toEqual(["même produit suspect", "effets à dates proches"]);
    expect(ressemblance(a, b, 10)).toEqual([]);
    expect(ressemblance(a, { ...b, patient: a.patient }, 10)).toEqual(["même produit suspect", "même patient"]);
    expect(ressemblance(a, contenu({ produits: [{ ...a.produits[0]!, nom: "Paracétafictif 500 mg" }] }), 30)).toEqual([]);
  });

  it("tri et évaluation : ce qui doit être dit", () => {
    expect(schemaTri.safeParse({ decision: "valide", nature: "mapi" }).success).toBe(false);
    expect(schemaTri.safeParse({ decision: "valide", nature: "mapi", grave: "oui" }).success).toBe(true);
    expect(schemaTri.safeParse({ decision: "complement", nature: "mapi", motif: "" }).success).toBe(false);
    const c = contenu({ produits: [...contenu().produits, { ...contenu().produits[0]!, role: "concomitant", nom: "Paracétafictif" }] });
    const e = { version: 1, criteres: ["hospitalisation" as const], avis: "Convulsions fébriles après la deuxième dose.", codage: [{ effet: 0, terme: "Convulsion fébrile", code: "10016284" }], imputabilite: [{ produit: 0, effet: 0, categorie: "probable" }] };
    expect(controlerEvaluation(e, c, PARAMETRE_EXEMPLE)).toBeNull();
    expect(controlerEvaluation({ ...e, codage: [] }, c, PARAMETRE_EXEMPLE)).toMatch(/Codez l'effet 1/);
    expect(controlerEvaluation({ ...e, imputabilite: [] }, c, PARAMETRE_EXEMPLE)).toMatch(/Vaccin fictif DTC/);
    expect(controlerEvaluation({ ...e, imputabilite: [...e.imputabilite, { produit: 1, effet: 0, categorie: "possible" }] }, c, PARAMETRE_EXEMPLE)).toMatch(/concomitant/);
    expect(controlerEvaluation({ ...e, imputabilite: [{ produit: 0, effet: 0, categorie: "plausible" }] }, c, PARAMETRE_EXEMPLE)).toMatch(/catégorie inconnue/);
  });

  it("échéances, numéros, réglages", () => {
    const J = 86_400_000;
    const base = { etat: "a_trier" as const, trierAvant: new Date(3 * J), evaluerAvant: null, complementAvant: null, grave: null };
    expect(echeanceCas(base, new Date(0), JOUR)).toEqual({ texte: "à trier : reste 3 j", niveau: "t-cours" });
    expect(echeanceCas(base, new Date(4 * J), JOUR)).toEqual({ texte: "tri en retard de 24 h", niveau: "t-alerte" });
    expect(echeanceCas({ ...base, etat: "evaluation", evaluerAvant: new Date(5 * J), grave: true }, new Date(0), JOUR)).toEqual({ texte: "cas grave : reste 5 j", niveau: "t-warn" });
    expect(echeanceCas({ ...base, etat: "complement", complementAvant: "2026-12-01" }, new Date(0), JOUR)).toEqual({ texte: "réponse attendue : délai passé", niveau: "t-warn" });
    expect(echeanceCas({ ...base, etat: "clos" }, new Date(0), JOUR)).toBeNull();
    expect([numeroDeSaisie("2026-0412"), numeroDeSaisie("vig 2026-0412"), numeroDeSaisie("VIG-2026-0412"), numeroDeSaisie("2026-41")]).toEqual(["VIG 2026-0412", "VIG 2026-0412", "VIG 2026-0412", null]);
    expect(controlerParametre(PARAMETRE_EXEMPLE).ok).toBe(true);
    expect(controlerParametre({ ...PARAMETRE_EXEMPLE, delais: { ...PARAMETRE_EXEMPLE.delais, evaluation_grave_jours: 60 } })).toMatchObject({ ok: false });
    const double = { ...PARAMETRE_EXEMPLE, imputabilite: { ...PARAMETRE_EXEMPLE.imputabilite, categories: [...PARAMETRE_EXEMPLE.imputabilite.categories, { code: "probable", libelle: "Vraisemblable" }] } };
    expect(controlerParametre(double)).toMatchObject({ ok: false, erreurs: ["Imputabilité : catégorie « probable » en double."] });
  });
});

describe.skipIf(!ESSAI_PG_URL)("cas de vigilance (base réelle)", () => {
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  let organisation = "";
  let amm = "";
  const ctx = (k: string): ContexteVigilance => ({ sql, compte: c[k]!, jour: JOUR, adresseIp: "192.0.2.71" });
  const notifs = async (k: string) =>
    (await sql<{ titre: string; lien: string | null }[]>`select titre, lien from notification where compte_id = ${id[k]!} order by cree_le, titre`).map((x) => [x.titre, x.lien]);
  const etat = async (numero: string) =>
    (await sql<{ etat: string }[]>`select etat from cas_vigilance where numero = ${numero}`)[0]!.etat;

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_vigilance_cas");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('trieur', 'Responsable de la vigilance', 'agent', 'agents'), ('evaluateur', 'Évaluateur', 'agent', 'agents'),
        ('saisie', 'Secrétariat de la vigilance', 'agent', 'agents'), ('lecteur', 'Lecteur', 'agent', 'agents'),
        ('autre', 'Agent de l''homologation', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.trieur!}, 'vigilance.trier'), (${r.evaluateur!}, 'vigilance.evaluer'), (${r.saisie!}, 'vigilance.saisir'),
      (${r.lecteur!}, 'vigilance.lire'), (${r.autre!}, 'dossiers.ouvrir')`;
    const comptes = await sql<{ id: string; courriel: string; espace: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'bea@essai.invalid', 'Akpovi', 'Béa'), ('agents', 'eli@essai.invalid', 'Houngbo', 'Éli'),
        ('agents', 'ines@essai.invalid', 'Sossou', 'Inès'), ('agents', 'sam@essai.invalid', 'Gbaguidi', 'Sam'),
        ('agents', 'lou@essai.invalid', 'Kiki', 'Lou'), ('agents', 'paul@essai.invalid', 'Zinsou', 'Paul'),
        ('usagers', 'labo@essai.invalid', 'Labo', 'Responsable'), ('usagers', 'autre-labo@essai.invalid', 'Autre', 'Labo')
      returning id, courriel, espace`;
    for (const x of comptes) id[x.courriel.split("@")[0]!.replace("-", "_")] = x.id;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.bea!}, ${r.trieur!}, '2026-01-01'), (${id.eli!}, ${r.evaluateur!}, '2026-01-01'), (${id.ines!}, ${r.evaluateur!}, '2026-01-01'),
      (${id.sam!}, ${r.saisie!}, '2026-01-01'), (${id.lou!}, ${r.lecteur!}, '2026-01-01'), (${id.paul!}, ${r.autre!}, '2026-01-01')`;
    const [o] = await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle) values (array['titulaire'], 'Laboratoire Fictif de l''Ouest', 'LFO') returning id`;
    organisation = o!.id;
    await sql`insert into representation (organisation_id, compte_id, qualite, reference, cree_par) values (${organisation}, ${id.labo!}, 'responsable', 'Mandat 2026', ${id.bea!})`;
    const [p] = await sql<{ id: string }[]>`insert into produit (nom, titulaire_id, forme) values ('Vaccin fictif DTC', ${organisation}, 'suspension injectable') returning id`;
    const [a] = await sql<{ id: string }[]>`
      insert into autorisation (type, numero, organisation_id, produit_id, statut, delivree_le, expire_le, publiee_le)
      values ('amm', 'AMM-BJ-2024-0300', ${organisation}, ${p!.id}, 'valide', '2024-03-01', '2029-02-28', '2024-03-02') returning id`;
    amm = a!.id;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;
    await sql`insert into parametre_vigilance (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(PARAMETRE_EXEMPLE)}, now())`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("les droits : la vigilance lit ; le trieur et les évaluateurs lisent le déclarant ; l'évaluateur désigné évalue", () => {
    expect([peutVoirVigilance(c.lou!), peutVoirVigilance(c.paul!), peutVoirVigilance(c.labo!)]).toEqual([true, false, false]);
    expect([peutSaisirCas(c.sam!), peutSaisirCas(c.bea!), peutSaisirCas(c.lou!)]).toEqual([true, true, false]);
    expect([peutVoirDeclarant(c.bea!), peutVoirDeclarant(c.eli!), peutVoirDeclarant(c.sam!), peutVoirDeclarant(c.lou!)]).toEqual([true, true, false, false]);
    expect([peutTrierCas(c.bea!), peutTrierCas(c.eli!)]).toEqual([true, false]);
    expect([peutEvaluerCas(c.eli!, null), peutEvaluerCas(c.eli!, id.eli!), peutEvaluerCas(c.eli!, id.ines!), peutEvaluerCas(c.bea!, null)]).toEqual([true, true, false, false]);
  });

  let public1 = { numero: "", code: "" };

  it("le formulaire public : numéro, code de suivi, trieur prévenu, journal sans coordonnées ni contenu", async () => {
    public1 = await deposerDeclarationPublique(sql, declaration(), { jour: JOUR, adresseIp: "192.0.2.10" });
    expect(public1.numero).toBe("VIG 2026-0001");
    expect(public1.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const [x] = await sql<{ canal: string; etat: string; grave_declare: boolean; jours: number; versions: number }[]>`
      select canal, etat, grave_declare, (extract(epoch from trier_avant - recu_le) / 86400)::int as jours,
             (select count(*)::int from cas_version v where v.cas_id = c.id) as versions
      from cas_vigilance c where numero = 'VIG 2026-0001'`;
    expect(x).toEqual({ canal: "formulaire", etat: "a_trier", grave_declare: false, jours: 2, versions: 1 });
    expect(await notifs("bea")).toEqual([["Nouveau cas VIG 2026-0001 : à trier sous 2 j", "/vigilance/cas/2026-0001"]]);
    for (const k of ["eli", "sam", "lou"]) expect(await notifs(k)).toEqual([]);
    const [ev] = await sql<{ compte_id: string | null; details: Record<string, unknown> }[]>`
      select compte_id, details from evenement where entite = 'cas_vigilance' and entite_id = 'VIG 2026-0001'`;
    expect(ev).toMatchObject({ compte_id: null, details: { operation: "recu", canal: "formulaire", declarant: "patient", nature: "effet_indesirable", grave_declare: false } });
    expect(JSON.stringify(ev!.details)).not.toMatch(/Fictive|229|Amoxi|ruption|Cotonou/);
  });

  it("refuse un robot, un effet dans le futur, et trop d'envois depuis une même adresse", async () => {
    await expect(deposerDeclarationPublique(sql, declaration({ site_web: "spam" }), { jour: JOUR, adresseIp: "192.0.2.11" })).rejects.toBeInstanceOf(ErreurMetier);
    await expect(deposerDeclarationPublique(sql, declaration({ debut: "2026-12-11" }), { jour: JOUR, adresseIp: "192.0.2.11" })).rejects.toThrow(/futur/);
    for (let i = 1; i < DECLARATIONS_PAR_HEURE; i++) {
      await deposerDeclarationPublique(sql, declaration({ produit: `Produit ${i}`, debut: null, declarant_contact: "" }), { jour: JOUR, adresseIp: "192.0.2.10" });
    }
    await expect(deposerDeclarationPublique(sql, declaration(), { jour: JOUR, adresseIp: "192.0.2.10" })).rejects.toThrow(/dans une heure/);
  });

  it("le suivi du déclarant : l'état en clair avec le bon code, rien sinon", async () => {
    expect(await suiviCas(sql, "2026-0001", public1.code.toLowerCase().replace(/-/g, ""))).toMatchObject({ numero: "VIG 2026-0001", etat: "a_trier" });
    expect(await suiviCas(sql, "VIG 2026-0001", "ABCD-EFGH-JKMN")).toBeNull();
    expect(await suiviCas(sql, "VIG 2026-0002", public1.code)).toBeNull();
  });

  let mapi = "";
  let portail = "";

  it("la saisie d'un agent (fiche papier) et la déclaration du titulaire depuis son portail", async () => {
    const saisie = { canal: "fiche", declarant: "medecin", nature: "mapi", declarant_nom: "Dr Fictif", declarant_contact: "centre.fictif@essai.invalid" };
    await expect(enregistrerCas(ctx("lou"), { ...saisie, contenu: contenu() })).rejects.toBeInstanceOf(Introuvable);
    const inconnue = contenu({ produits: [{ ...contenu().produits[0]!, autorisation_id: "00000000-0000-4000-8000-000000000000" }] });
    await expect(enregistrerCas(ctx("sam"), { ...saisie, contenu: inconnue })).rejects.toThrow(/référentiel/);
    mapi = (await enregistrerCas(ctx("sam"), { ...saisie, contenu: contenu({ produits: [{ ...contenu().produits[0]!, autorisation_id: amm }] }) })).numero;
    expect(mapi).toBe("VIG 2026-0006");
    expect(await notifs("bea")).toContainEqual(["Nouveau cas VIG 2026-0006 (grave selon le déclarant) : à trier sous 2 j", "/vigilance/cas/2026-0006"]);

    await expect(declarerDepuisPortail(ctx("autre_labo"), organisation, { nature: "effet_indesirable", contenu: contenu() })).rejects.toBeInstanceOf(Introuvable);
    await expect(declarerDepuisPortail(ctx("sam"), organisation, { nature: "effet_indesirable", contenu: contenu() })).rejects.toBeInstanceOf(Introuvable);
    portail = (await declarerDepuisPortail(ctx("labo"), organisation, {
      nature: "mapi",
      contenu: contenu({ effets: [{ description: "Fièvre et convulsions, hospitalisé une nuit.", debut: "2026-12-06", criteres: ["hospitalisation"], issue: "retabli" }] }),
    })).numero;
    const [x] = await sql<{ canal: string; declarant: string; organisation_id: string }[]>`select canal, declarant, organisation_id from cas_vigilance where numero = ${portail}`;
    expect(x).toEqual({ canal: "portail", declarant: "titulaire", organisation_id: organisation });
  });

  it("la fiche : coordonnées pour qui trie ou évalue, critères minimaux, cas proches", async () => {
    await expect(ficheCas(sql, c.paul!, "2026-0006")).rejects.toBeInstanceOf(Introuvable);
    const lecteur = await ficheCas(sql, c.lou!, "2026-0006");
    expect(lecteur.contact).toBeNull();
    expect(lecteur.droits).toEqual({ trier: false, evaluer: false, saisir: false, prendre: false });
    const f = await ficheCas(sql, c.bea!, "2026-0006");
    expect(f.contact).toEqual({ nom: "Dr Fictif", contact: "centre.fictif@essai.invalid" });
    expect(f.criteres).toEqual({ patient: true, declarant: true, produit: true, effet: true });
    expect(f.proches.map((x) => [x.numero, x.raisons])).toEqual([[portail, ["même produit suspect", "effets à dates proches", "même patient"]]]);
    expect(f.droits).toMatchObject({ trier: true, evaluer: false });
    expect((await ficheCas(sql, c.eli!, "2026-0006")).droits.prendre).toBe(true);
    expect((await listeCas(sql, c.lou!)).map((x) => x.numero).slice(0, 3)).toEqual([portail, mapi, "VIG 2026-0005"]);
    expect(await compteursCas(sql)).toMatchObject({ aTrier: 7, gravesAEvaluer: 0, mapi: 2 });
    expect((await evaluateursAuChoix(sql, JOUR)).map((x) => x.nom)).toEqual(["Éli Houngbo", "Inès Sossou"]);
  });

  it("le tri : information demandée, puis complétée par l'agence, puis valide et grave", async () => {
    await expect(trierCas(ctx("eli"), "2026-0001", { decision: "valide", nature: "effet_indesirable", grave: "non" })).rejects.toBeInstanceOf(Introuvable);
    await trierCas(ctx("bea"), "2026-0001", { decision: "complement", nature: "effet_indesirable", motif: "Préciser l'âge exact et la posologie." });
    expect(await sql`select etat, complement_avant::text as avant from cas_vigilance where numero = 'VIG 2026-0001'`).toEqual([{ etat: "complement", avant: "2026-12-25" }]);
    expect((await suiviCas(sql, public1.numero, public1.code))!.etat).toBe("complement");
    const v2 = contenu({
      patient: { ...contenu().patient, sexe: "F", age: 34 },
      produits: [{ role: "suspect", nom: "Amoxifictif 500 mg", lot: "AX2611", posologie: "500 mg trois fois par jour", debut: "2026-12-05" }],
      effets: [{ description: "Éruption cutanée généralisée.", debut: "2026-12-07", criteres: [], issue: "en_cours" }],
    });
    expect(await ajouterInformation(ctx("sam"), "2026-0001", v2)).toEqual({ version: 2 });
    expect(await etat(public1.numero)).toBe("a_trier");
    await trierCas(ctx("bea"), "2026-0001", { decision: "valide", nature: "effet_indesirable", grave: "non", evaluateur: id.eli! });
    const [x] = await sql<{ etat: string; grave: boolean; jours: number; evaluateur_id: string }[]>`
      select etat, grave, round(extract(epoch from evaluer_avant - valide_le) / 86400)::int as jours, evaluateur_id from cas_vigilance where numero = 'VIG 2026-0001'`;
    expect(x).toEqual({ etat: "evaluation", grave: false, jours: 30, evaluateur_id: id.eli });
    expect(await notifs("eli")).toEqual([["Cas VIG 2026-0001 à évaluer sous 30 j", "/vigilance/cas/2026-0001"]]);
    await expect(trierCas(ctx("bea"), "2026-0001", { decision: "non_retenu", nature: "effet_indesirable", motif: "Déjà trié." })).rejects.toThrow(/déjà trié/);
  });

  it("les doublons : la déclaration du titulaire rejoint la fiche ; elle ne bouge plus", async () => {
    await expect(fusionnerCas(ctx("bea"), portail.slice(4), { principal: portail })).rejects.toThrow(/lui-même/);
    await expect(fusionnerCas(ctx("bea"), portail.slice(4), { principal: "VIG 2026-0999" })).rejects.toThrow(/introuvable/);
    await fusionnerCas(ctx("bea"), portail.slice(4), { principal: mapi, motif: "Même enfant, même lot, même centre." });
    expect(await etat(portail)).toBe("fusionne");
    expect((await ficheCas(sql, c.bea!, mapi.slice(4))).fusionnes).toEqual([portail]);
    await expect(ajouterInformation(ctx("sam"), portail.slice(4), contenu())).rejects.toThrow(/fusionné/);
    await expect(sql`update cas_vigilance set evaluateur_id = ${id.eli!} where numero = ${portail}`).rejects.toThrow(/ne change plus/);
    await expect(fusionnerCas(ctx("bea"), "2026-0002", { principal: portail })).rejects.toThrow(/lui-même fusionné/);
    await trierCas(ctx("bea"), "2026-0002", { decision: "non_retenu", nature: "effet_indesirable", motif: "Aucun effet indésirable décrit." });
    expect((await suiviCas(sql, "VIG 2026-0002", "x")) ?? "rien").toBe("rien");
  });

  it("l'évaluation porte sur la dernière version ; la clôture exige qu'elle soit évaluée ; une information nouvelle rouvre", async () => {
    await trierCas(ctx("bea"), mapi.slice(4), { decision: "valide", nature: "mapi", grave: "oui" });
    const [g] = await sql<{ jours: number }[]>`select round(extract(epoch from evaluer_avant - valide_le) / 86400)::int as jours from cas_vigilance where numero = ${mapi}`;
    expect(g!.jours).toBe(7);
    const slug = mapi.slice(4);
    const evaluation = (version: number, x: object = {}) => ({
      version, criteres: ["hospitalisation"], avis: "Convulsions fébriles après la deuxième dose ; évolution favorable.",
      codage: [{ effet: 0, terme: "Convulsion fébrile", code: "10016284" }], imputabilite: [{ produit: 0, effet: 0, categorie: "probable" }], ...x,
    });
    await prendreCas(ctx("ines"), slug);
    await expect(prendreCas(ctx("eli"), slug)).rejects.toThrow(/déjà désigné/);
    await expect(prendreCas(ctx("bea"), slug)).rejects.toBeInstanceOf(Introuvable);
    await expect(evaluerCas(ctx("eli"), slug, evaluation(1))).rejects.toBeInstanceOf(Introuvable);
    await designerEvaluateur(ctx("bea"), slug, { evaluateur: id.eli! });
    await expect(evaluerCas(ctx("ines"), slug, evaluation(1))).rejects.toBeInstanceOf(Introuvable);
    await expect(evaluerCas(ctx("eli"), slug, evaluation(2))).rejects.toThrow(/information nouvelle/);
    await expect(evaluerCas(ctx("eli"), slug, evaluation(1, { codage: [] }))).rejects.toThrow(/Codez/);
    await evaluerCas(ctx("eli"), slug, evaluation(1));
    await ajouterInformation(ctx("sam"), slug, contenu({ recit: "Sortie de l'hôpital le lendemain, sans traitement anticonvulsivant." }));
    await expect(cloreCas(ctx("eli"), slug)).rejects.toThrow(/dernière version/);
    await evaluerCas(ctx("eli"), slug, evaluation(2));
    await cloreCas(ctx("eli"), slug);
    expect(await etat(mapi)).toBe("clos");

    await ajouterInformation(ctx("sam"), slug, contenu({ recit: "Nouvel épisode fébrile à J10, sans convulsion." }));
    const f = await ficheCas(sql, c.eli!, slug);
    expect([f.etat, f.closLe, f.versionsLues.length, f.evaluations.length]).toEqual(["evaluation", null, 3, 2]);
    expect(f.gestes.map((x) => x.nature)).toEqual([
      "recu", "fusion", "tri", "designation", "designation", "evaluation", "complement_recu", "evaluation", "cloture", "complement_recu", "reouverture",
    ]);
    expect(await notifs("eli")).toContainEqual([`Cas ${mapi} : information nouvelle (version 3), le cas est rouvert`, `/vigilance/cas/${slug}`]);
    expect(f.imputabilite).toBe("Probable");
  });

  it("une information demandée en cours d'évaluation ramène le cas à l'évaluation", async () => {
    await demanderComplement(ctx("eli"), "2026-0001", { motif: "Évolution de l'éruption après l'arrêt ?" });
    expect(await etat(public1.numero)).toBe("complement");
    await ajouterInformation(ctx("sam"), "2026-0001", contenu({
      patient: { ...contenu().patient, sexe: "F", age: 34 },
      produits: [{ role: "suspect", nom: "Amoxifictif 500 mg", action: "arret", debut: "2026-12-05", fin: "2026-12-08" }],
      effets: [{ description: "Éruption cutanée généralisée, disparue à l'arrêt.", debut: "2026-12-07", fin: "2026-12-09", criteres: [], issue: "retabli" }],
    }));
    expect(await etat(public1.numero)).toBe("evaluation");
  });

  it("l'échéancier prévient d'un tri ou d'une évaluation en retard, une fois", async () => {
    await sql`update cas_vigilance set evaluer_avant = now() - interval '1 day' where numero = 'VIG 2026-0001'`;
    const [x] = await sql<{ id: string }[]>`
      insert into cas_vigilance (numero, recu_le, canal, declarant, nature, saisi_par, grave_declare, trier_avant)
      values ('VIG 2026-0900', now() - interval '3 days', 'telephone', 'pharmacien', 'effet_indesirable', ${id.sam!}, false, now() - interval '1 day') returning id`;
    await sql`insert into cas_version (cas_id, numero, origine, contenu) values (${x!.id}, 1, 'declaration', ${sql.json(contenu())})`;
    expect(await escaladerCas(sql, JOUR)).toBe(2);
    expect(await escaladerCas(sql, JOUR)).toBe(0);
    expect(await notifs("bea")).toEqual(expect.arrayContaining([
      ["Cas VIG 2026-0900 : le délai de tri est dépassé", "/vigilance/cas/2026-0900"],
      ["Cas VIG 2026-0001 : le délai d'évaluation est dépassé", "/vigilance/cas/2026-0001"],
    ]));
    expect(await notifs("eli")).toContainEqual(["Cas VIG 2026-0001 : le délai d'évaluation est dépassé", "/vigilance/cas/2026-0001"]);
  });

  it("le portail du titulaire : ses déclarations seules, ce qu'il a déclaré seul, la demande d'information et sa réponse", async () => {
    // Un collaborateur limité à certains produits ne voit que ce qu'il a déclaré ; le responsable voit tout ce que le titulaire a déclaré.
    const [produit] = await sql<{ id: string }[]>`select id from produit where nom = 'Vaccin fictif DTC'`;
    const [collab] = await sql<{ id: string }[]>`insert into compte (espace, courriel, nom, prenom) values ('usagers', 'collab@essai.invalid', 'Collab', 'Dé') returning id`;
    id.collab = collab!.id;
    await sql`
      insert into representation (organisation_id, compte_id, qualite, reference, cree_par, produits)
      values (${organisation}, ${id.collab}, 'collaborateur', 'Mandat restreint', ${id.bea!}, ${[produit!.id]}::uuid[])`;
    c.collab = (await chargerCompte(sql, "bj", id.collab, JOUR))!;
    expect(await casDuPortail(sql, c.collab)).toEqual([]);
    expect((await casDuPortail(sql, c.labo!)).map((x) => [x.numero, x.etat])).toEqual([[portail, "fusionne"]]);
    expect(await casDuPortail(sql, c.autre_labo!)).toEqual([]);
    await expect(casDuPortail(sql, c.bea!)).rejects.toBeInstanceOf(Introuvable);
    await expect(ficheCasPortail(sql, c.autre_labo!, portail.slice(4))).rejects.toBeInstanceOf(Introuvable);
    await expect(ficheCasPortail(sql, c.collab, portail.slice(4))).rejects.toBeInstanceOf(Introuvable);
    await expect(ficheCasPortail(sql, c.labo!, mapi.slice(4))).rejects.toBeInstanceOf(Introuvable);
    expect(await ficheCasPortail(sql, c.labo!, portail.slice(4))).toMatchObject({ etat: "fusionne", peutCompleter: false, demande: null });

    const n = (await declarerDepuisPortail(ctx("collab"), organisation, { nature: "effet_indesirable", contenu: contenu({ recit: "Signalé par un centre de santé partenaire." }) })).numero;
    expect((await casDuPortail(sql, c.collab)).map((x) => x.numero)).toEqual([n]);
    expect((await casDuPortail(sql, c.labo!)).map((x) => x.numero)).toEqual([n, portail]);

    // L'agence ajoute ce qu'elle a recueilli : le titulaire ne le lit pas. Elle demande une information : il est prévenu et la lit.
    await ajouterInformation(ctx("sam"), n.slice(4), contenu({ recit: "Appel au centre : enfant revu le lendemain, apyrétique." }));
    await trierCas(ctx("bea"), n.slice(4), { decision: "complement", nature: "effet_indesirable", motif: "Précisez la dose reçue et l'heure de la fièvre." });
    expect(await notifs("collab")).toEqual([[`Déclaration ${n} : l'agence vous demande une information complémentaire`, `/mon-espace/vigilance/${n.slice(4)}`]]);
    const f = await ficheCasPortail(sql, c.collab, n.slice(4));
    expect(f.versions.map((v) => [v.numero, v.origine])).toEqual([[1, "declaration"]]);
    expect(f.demande).toEqual({ motif: "Précisez la dose reçue et l'heure de la fièvre.", avant: "2026-12-25" });
    expect(f.peutCompleter).toBe(true);

    await expect(completerDepuisPortail(ctx("autre_labo"), n.slice(4), contenu())).rejects.toBeInstanceOf(Introuvable);
    expect(await completerDepuisPortail(ctx("collab"), n.slice(4), contenu({ recit: "Deuxième dose ; fièvre à 20 h." }))).toEqual({ version: 3 });
    expect(await etat(n)).toBe("a_trier");
    const g = await ficheCasPortail(sql, c.labo!, n.slice(4));
    expect(g.versions.map((v) => [v.numero, v.origine, v.contenu.recit])).toEqual([
      [1, "declaration", "Signalé par un centre de santé partenaire."],
      [3, "complement_declarant", "Deuxième dose ; fièvre à 20 h."],
    ]);
    expect(g.demande).toBeNull();
  });

  it("rien ne s'efface ; la réception, les versions et les évaluations ne changent plus ; journal intact", async () => {
    await expect(sql`delete from cas_vigilance where numero = 'VIG 2026-0002'`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`update cas_vigilance set recu_le = now() where numero = 'VIG 2026-0001'`).rejects.toThrow(/réception/);
    await expect(sql`update cas_version set contenu = '{}' where numero = 1`).rejects.toThrow(/ne change plus/);
    await expect(sql`update evaluation_cas set avis = 'Autre avis'`).rejects.toThrow(/ajout seul/);
    await expect(sql`delete from geste_cas`).rejects.toThrow(/ajout seul/);
    await expect(sql`truncate cas_version cascade`).rejects.toThrow(/ne s'effacent pas/);
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
