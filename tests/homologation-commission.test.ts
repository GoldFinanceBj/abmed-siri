import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accesParDesignation, chargerCompte, peutLireDossier, peutSieger, type Compte, type PorteeDossier } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { journaliser, verifierJournal } from "@/lib/journal";
import { controlerDefinition } from "@/modules/circuits/definition";
import { publierCircuit, franchirTx } from "@/modules/circuits/moteur";
import { chargerFiche } from "@/modules/dossiers/fiche";
import { CIRCUIT_AMM_EXEMPLE, ROLES_HOMOLOGATION_EXEMPLE } from "@/modules/homologation/circuit-exemple";
import {
  ajouterInvite,
  ajouterMandat,
  annulerSeance,
  arreterAvis,
  calendrierSeances,
  cloturerSeance,
  convoquerMembre,
  creerSeance,
  enregistrerInstance,
  envoyerConvocations,
  etatCommission,
  ficheInstance,
  ficheSeance,
  inscrireDossier,
  listeInstances,
  mesSeances,
  modifierPoint,
  ouvrirSeance,
  procesVerbal,
  repondreALAvis,
  retirerPoint,
  seanceDuMembre,
  signerDeclaration,
  terminerMandat,
  voter,
} from "@/modules/homologation/commission";
import {
  avancementSeance,
  avisPossibles,
  controlerAvis,
  controlerSeance,
  decompteVotes,
  etendreDeclaration,
  manqueAvantConvocation,
  statutSeance,
  texteCanonique,
  votantsDuPoint,
  type ContenuPV,
} from "@/modules/homologation/commission-regles";
import { ouvrirDemande, payerEtDeposer, type Contexte } from "@/modules/homologation/depot";
import { PARAMETRE_EXEMPLE } from "@/modules/homologation/exemple";
import { etatInstruction, type ContexteInstruction } from "@/modules/homologation/instruction";
import { gesteDeLEtape } from "@/modules/homologation/instruction-regles";
import { enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/homologation/parametrage";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Commission de l'homologation : instance et mandats datés, séance préparée
// (ordre du jour, convocations d'office, quorum), déclaration d'intérêts du
// membre (les dossiers où il déclare un lien lui restent fermés), votes en
// séance, avis arrêté par point (motif, quorum sans les membres déportés),
// clôture qui applique les avis aux dossiers, reporte le reste et fige le
// procès-verbal ; réponse du demandeur à une réserve.

const P = PARAMETRE_EXEMPLE;
const AVIS = avisPossibles(P, P.types.find((t) => t.code === "eua")!);

describe("règles de la commission", () => {
  it("une séance sur place a une salle et une adresse ; en ligne, un lien ; elle ne se tient pas dans le passé", () => {
    const base = { libelle: "Session 1 de 2027", date: "2027-02-18", debut: "09:00", fin: "13:00", forme: "sur_place" };
    expect(controlerSeance(base, "2027-01-11")).toMatchObject({ ok: false, erreurs: { salle: "Indiquer la salle.", adresse: "Indiquer l'adresse." } });
    expect(controlerSeance({ ...base, salle: "Salle du conseil", adresse: "Siège, Cotonou", visio: "https://x.invalid" }, "2027-01-11")).toMatchObject({
      ok: true,
      seance: { salle: "Salle du conseil", visio: null },
    });
    expect(controlerSeance({ ...base, forme: "en_ligne" }, "2027-01-11")).toMatchObject({ ok: false, erreurs: { visio: expect.stringContaining("https") } });
    expect(controlerSeance({ ...base, forme: "en_ligne", visio: "https://visio.invalid/cnhps", salle: "Salle" }, "2027-01-11")).toMatchObject({ ok: true, seance: { salle: null } });
    expect(controlerSeance({ ...base, debut: "13:00", fin: "09:00", salle: "S", adresse: "A" }, "2027-03-01")).toMatchObject({
      ok: false,
      erreurs: { date: "Une séance ne se tient pas dans le passé.", fin: "La fin doit suivre le début." },
    });
  });

  it("statut et avancement d'une séance ; ce qui manque pour convoquer", () => {
    const j = { convoqueeLe: null, ouverteLe: null, closeLe: null, annuleeLe: null };
    expect(statutSeance(j)).toBe("preparation");
    expect(statutSeance({ ...j, convoqueeLe: "x", ouverteLe: "y" })).toBe("ouverte");
    expect(statutSeance({ ...j, annuleeLe: "z" })).toBe("annulee");
    expect(avancementSeance({ ...j, convoqueeLe: "x" }, 2).map((x) => x.fait)).toEqual([true, true, false, false]);
    expect(manqueAvantConvocation({ points: 0, convoques: 9, quorum: 6, date: "2027-02-18", jour: "2027-01-11" })).toMatch(/Inscrire/);
    expect(manqueAvantConvocation({ points: 2, convoques: 5, quorum: 6, date: "2027-02-18", jour: "2027-01-11" })).toBe("Convoquer au moins 6 membres (quorum) ; 5 le sont.");
    expect(manqueAvantConvocation({ points: 2, convoques: 6, quorum: 6, date: "2027-02-18", jour: "2027-01-11" })).toBeNull();
  });

  it("un avis du type, motivé si les réglages l'exigent ; décompte des votes et membres déportés", () => {
    expect(AVIS.map((a) => a.code)).toEqual(["accepte", "accepte_reserve", "ajourne", "rejete"]);
    expect(controlerAvis(AVIS, { avis: "accepte" })).toMatchObject({ ok: true, motif: null });
    expect(controlerAvis(AVIS, { avis: "accepte_reserve", motif: "" })).toMatchObject({ ok: false, erreur: expect.stringContaining("Motiver") });
    expect(controlerAvis(AVIS, { avis: "inconnu" })).toMatchObject({ ok: false });
    expect(controlerAvis(avisPossibles(P, P.types.find((t) => t.code === "renouvellement")!), { avis: "ajourne", motif: "Données" })).toMatchObject({
      ok: false,
      erreur: "Cet avis n'est pas possible sur ce type de demande.",
    });
    expect(decompteVotes(AVIS, [{ avis: "accepte" }, { avis: "accepte" }, { avis: "rejete" }])).toMatchObject({ majoritaire: "accepte" });
    expect(decompteVotes(AVIS, [{ avis: "accepte" }, { avis: "rejete" }]).majoritaire).toBeNull();
    expect(votantsDuPoint(["a", "b", "c"], new Map([["b", new Set(["d1"])]]), "d1")).toEqual(["a", "c"]);
  });

  it("une déclaration d'intérêts ne fait que s'étendre", () => {
    const d1 = "11111111-1111-4111-8111-111111111111";
    const d2 = "22222222-2222-4222-8222-222222222222";
    const r = etendreDeclaration([d1], null, { conflits: [d1] });
    expect(r).toMatchObject({ ok: true, pointsVus: [d1], conflits: [d1], nouveaux: 1 });
    expect(etendreDeclaration([d1], { pointsVus: [d1], conflits: [] }, { conflits: [] })).toMatchObject({ ok: false });
    expect(etendreDeclaration([d1, d2], { pointsVus: [d1], conflits: [d1] }, { conflits: [] })).toMatchObject({ ok: true, pointsVus: [d1, d2], conflits: [d1], nouveaux: 1 });
    expect(etendreDeclaration([d1], null, { conflits: [d2] })).toMatchObject({ ok: false });
  });

  it("le texte canonique du procès-verbal ne dépend pas de l'ordre des clés", () => {
    const a = { instance: { sigle: "CNHPS", libelle: "x", quorum: 5 } } as unknown as ContenuPV;
    const b = { instance: { quorum: 5, libelle: "x", sigle: "CNHPS" } } as unknown as ContenuPV;
    expect(texteCanonique(a)).toBe(texteCanonique(b));
  });

  it("le circuit d'exemple attend l'avis en séance, puis la réponse du demandeur", () => {
    expect(controlerDefinition(CIRCUIT_AMM_EXEMPLE).ok).toBe(true);
    expect(gesteDeLEtape(CIRCUIT_AMM_EXEMPLE, "commission")).toBe("commission");
    expect(gesteDeLEtape(CIRCUIT_AMM_EXEMPLE, "reponse_avis")).toBe("reponse_avis");
    expect(gesteDeLEtape(CIRCUIT_AMM_EXEMPLE, "rapports")).toBeNull();
  });

  it("un membre siège sous son mandat, convoqué ; il lit le dossier par désignation seulement", () => {
    const membre = { id: "m", espace: "agents", roles: [], restreints: new Set(), supplee: [], droits: new Set() } as unknown as Compte;
    const s = { date: "2027-02-18", convoquee: true, annulee: false, mandat: { compteId: "m", debut: "2026-01-01", fin: "2028-12-31" } };
    expect(peutSieger(membre, s)).toBe(true);
    expect(peutSieger(membre, { ...s, convoquee: false })).toBe(false);
    expect(peutSieger(membre, { ...s, mandat: { ...s.mandat, fin: "2027-02-17" } })).toBe(false);
    expect(peutSieger({ ...membre, id: "autre" } as Compte, s)).toBe(false);
    const d: PorteeDossier = { demandeur_id: "dem", statut: "en_cours", rolesCircuit: new Set(["secretariat_commission"]), intervenants: new Set(), designes: new Set(["m"]), fonction: "rs" };
    expect(peutLireDossier(membre, d)).toBe(true);
    expect(accesParDesignation(membre, d)).toBe(true);
    expect(peutLireDossier(membre, { ...d, designes: new Set() })).toBe(false);
    const secretariat = { ...membre, id: "s", roles: ["secretariat_commission"] } as unknown as Compte;
    expect(accesParDesignation(secretariat, { ...d, designes: new Set(["s"]) })).toBe(false);
  });
});

describe.skipIf(!ESSAI_PG_URL)("commission en base", () => {
  const JOUR = "2027-01-11";
  const SEANCE = "2027-02-18";
  let sql: Sql;
  let admin: Compte;
  let secretariat: Compte;
  let suivi: Compte;
  let resp: Compte;
  const membres: Compte[] = [];
  const mandats: string[] = [];
  let instanceId: string;
  let repResp: string;
  const dossiers: string[] = [];
  let seanceId: string;

  const ctx = (compte: Compte, jour = JOUR): ContexteInstruction & Contexte => ({ sql, compte, jour, adresseIp: "192.0.2.50" });

  async function creerCompte(espace: "agents" | "usagers", nom: string, role?: string): Promise<Compte> {
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values (${espace}, ${`${nom}@essai.invalid`}, ${nom}, 'Essai') returning id`;
    if (role) await sql`insert into affectation (compte_id, role_id, debut) select ${c!.id}, id, '2026-01-01' from role where code = ${role}`;
    return (await chargerCompte(sql, "bj", c!.id, JOUR))!;
  }

  async function joindre(numero: string, par: Compte, libelles: string[]) {
    const [d] = await sql<{ id: string }[]>`select id from dossier where numero = ${numero}`;
    for (const libelle of libelles) {
      const [p] = await sql<{ id: string }[]>`
        insert into piece (objet_type, objet_id, libelle, origine, visibilite, cree_par)
        values ('dossier', ${d!.id}, ${libelle}, ${par.espace}, 'dossier', ${par.id}) returning id`;
      await sql`
        insert into piece_version (piece_id, numero, nom_fichier, type_mime, taille, sha256, cle_stockage, deposee_par, etat_analyse)
        values (${p!.id}, 1, 'piece.pdf', 'application/pdf', 1024, ${randomBytes(32).toString("hex")}, ${`essai/${randomBytes(8).toString("hex")}`}, ${par.id}, 'saine')`;
    }
  }

  /** Amène une demande déposée jusqu'à l'étape de la commission, par les suites du circuit. */
  async function jusquALaCommission(numero: string) {
    const [d] = await sql<{ id: string }[]>`select id from dossier where numero = ${numero}`;
    const suites: [string, string | undefined][] = [
      ["dossier_complet", "dossier_complet"],
      ["rendez_vous_pris", "rendez_vous_pris"],
      ["echantillons_conformes", "echantillons_conformes"],
      ["recevable", "recevable"],
      ["experts_affectes", "experts_affectes"],
      ["evaluations_rendues", "evaluations_rendues"],
      ["transmettre", undefined],
    ];
    for (const [action, declencheur] of suites) {
      await sql.begin(async (tx) => {
        const r = await franchirTx(tx, { dossierId: d!.id, action, declencheur, compteId: suivi.id, jour: JOUR, autoriser: () => true });
        await journaliser(tx, r.evenements);
      });
    }
  }

  const fiche = async (numero: string, c: Compte) => {
    const f = (await chargerFiche(sql, numero))!;
    return { f, lit: peutLireDossier(c, f.portee), designation: accesParDesignation(c, f.portee) };
  };
  const etapeDe = async (numero: string) =>
    (await sql<{ etape_code: string; echeance: string | null }[]>`
      select d.etape_code, e.echeance::text as echeance from dossier d left join etape_dossier e on e.dossier_id = d.id and e.sortie_le is null
      where d.numero = ${numero}`)[0]!;
  const idDe = async (numero: string) => (await sql<{ id: string }[]>`select id from dossier where numero = ${numero}`)[0]!.id;

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_homologation_commission");
    await sql`insert into role ${sql(ROLES_HOMOLOGATION_EXEMPLE.map((r) => ({ code: r.code, libelle: r.libelle, profil: r.profil, espace: "agents" })))}`;
    await sql`insert into role (code, libelle, profil, espace) values ('admin_instances', 'Administration des instances', 'administration', 'agents')`;
    await sql`insert into role_droit (role_id, droit) select id, 'administration.instances' from role where code = 'admin_instances'`;
    admin = await creerCompte("agents", "admin", "admin_instances");
    secretariat = await creerCompte("agents", "secretariat", "secretariat_commission");
    suivi = await creerCompte("agents", "suivi", "charge_suivi_homologation");
    for (let i = 1; i <= 7; i++) membres.push(await creerCompte("agents", `membre${i}`));
    resp = await creerCompte("usagers", "responsable");
    const [o] = await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle) values (array['titulaire'], 'Laboratoire de la commission', 'LABCOM') returning id`;
    const [r] = await sql<{ id: string }[]>`
      insert into representation (organisation_id, compte_id, qualite, produits, reference, cree_par)
      values (${o!.id}, ${resp.id}, 'responsable', null, 'Mandat 2027-02', ${suivi.id}) returning id`;
    repResp = r!.id;
    await publierCircuit(sql, { code: "homologation-amm", fonction: "rs", libelle: "Homologation : AMM", definition: CIRCUIT_AMM_EXEMPLE, compteId: suivi.id });
    const qui = { compteId: suivi.id, adresseIp: "192.0.2.50" };
    await ouvrirBrouillon(sql, qui);
    const reglages = structuredClone(PARAMETRE_EXEMPLE);
    reglages.types[4]!.circuit = "homologation-amm";
    await enregistrerBrouillon(sql, 1, reglages);
    await publierBrouillon(sql, qui, 1);
    for (const n of ["Alpha", "Bêta", "Gamma", "Delta"]) {
      const numero = (await ouvrirDemande(ctx(resp), {
        typeCode: "eua",
        representationId: repResp,
        produit: {
          nom: `Vaccin ${n} Commission`,
          forme: "suspension injectable",
          voie: "intramusculaire",
          substances: [{ dci: `Antigène ${n}`, dosage: 10, unite: "µg" }],
          presentations: ["Flacon de 10 doses"],
          code_atc: "J07BX03",
          fabricant: { raison_sociale: "Fabricant d'essai", pays: "in", site: "Site 1" },
        },
      })).numero;
      await joindre(numero, resp, ["Lettre de demande", "Justification de l'urgence", "RCP et notice"]);
      await payerEtDeposer(ctx(resp), numero, { simulation: true });
      await jusquALaCommission(numero);
      dossiers.push(numero);
    }
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("l'administration crée l'instance et nomme ses membres pour des mandats datés", async () => {
    await expect(listeInstances(sql, secretariat, JOUR)).rejects.toThrow("Introuvable");
    expect(await enregistrerInstance(ctx(admin), null, { code: "cnhps", libelle: "Commission nationale d'homologation", sigle: "CNHPS", role_secretariat: "inconnu", quorum: 5 })).toMatchObject({
      ok: false,
      erreurs: { role_secretariat: expect.any(String) },
    });
    const r = await enregistrerInstance(ctx(admin), null, { code: "cnhps", libelle: "Commission nationale d'homologation", sigle: "CNHPS", role_secretariat: "secretariat_commission", quorum: 5 });
    expect(r).toMatchObject({ ok: true, code: "cnhps" });
    instanceId = (await sql<{ id: string }[]>`select id from instance where code = 'cnhps'`)[0]!.id;
    const qualites = ["president", "vice_president", "membre", "membre", "membre", "membre", "membre"];
    for (const [i, m] of membres.entries()) {
      expect(await ajouterMandat(ctx(admin), instanceId, { compte_id: m.id, qualite: qualites[i], discipline: `Discipline ${i + 1}`, debut: "2026-01-01", fin: "2028-12-31", acte: "Arrêté 2025-112" })).toEqual({ ok: true, documents: [] });
    }
    expect(await ajouterMandat(ctx(admin), instanceId, { compte_id: membres[0]!.id, qualite: "membre", discipline: "Doublon", debut: "2027-01-01", fin: "2027-06-30" })).toMatchObject({
      ok: false,
      erreurs: { debut: "Ce membre a déjà un mandat dans cette instance sur ces dates." },
    });
    expect(await ajouterMandat(ctx(admin), instanceId, { compte_id: resp.id, qualite: "membre", discipline: "Usager", debut: "2027-01-01", fin: "2027-06-30" })).toMatchObject({ ok: false, erreurs: { compte_id: expect.any(String) } });
    // Le septième membre quitte l'instance avant la séance.
    const fi = await ficheInstance(sql, admin, "cnhps", JOUR);
    mandats.push(...membres.map((m) => fi.mandats.find((x) => x.compteId === m.id)!.id));
    expect(await terminerMandat(ctx(admin), mandats[6]!, { fin: "2027-01-31", motif: "Démission" })).toEqual({ ok: true, documents: [] });
    expect(await terminerMandat(ctx(admin), mandats[6]!, { fin: "2027-01-20", motif: "Encore" })).toMatchObject({ ok: false });
    await expect(sql`update mandat_instance set discipline = 'Autre' where id = ${mandats[0]!}`).rejects.toThrow("ne se modifie pas");
    await expect(sql`delete from mandat_instance where id = ${mandats[0]!}`).rejects.toThrow("ne s'efface pas");
    const l = await listeInstances(sql, admin, JOUR);
    expect(l).toMatchObject([{ sigle: "CNHPS", membres: 7, quorum: 5, prochaine: null }]);
  });

  it("le secrétariat prépare la séance : dossiers prêts, ordre du jour, membres convoqués d'office", async () => {
    await expect(calendrierSeances(sql, suivi, null)).rejects.toThrow("Introuvable");
    const cal = await calendrierSeances(sql, secretariat, null);
    expect(cal.prets.map((x) => x.numero)).toEqual(dossiers);
    const c = await creerSeance(ctx(secretariat), "cnhps", { libelle: "Session 1 de 2027", date: SEANCE, debut: "09:00", fin: "13:00", forme: "sur_place", salle: "Salle du conseil", adresse: "Siège, Cotonou" });
    expect(c).toMatchObject({ ok: true });
    seanceId = (c as { id: string }).id;
    expect(await creerSeance(ctx(secretariat), "cnhps", { libelle: "Doublon", date: SEANCE, debut: "14:00", fin: "15:00", forme: "en_ligne", visio: "https://visio.invalid/x" })).toMatchObject({
      ok: false,
      erreurs: { date: expect.any(String) },
    });
    for (const n of dossiers.slice(0, 3)) expect(await inscrireDossier(ctx(secretariat), seanceId, n)).toEqual({ ok: true, documents: [] });
    await expect(inscrireDossier(ctx(secretariat), seanceId, dossiers[0]!)).rejects.toThrow("déjà inscrit");
    let f = await ficheSeance(sql, secretariat, seanceId, JOUR);
    expect(f.points.map((p) => [p.numero, p.rang, p.rapporteurId])).toEqual(dossiers.slice(0, 3).map((n, i) => [n, i + 1, suivi.id]));
    // Le membre parti fin janvier n'est pas convoqué d'office.
    expect(f.membres.filter((m) => m.convoque).map((m) => m.compteId)).toEqual(membres.slice(0, 6).map((m) => m.id));
    expect(f.manque).toBeNull();
    expect(f.prets.map((x) => x.numero)).toEqual([dossiers[3]]);
    // Brouillon d'ordre du jour : un point retiré avant la convocation s'efface.
    const troisieme = f.points[2]!;
    expect(await retirerPoint(ctx(secretariat), troisieme.id, "")).toEqual({ ok: true, documents: [] });
    expect(await inscrireDossier(ctx(secretariat), seanceId, dossiers[2]!)).toEqual({ ok: true, documents: [] });
    f = await ficheSeance(sql, secretariat, seanceId, JOUR);
    expect(await modifierPoint(ctx(secretariat), f.points[0]!.id, { synthese: "Rapports favorables des deux experts ; données de stabilité suffisantes." })).toEqual({ ok: true, documents: [] });
    expect(await ajouterInvite(ctx(secretariat), seanceId, { nom: "Dr Observateur", qualite: "Observateur de l'OMS" })).toEqual({ ok: true, documents: [] });
    // Rien n'est visible des membres avant la convocation.
    await expect(seanceDuMembre(sql, membres[0]!, seanceId)).rejects.toThrow("Introuvable");
    expect(await mesSeances(sql, membres[0]!)).toEqual([]);
  });

  it("les convocations partent ; le membre signe sa déclaration et ne voit que les dossiers sans lien", async () => {
    expect(await envoyerConvocations(ctx(secretariat), seanceId)).toMatchObject({ ok: true, envoyees: 7 });
    const notes = await sql<{ titre: string; lien: string }[]>`select titre, lien from notification where compte_id = ${membres[0]!.id} and type = 'convocation'`;
    expect(notes).toEqual([{ titre: "Convocation : CNHPS, séance du 18/02/2027", lien: `/seances/${seanceId}` }]);
    expect(await mesSeances(sql, membres[0]!)).toMatchObject([{ id: seanceId, instance: "CNHPS", statut: "convoquee", declaration: false }]);
    await expect(seanceDuMembre(sql, membres[6]!, seanceId)).rejects.toThrow("Introuvable");

    let v = await seanceDuMembre(sql, membres[0]!, seanceId);
    expect(v.points.map((p) => [p.numero, p.aDeclarer, p.synthese])).toEqual(dossiers.slice(0, 3).map((n) => [n, true, null]));
    expect(v.points.map((p) => p.dossierId)).toEqual(await Promise.all(dossiers.slice(0, 3).map(idDe)));
    expect((await fiche(dossiers[0]!, membres[0]!)).lit).toBe(false);

    // Le premier membre déclare un lien avec le troisième dossier.
    const d3 = await idDe(dossiers[2]!);
    expect(await signerDeclaration(ctx(membres[0]!), seanceId, { conflits: [d3], precisions: "Consultant du fabricant en 2026." })).toMatchObject({ ok: true, conflits: 1 });
    for (const m of membres.slice(1, 6)) expect(await signerDeclaration(ctx(m), seanceId, { conflits: [] })).toMatchObject({ ok: true, conflits: 0 });
    v = await seanceDuMembre(sql, membres[0]!, seanceId);
    expect(v.points.map((p) => [p.aDeclarer, p.conflit, p.dossierId])).toEqual([[false, false, null], [false, false, null], [false, true, null]]);
    expect(v.points[0]!.synthese).toMatch(/Rapports favorables/);
    expect(v.points[2]).toMatchObject({ synthese: null, demandeur: null, possibles: [] });
    expect(await fiche(dossiers[0]!, membres[0]!)).toMatchObject({ lit: true, designation: true });
    expect((await fiche(dossiers[2]!, membres[0]!)).lit).toBe(false);
    expect(await signerDeclaration(ctx(membres[0]!), seanceId, { conflits: [] })).toMatchObject({ ok: false });
    await expect(sql`update declaration_seance set conflits = '{}' where seance_id = ${seanceId} and mandat_id = ${mandats[0]!}`).rejects.toThrow("ne se retire pas");

    // Un dossier ajouté après la convocation : la déclaration est à compléter.
    expect(await inscrireDossier(ctx(secretariat), seanceId, dossiers[3]!)).toEqual({ ok: true, documents: [] });
    const f = await ficheSeance(sql, secretariat, seanceId, JOUR);
    expect(f.membres[0]!.declaration).toBe("a_completer");
    v = await seanceDuMembre(sql, membres[0]!, seanceId);
    expect(v.aDeclarer).toBe(1);
    expect(await signerDeclaration(ctx(membres[0]!), seanceId, { conflits: [] })).toMatchObject({ ok: true, conflits: 1 });
    expect((await seanceDuMembre(sql, membres[0]!, seanceId)).aDeclarer).toBe(0);
  });

  it("la séance s'ouvre le jour venu, quorum atteint ; les membres présents votent", async () => {
    await expect(ouvrirSeance(ctx(secretariat), seanceId, { presents: mandats.slice(0, 6) })).rejects.toThrow("le jour venu");
    expect(await ouvrirSeance(ctx(secretariat, SEANCE), seanceId, { presents: mandats.slice(0, 4) })).toMatchObject({
      ok: false,
      erreurs: { _: "Quorum non atteint : 4 membres présents, 5 requis. Reporter la séance." },
    });
    // Le sixième membre est absent.
    expect(await ouvrirSeance(ctx(secretariat, SEANCE), seanceId, { presents: mandats.slice(0, 5) })).toEqual({ ok: true, documents: [], dossiers: 4 });
    await expect(convoquerMembre(ctx(secretariat, SEANCE), seanceId, mandats[5]!, false)).rejects.toThrow("ouverte");

    const v = await seanceDuMembre(sql, membres[0]!, seanceId);
    const [p1, p2, p3] = v.points;
    expect([p1!.peutVoter, p3!.peutVoter]).toEqual([true, false]);
    expect(await voter(ctx(membres[0]!, SEANCE), seanceId, { votes: { [p3!.id]: { avis: "accepte" } } })).toMatchObject({ ok: false, erreurs: { [p3!.id]: expect.stringContaining("pas ouvert") } });
    expect(await voter(ctx(membres[0]!, SEANCE), seanceId, { votes: { [p2!.id]: { avis: "accepte_reserve" } } })).toMatchObject({ ok: false, erreurs: { [p2!.id]: expect.stringContaining("Motiver") } });
    expect(await voter(ctx(membres[0]!, SEANCE), seanceId, { votes: { [p1!.id]: { avis: "accepte" }, [p2!.id]: { avis: "accepte_reserve", motif: "Plan de gestion des risques à compléter." } } })).toMatchObject({ ok: true, votes: 2 });
    expect(await voter(ctx(membres[1]!, SEANCE), seanceId, { votes: { [p1!.id]: { avis: "accepte" } } })).toMatchObject({ ok: true, votes: 1 });
    expect(await voter(ctx(membres[0]!, SEANCE), seanceId, { votes: { [p1!.id]: { avis: "rejete", motif: "Changement d'avis." } } })).toMatchObject({ ok: false, erreurs: { [p1!.id]: expect.stringContaining("déjà transmis") } });
    // L'absent ne vote pas.
    await expect(voter(ctx(membres[5]!, SEANCE), seanceId, { votes: { [p1!.id]: { avis: "accepte" } } })).rejects.toThrow("présent");
    await expect(sql`delete from vote_seance`).rejects.toThrow("ne change plus");
  });

  it("l'avis s'arrête par point, motivé, au quorum des membres sans lien ; la clôture l'applique et fige le procès-verbal", async () => {
    const f = await ficheSeance(sql, secretariat, seanceId, SEANCE);
    const [p1, p2, p3] = f.points;
    expect(p1).toMatchObject({ votants: 5, majoritaire: "accepte", decompte: expect.arrayContaining([{ code: "accepte", libelle: "Accepté", n: 2 }]) });
    expect(p3).toMatchObject({ votants: 4, deports: ["Essai membre1"] });
    await expect(arreterAvis(ctx(suivi, SEANCE), p1!.id, { avis: "accepte" })).rejects.toThrow("Introuvable");
    expect(await arreterAvis(ctx(secretariat, SEANCE), p1!.id, { avis: "rejete" })).toMatchObject({ ok: false, erreurs: { avis: expect.stringContaining("Motiver") } });
    expect(await arreterAvis(ctx(secretariat, SEANCE), p1!.id, { avis: "rejete", motif: "Erreur de saisie." })).toEqual({ ok: true, documents: [] });
    expect(await arreterAvis(ctx(secretariat, SEANCE), p1!.id, { avis: "accepte" })).toEqual({ ok: true, documents: [] });
    expect(await arreterAvis(ctx(secretariat, SEANCE), p2!.id, { avis: "accepte_reserve", motif: "Plan de gestion des risques à compléter." })).toEqual({ ok: true, documents: [] });
    expect(await arreterAvis(ctx(secretariat, SEANCE), p3!.id, { avis: "accepte" })).toMatchObject({
      ok: false,
      erreurs: { avis: "Quorum non atteint pour ce dossier : 4 membres présents sans lien d'intérêts, 5 requis. Le reporter." },
    });
    // Le dossier attend la clôture à l'étape de la commission ; les votes ne sont plus ouverts sur un avis arrêté.
    expect((await etapeDe(dossiers[0]!)).etape_code).toBe("commission");
    expect((await seanceDuMembre(sql, membres[2]!, seanceId)).points[0]).toMatchObject({ peutVoter: false, avis: { libelle: "Accepté" } });
    const projet = await procesVerbal(sql, membres[2]!, seanceId);
    expect(projet).toMatchObject({ statut: "ouverte", empreinte: null, intact: null });

    const r = await cloturerSeance(ctx(secretariat, SEANCE), seanceId);
    expect(r).toMatchObject({ ok: true, appliques: 2, reportes: 2 });
    expect(await etapeDe(dossiers[0]!)).toMatchObject({ etape_code: "edition" });
    expect(await etapeDe(dossiers[1]!)).toEqual({ etape_code: "reponse_avis", echeance: "2027-05-18" });
    expect((await etapeDe(dossiers[2]!)).etape_code).toBe("commission");
    // Reportés : de nouveau prêts pour une prochaine séance.
    expect((await calendrierSeances(sql, secretariat, "cnhps")).prets.map((x) => x.numero)).toEqual([dossiers[2], dossiers[3]]);

    const pv = await procesVerbal(sql, secretariat, seanceId);
    expect(pv).toMatchObject({ statut: "close", intact: true, empreinte: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(pv.contenu.membres.map((m) => m.present)).toEqual([true, true, true, true, true, false]);
    expect(pv.contenu.invites).toEqual([{ nom: "Dr Observateur", qualite: "Observateur de l'OMS", present: false }]);
    expect(pv.contenu.points.map((p) => [p.numero, p.avis, p.retrait])).toEqual([
      [dossiers[0], "Accepté", null],
      [dossiers[1], "Accepté avec réserve", null],
      [dossiers[2], null, "Non examiné en séance : reporté à une séance ultérieure."],
      [dossiers[3], null, "Non examiné en séance : reporté à une séance ultérieure."],
    ]);
    expect(pv.contenu.points[2]!.deports).toEqual(["Essai membre1"]);
    // Le procès-verbal figé ne dépend plus des comptes : un nom changé ne le touche pas.
    await sql`update compte set nom = 'renomme' where id = ${membres[1]!.id}`;
    expect((await procesVerbal(sql, secretariat, seanceId)).intact).toBe(true);
    await expect(sql`update seance set libelle = 'Autre' where id = ${seanceId}`).rejects.toThrow("ne change plus");
    await expect(arreterAvis(ctx(secretariat, SEANCE), p1!.id, { avis: "rejete", motif: "Trop tard." })).rejects.toThrow("séance");
    // La séance close, le membre ne lit plus les dossiers.
    expect((await fiche(dossiers[0]!, membres[0]!)).lit).toBe(false);
  });

  it("le demandeur voit l'avis et répond à la réserve ; le dossier revient au suivi", async () => {
    const f = (await chargerFiche(sql, dossiers[1]!))!;
    const e = await etatCommission(sql, resp, f, false);
    expect(e).toMatchObject({
      inscription: null,
      attenteReponse: { instance: "CNHPS", avis: "Accepté avec réserve", motif: "Plan de gestion des risques à compléter.", echeanceReponse: "2027-05-18" },
    });
    expect(await etatInstruction(sql, resp, dossiers[1]!, SEANCE)).toMatchObject({ geste: "reponse_avis", peutAgir: true });
    expect(await repondreALAvis(ctx(resp, "2027-03-01"), dossiers[1]!, "reponse_avis", { reponse: "" })).toMatchObject({ ok: false });
    expect(await repondreALAvis(ctx(resp, "2027-03-01"), dossiers[1]!, "reponse_avis", { reponse: "Plan de gestion des risques joint, version 2." })).toEqual({ ok: true, documents: [] });
    expect((await etapeDe(dossiers[1]!)).etape_code).toBe("rapports");
    const apres = await etatCommission(sql, secretariat, (await chargerFiche(sql, dossiers[1]!))!, false);
    expect(apres).toMatchObject({ attenteReponse: null, avis: [{ reponse: "Plan de gestion des risques joint, version 2.", jourReponse: "2027-03-01" }] });
  });

  it("une séance annulée libère son ordre du jour ; le journal reste intact", async () => {
    const c = (await creerSeance(ctx(secretariat, SEANCE), "cnhps", { libelle: "Session extraordinaire", date: "2027-03-04", debut: "10:00", fin: "12:00", forme: "en_ligne", visio: "https://visio.invalid/cnhps", extraordinaire: true })) as { ok: true; id: string };
    expect(await inscrireDossier(ctx(secretariat, SEANCE), c.id, dossiers[2]!)).toEqual({ ok: true, documents: [] });
    expect(await envoyerConvocations(ctx(secretariat, SEANCE), c.id)).toMatchObject({ ok: true });
    await expect(sql`delete from point_seance where seance_id = ${c.id}`).rejects.toThrow("ne s'efface pas");
    expect(await annulerSeance(ctx(secretariat, SEANCE), c.id, "")).toMatchObject({ ok: false });
    expect(await annulerSeance(ctx(secretariat, SEANCE), c.id, "Quorum impossible à réunir.")).toEqual({ ok: true, documents: [] });
    expect((await calendrierSeances(sql, secretariat, "cnhps")).prets.map((x) => x.numero)).toContain(dossiers[2]);
    expect(await mesSeances(sql, membres[0]!)).toHaveLength(1);
    await expect(sql`truncate seance cascade`).rejects.toThrow();
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
