import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, peutEnregistrerPsur, peutEvaluerPsur, peutTransmettrePsur, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import type { Droit } from "@/lib/droits";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import type { Stockage } from "@/lib/stockage";
import { publierCircuit } from "@/modules/circuits/moteur";
import { chargerFiche } from "@/modules/dossiers/fiche";
import { objetParNumero, ouvrirEnvoi, piecesDe } from "@/modules/ged/pieces";
import { CIRCUIT_AMM_EXEMPLE, ROLES_HOMOLOGATION_EXEMPLE } from "@/modules/homologation/circuit-exemple";
import { ouvrirDemande } from "@/modules/homologation/depot";
import { PARAMETRE_EXEMPLE as PARAMETRE_HOMOLOGATION } from "@/modules/homologation/exemple";
import { enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/homologation/parametrage";
import type { ContexteVigilance } from "@/modules/vigilance/cas";
import {
  conclurePsur,
  demanderComplementsPsur,
  deposerPsur,
  designerEvaluateurPsur,
  enregistrerPsur,
  escaladerPsur,
  fichePsur,
  fichePsurPortail,
  listePsur,
  ouvrirSignalDuPsur,
  psurAFaire,
  psurDuCompte,
  psurDuDossier,
  repondrePsur,
  reprendrePsur,
  transmettrePsur,
  type ContextePsur,
} from "@/modules/vigilance/psur";
import {
  echeanceApresReprise,
  evaluerAvant,
  gestesDuPsur,
  numeroPsur,
  numeroPsurDeSaisie,
  schemaConclusion,
  schemaEnregistrement,
  slugPsur,
} from "@/modules/vigilance/psur-regles";
import { controlerParametre, PARAMETRE_EXEMPLE } from "@/modules/vigilance/regles";
import { ficheSignal } from "@/modules/vigilance/signaux";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Rapports périodiques de sécurité (migration 0033, VIG-09, EX-RS-P3.2,
// EX-RS-E3.10) : règles pures (numéros, échéances, arrêt d'horloge, gestes),
// puis sur une base réelle — dépôt par le titulaire au portail, rapport reçu
// hors plateforme, pièces (GED) rattachées au rapport, compléments avec
// arrêt d'horloge, conclusions (dont l'ouverture d'un signal), demande de
// l'homologation au renouvellement avec copie du fichier, échéancier,
// immuabilité et journal.

const JOUR = "2026-12-10";
const SHA = "a".repeat(64);

describe("règles des rapports périodiques", () => {
  it("numéros et saisie libre", () => {
    expect(numeroPsur(2026, 1)).toBe("PSUR 2026-001");
    expect(numeroPsur(2026, 1234)).toBe("PSUR 2026-1234");
    expect(slugPsur("PSUR 2026-001")).toBe("2026-001");
    expect(["2026-001", "psur 2026-001", " PSUR 2026-001 "].map(numeroPsurDeSaisie)).toEqual(Array(3).fill("PSUR 2026-001"));
    expect(numeroPsurDeSaisie("SIG 2026-01")).toBeNull();
  });

  it("échéance de l'évaluation ; l'arrêt d'horloge la recule du temps d'attente", () => {
    expect(evaluerAvant("2026-12-10", 60)).toBe("2027-02-08");
    // Arrêtée le 20/12 (50 jours restants), reprise le 05/01 : 16 jours d'attente.
    expect(echeanceApresReprise("2027-02-08", "2026-12-20", "2027-01-05")).toBe("2027-02-24");
    expect(echeanceApresReprise("2027-02-08", "2026-12-20", "2026-12-20")).toBe("2027-02-08");
  });

  it("les gestes suivent l'état ; pas de conclusion sans fichier", () => {
    const base = { etat: "a_evaluer" as const, fichier: true, evaluateur: true, designer: true };
    expect(gestesDuPsur(base)).toMatchObject({ conclure: true, signal: true, complements: true, reprendre: false, designer: true, empeche: null });
    expect(gestesDuPsur({ ...base, fichier: false })).toMatchObject({ conclure: false, signal: false, complements: true, empeche: expect.stringMatching(/pas encore de fichier/) });
    expect(gestesDuPsur({ ...base, etat: "complements" })).toMatchObject({ conclure: false, complements: false, reprendre: true });
    expect(gestesDuPsur({ ...base, etat: "evalue" })).toMatchObject({ conclure: false, signal: false, complements: false, reprendre: false, designer: false });
    expect(gestesDuPsur({ ...base, evaluateur: false })).toMatchObject({ conclure: false, signal: false, complements: false });
  });

  it("une mise à jour du RCP se motive ; un rapport n'est pas reçu avant la fin de sa période", () => {
    expect(schemaConclusion.safeParse({ decision: "inchange", commentaire: "" }).success).toBe(true);
    expect(schemaConclusion.safeParse({ decision: "maj_rcp", commentaire: "" }).success).toBe(false);
    expect(schemaConclusion.safeParse({ decision: "signal", commentaire: "Un signal." }).success).toBe(false);
    const e = { autorisation: "00000000-0000-4000-8000-000000000000", periode_debut: "2026-01-01", periode_fin: "2026-06-30", recu_le: "2026-06-15", canal: "courriel" };
    expect(schemaEnregistrement.safeParse(e).success).toBe(false);
    expect(schemaEnregistrement.safeParse({ ...e, recu_le: "2026-07-15" }).success).toBe(true);
  });

  it("réglages : les délais des PSUR ont des valeurs par défaut et des bornes", () => {
    expect(PARAMETRE_EXEMPLE.psur).toEqual({ evaluation_jours: 60, complement_jours: 30, reponse_jours: 15 });
    expect(controlerParametre(PARAMETRE_EXEMPLE)).toMatchObject({ ok: true });
    expect(controlerParametre({ ...PARAMETRE_EXEMPLE, psur: { ...PARAMETRE_EXEMPLE.psur, evaluation_jours: 0 } })).toMatchObject({ ok: false });
    const { psur: _, ...ancien } = PARAMETRE_EXEMPLE;
    expect(controlerParametre(ancien)).toMatchObject({ ok: true, parametre: { psur: PARAMETRE_EXEMPLE.psur } });
  });
});

describe.skipIf(!ESSAI_PG_URL)("rapports périodiques (base réelle)", () => {
  let sql: Sql;
  const c: Record<string, Compte> = {};
  let titulaire = "";
  let produit = "";
  let amm = "";
  let psur1 = "";
  let psur2 = "";
  let psur3 = "";
  let renouvellement = "";
  const copies: [string, string][] = [];
  const stockage = {
    copier: async (a: string, b: string) => void copies.push([a, b]),
    supprimer: async () => {},
  } as unknown as Stockage;
  const ctx = (k: string, jour = JOUR): ContextePsur => ({ sql, stockage, compte: c[k]!, jour, adresseIp: "192.0.2.95" });
  const cv = (k: string, jour = JOUR): ContexteVigilance => ctx(k, jour);
  const titres = async (k: string) => (await sql<{ titre: string }[]>`select titre from notification where compte_id = ${c[k]!.id} order by cree_le, titre`).map((x) => x.titre);
  const rapport = async (numero: string) =>
    (await sql<{ id: string; etat: string; evaluer_avant: string; horloge_arretee_le: string | null; complement_avant: string | null; decision: string | null }[]>`
      select id, etat, evaluer_avant::text, horloge_arretee_le::text, complement_avant::text, decision from rapport_periodique where numero = ${numero}`)[0]!;
  /** Un fichier déposé (comme au bout d'un envoi), sain. */
  async function fichier(objetType: "dossier" | "rapport_periodique", objetId: string, par: Compte, origine: "agents" | "usagers", libelle: string) {
    const [p] = await sql<{ id: string }[]>`
      insert into piece (objet_type, objet_id, libelle, origine, visibilite, cree_par)
      values (${objetType}, ${objetId}, ${libelle}, ${origine}, 'dossier', ${par.id}) returning id`;
    await sql`
      insert into piece_version (piece_id, numero, nom_fichier, type_mime, taille, sha256, cle_stockage, deposee_par, etat_analyse, analyse_le)
      values (${p!.id}, 1, 'psur.pdf', 'application/pdf', 1024, ${SHA}, ${`pieces/${objetType}/${objetId}/${p!.id}/v1/psur.pdf`}, ${par.id}, 'saine', now())`;
    return p!.id;
  }

  async function creerCompte(cle: string, espace: "agents" | "usagers", droits: Droit[] = [], roles: string[] = []) {
    const [x] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values (${espace}, ${`${cle}@essai.invalid`}, ${cle.toUpperCase()}, 'Essai') returning id`;
    if (droits.length) {
      const [r] = await sql<{ id: string }[]>`insert into role (code, libelle, profil, espace) values (${`role_${cle}`}, ${`Rôle ${cle}`}, 'agent', ${espace}) returning id`;
      await sql`insert into role_droit ${sql(droits.map((droit) => ({ role_id: r!.id, droit })))}`;
      await sql`insert into affectation (compte_id, role_id, debut) values (${x!.id}, ${r!.id}, '2026-01-01')`;
    }
    for (const code of roles) await sql`insert into affectation (compte_id, role_id, debut) select ${x!.id}, id, '2026-01-01' from role where code = ${code}`;
    c[cle] = (await chargerCompte(sql, "bj", x!.id, JOUR))!;
  }

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_vigilance_psur");
    await sql`insert into role ${sql(ROLES_HOMOLOGATION_EXEMPLE.map((r) => ({ code: r.code, libelle: r.libelle, profil: r.profil, espace: "agents" })))}`;
    await creerCompte("eva", "agents", ["vigilance.psur"]);
    await creerCompte("ivo", "agents", ["vigilance.psur"]);
    await creerCompte("sai", "agents", ["vigilance.saisir"]);
    await creerCompte("lou", "agents", ["vigilance.lire"]);
    await creerCompte("pia", "agents", ["vigilance.signaux"]);
    await creerCompte("collab", "agents", ["dossiers.ouvrir"], ["collaborateur_homologation"]);
    await creerCompte("resp", "usagers");
    await creerCompte("autre", "usagers");
    const [o] = await sql<{ id: string }[]>`insert into organisation (types, raison_sociale, sigle) values (array['titulaire'], 'Laboratoire du PSUR', 'LABPSUR') returning id`;
    titulaire = o!.id;
    const [p] = await sql<{ id: string }[]>`insert into produit (nom, titulaire_id, forme) values ('Paracétamol Essai 1 g', ${titulaire}, 'comprimé') returning id`;
    produit = p!.id;
    const [a] = await sql<{ id: string }[]>`
      insert into autorisation (type, numero, organisation_id, produit_id, statut, delivree_le, expire_le, publiee_le)
      values ('amm', 'AMM-BJ-2022-0042', ${titulaire}, ${produit}, 'valide', '2022-03-01', '2027-02-28', '2022-03-05') returning id`;
    amm = a!.id;
    await sql`
      insert into representation (organisation_id, compte_id, qualite, produits, reference, cree_par)
      values (${titulaire}, ${c.resp!.id}, 'responsable', null, 'Mandat PSUR', ${c.collab!.id})`;
    await sql`insert into parametre_vigilance (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(PARAMETRE_EXEMPLE)}, now())`;
    // L'homologation prête à ouvrir un renouvellement.
    await publierCircuit(sql, { code: "homologation-amm", fonction: "rs", libelle: "Homologation : AMM", definition: CIRCUIT_AMM_EXEMPLE, compteId: c.collab!.id });
    const qui = { compteId: c.collab!.id, adresseIp: "192.0.2.96" };
    await ouvrirBrouillon(sql, qui);
    const h = structuredClone(PARAMETRE_HOMOLOGATION);
    for (const t of h.types) if (t.famille === "initiale" || t.famille === "renouvellement") t.circuit = "homologation-amm";
    await enregistrerBrouillon(sql, 1, h);
    await publierBrouillon(sql, qui, 1);
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("les droits : le droit des PSUR évalue ; la saisie enregistre ; le désigné (ou son suppléant) seul évalue", () => {
    expect([peutEnregistrerPsur(c.eva!), peutEnregistrerPsur(c.sai!), peutEnregistrerPsur(c.lou!), peutEnregistrerPsur(c.resp!)]).toEqual([true, true, false, false]);
    expect([peutEvaluerPsur(c.eva!, null), peutEvaluerPsur(c.eva!, c.eva!.id), peutEvaluerPsur(c.eva!, c.ivo!.id), peutEvaluerPsur(c.sai!, null)]).toEqual([true, true, false, false]);
  });

  it("le titulaire dépose au portail ; la vigilance est prévenue ; un autre compte n'en voit rien", async () => {
    const depot = {
      autorisation: amm,
      periode_debut: "2026-03-01",
      periode_fin: "2026-08-31",
      exposition: "Environ 120 000 traitements dispensés.",
      securite: "Aucun nouveau signal ; deux cas graves d'atteinte hépatique.",
      conclusion: "Rapport bénéfice/risque inchangé.",
      pages: "86",
    };
    await expect(deposerPsur(cv("autre"), depot)).rejects.toThrow(/que vous représentez/);
    await expect(deposerPsur(cv("eva"), depot)).rejects.toBeInstanceOf(Introuvable);
    await expect(deposerPsur(cv("resp"), { ...depot, exposition: "" })).rejects.toBeInstanceOf(ErreurMetier);
    await expect(deposerPsur(cv("resp"), { ...depot, periode_fin: "2027-01-31" })).rejects.toThrow(/période/);
    psur1 = (await deposerPsur(cv("resp"), depot)).numero;
    expect(psur1).toBe("PSUR 2026-001");
    expect(await rapport(psur1)).toMatchObject({ etat: "a_evaluer", evaluer_avant: "2027-02-08" });
    const recu = `${psur1} reçu : Paracétamol Essai 1 g, à évaluer avant le 08/02/2027`;
    expect(await titres("eva")).toEqual([recu]);
    expect(await titres("ivo")).toEqual([recu]);
    expect(await psurAFaire(sql, c.eva!)).toBe(1);
    expect(await psurAFaire(sql, c.lou!)).toBe(0);

    const portail = await psurDuCompte(sql, c.resp!);
    expect(portail.amm.map((x) => x.libelle)).toEqual(["Paracétamol Essai 1 g · AMM-BJ-2022-0042"]);
    expect(portail.rapports).toEqual([expect.objectContaining({ numero: psur1, etat: "a_evaluer", evaluateur: null })]);
    expect(await psurDuCompte(sql, c.autre!)).toEqual({ amm: [], rapports: [] });
    await expect(fichePsurPortail(sql, c.autre!, slugPsur(psur1), JOUR)).rejects.toBeInstanceOf(Introuvable);
    await expect(fichePsur(sql, c.collab!, slugPsur(psur1), JOUR)).rejects.toBeInstanceOf(Introuvable);
    await expect(listePsur(sql, c.collab!)).rejects.toBeInstanceOf(Introuvable);
    const vu = await fichePsur(sql, c.lou!, slugPsur(psur1), JOUR);
    expect(vu).toMatchObject({ source: "portail", exposition: depot.exposition, pages: 86, peutDeposer: false });
    expect(vu.permis).toMatchObject({ conclure: false, designer: false, complements: false });
  });

  it("un rapport reçu hors plateforme : date et canal ; pas de date future", async () => {
    const e = { autorisation: amm, periode_debut: "2025-09-01", periode_fin: "2026-02-28", recu_le: "2026-11-20", canal: "courrier" };
    await expect(enregistrerPsur(cv("lou"), e)).rejects.toBeInstanceOf(Introuvable);
    await expect(enregistrerPsur(cv("sai"), { ...e, canal: "" })).rejects.toBeInstanceOf(ErreurMetier);
    await expect(enregistrerPsur(cv("sai"), { ...e, recu_le: "2026-12-11" })).rejects.toThrow(/futur/);
    psur2 = (await enregistrerPsur(cv("sai"), e)).numero;
    expect(psur2).toBe("PSUR 2026-002");
    expect(await rapport(psur2)).toMatchObject({ evaluer_avant: "2027-01-19" });
    const l = await listePsur(sql, c.lou!);
    expect(l.map((x) => x.numero)).toEqual([psur2, psur1]);
  });

  it("pièces du rapport : le titulaire dépose, un autre usager ne voit rien ; pas de conclusion sans fichier", async () => {
    const o = await objetParNumero(sql, c.resp!, "rapport_periodique", psur1);
    expect(o).toMatchObject({ type: "rapport_periodique", numero: psur1, ouvert: true });
    expect(o!.depose(c.resp!)).toBe(true);
    // Ni un autre usager, ni un agent hors de la vigilance : le rapport n'existe pas pour eux.
    for (const k of ["autre", "collab"]) {
      const x = (await objetParNumero(sql, c[k]!, "rapport_periodique", psur1))!;
      expect([x.connu(c[k]!), x.depose(c[k]!)]).toEqual([false, false]);
    }
    expect(o!.connu(c.lou!)).toBe(true);
    expect(o!.depose(c.lou!)).toBe(false);
    const g = { sql, stockage, compte: c.autre!, jour: JOUR };
    await expect(ouvrirEnvoi(g, { objet: "rapport_periodique", numero: psur1, nom: "psur.pdf", taille: 1024, libelle: "Rapport" })).rejects.toBeInstanceOf(Introuvable);
    const envoi = await ouvrirEnvoi({ ...g, compte: c.resp! }, { objet: "rapport_periodique", numero: psur1, nom: "psur.pdf", taille: 1024, libelle: "Rapport complet" });
    expect(envoi.id).toMatch(/^[0-9a-f-]{36}$/);

    await expect(conclurePsur(cv("eva"), slugPsur(psur1), { decision: "inchange" })).rejects.toThrow(/pas encore de fichier/);
    const r1 = await rapport(psur1);
    await fichier("rapport_periodique", r1.id, c.resp!, "usagers", "Rapport complet");
    const pieces = await piecesDe(sql, c.resp!, o!);
    expect(pieces.map((x) => x.libelle)).toEqual(["Rapport complet"]);
    expect((await fichePsur(sql, c.lou!, slugPsur(psur1), JOUR)).pieces).toHaveLength(1);
    expect((await fichePsur(sql, c.eva!, slugPsur(psur1), JOUR)).permis).toMatchObject({ conclure: true, signal: true, complements: true });
  });

  it("désignation ; compléments : l'horloge s'arrête, puis recule du temps d'attente à la réponse", async () => {
    await expect(designerEvaluateurPsur(cv("lou"), slugPsur(psur1), { evaluateur: c.eva!.id })).rejects.toBeInstanceOf(Introuvable);
    await expect(designerEvaluateurPsur(cv("ivo"), slugPsur(psur1), { evaluateur: c.sai!.id })).rejects.toThrow(/PSUR/);
    await designerEvaluateurPsur(cv("ivo"), slugPsur(psur1), { evaluateur: c.eva!.id });
    expect(await psurAFaire(sql, c.ivo!)).toBe(1);
    await expect(demanderComplementsPsur(cv("ivo"), slugPsur(psur1), { demande: "Détail des cas hépatiques.", repondre_avant: "2027-01-09" })).rejects.toThrow(/évaluateur désigné/);
    await expect(demanderComplementsPsur(cv("eva"), slugPsur(psur1), { demande: "Détail des cas hépatiques.", repondre_avant: JOUR })).rejects.toThrow(/après aujourd'hui/);
    await demanderComplementsPsur(cv("eva", "2026-12-20"), slugPsur(psur1), { demande: "Détail des deux cas hépatiques graves et analyse cumulée.", repondre_avant: "2027-01-19" });
    expect(await rapport(psur1)).toMatchObject({ etat: "complements", horloge_arretee_le: "2026-12-20", complement_avant: "2027-01-19" });
    expect(await titres("resp")).toEqual([`${psur1} : compléments demandés avant le 19/01/2027`]);
    await expect(conclurePsur(cv("eva"), slugPsur(psur1), { decision: "inchange" })).rejects.toThrow(/compléments/i);

    const vu = await fichePsurPortail(sql, c.resp!, slugPsur(psur1), JOUR);
    expect(vu).toMatchObject({ etat: "complements", demandeComplements: expect.stringContaining("cas hépatiques"), evaluateur: null, question: null });
    expect(vu.gestes.map((g) => g.nature)).toEqual(["reception", "complements"]);
    expect(vu.gestes.every((g) => Object.keys(g.details).length === 0)).toBe(true);

    await expect(repondrePsur(cv("autre", "2027-01-05"), slugPsur(psur1), { reponse: "Voici." })).rejects.toBeInstanceOf(Introuvable);
    await repondrePsur(cv("resp", "2027-01-05"), slugPsur(psur1), { reponse: "Analyse cumulée jointe ; les deux cas sont résolus." });
    // 50 jours restaient le 20/12 : l'échéance recule de 16 jours.
    expect(await rapport(psur1)).toMatchObject({ etat: "a_evaluer", evaluer_avant: "2027-02-24", horloge_arretee_le: null, complement_avant: null });
    expect((await titres("eva")).at(-1)).toBe(`${psur1} : le titulaire a répondu`);
    await expect(repondrePsur(cv("resp", "2027-01-06"), slugPsur(psur1), { reponse: "Encore." })).rejects.toThrow(/Aucun complément/);
  });

  it("conclusion : la mise à jour du RCP se motive ; le titulaire est prévenu ; elle ne se modifie plus", async () => {
    await expect(conclurePsur(cv("ivo"), slugPsur(psur1), { decision: "inchange" })).rejects.toThrow(/évaluateur désigné/);
    await expect(conclurePsur(cv("eva"), slugPsur(psur1), { decision: "maj_rcp", commentaire: "" })).rejects.toBeInstanceOf(ErreurMetier);
    await conclurePsur(cv("eva", "2027-01-12"), slugPsur(psur1), { decision: "maj_rcp", commentaire: "Ajouter l'atteinte hépatique à la rubrique 4.8 du RCP." });
    expect(await rapport(psur1)).toMatchObject({ etat: "evalue", decision: "maj_rcp" });
    expect((await titres("resp")).at(-1)).toBe(`${psur1} évalué : mettre à jour le rcp`);
    await expect(conclurePsur(cv("eva"), slugPsur(psur1), { decision: "inchange" })).rejects.toThrow(/déjà évalué/);
    const vu = await fichePsurPortail(sql, c.resp!, slugPsur(psur1), JOUR);
    expect(vu).toMatchObject({ decision: "maj_rcp", commentaire: expect.stringContaining("4.8"), peutDeposer: false });
  });

  it("ouvrir un signal depuis le rapport : le pilote est désigné, l'origine est le PSUR", async () => {
    const r2 = await rapport(psur2);
    await fichier("rapport_periodique", r2.id, c.sai!, "agents", "Rapport reçu par courrier");
    const s = { effet: "Atteinte hépatique", commentaire: "Deux cas graves, délai cohérent, aucun cas antérieur." };
    await expect(ouvrirSignalDuPsur(cv("eva"), slugPsur(psur2), s)).rejects.toThrow(/ne pilote pas/);
    const { signal } = await ouvrirSignalDuPsur(cv("eva"), slugPsur(psur2), { ...s, pilote: c.pia!.id });
    expect(signal).toBe("SIG 2026-01");
    expect(await rapport(psur2)).toMatchObject({ etat: "evalue", decision: "signal" });
    const f = await ficheSignal(sql, c.pia!, "2026-01");
    expect(f).toMatchObject({ origine: "rapport_periodique", precisionOrigine: expect.stringContaining(psur2), constat: s.commentaire, etat: "validation" });
    expect(await titres("pia")).toEqual([`Signal ${signal} : vous en êtes le pilote`]);
    expect((await fichePsur(sql, c.lou!, slugPsur(psur2), JOUR)).signal).toBe(signal);
  });

  it("renouvellement : l'homologation transmet le dernier PSUR avec une échéance ; la vigilance répond", async () => {
    renouvellement = (await ouvrirDemande({ sql, compte: c.resp!, jour: JOUR, adresseIp: null }, { typeCode: "renouvellement", representationId: (await sql<{ id: string }[]>`select id from representation where compte_id = ${c.resp!.id}`)[0]!.id, autorisationId: amm })).numero;
    const f = (await chargerFiche(sql, renouvellement))!;
    expect(await psurDuDossier(sql, c.eva!, f, JOUR)).toBeNull();
    expect(peutTransmettrePsur(c.collab!, f.portee)).toBe(true);
    let e = (await psurDuDossier(sql, c.collab!, f, JOUR))!;
    expect(e).toMatchObject({ peutTransmettre: false, empeche: expect.stringMatching(/Aucune pièce/), echeanceProposee: "2026-12-25", demandes: [] });
    const piece = await fichier("dossier", f.id, c.resp!, "usagers", "PSUR le plus récent");
    e = (await psurDuDossier(sql, c.collab!, f, JOUR))!;
    expect(e).toMatchObject({ peutTransmettre: true, empeche: null, pieces: [{ id: piece, libelle: "PSUR le plus récent" }] });

    const t = { piece, periode_debut: "2026-03-01", periode_fin: "2026-08-31", repondre_avant: "2026-12-28", question: "Le profil de sécurité permet-il le renouvellement ?" };
    await expect(transmettrePsur(ctx("eva"), renouvellement, t)).rejects.toBeInstanceOf(Introuvable);
    await expect(transmettrePsur(ctx("collab"), renouvellement, { ...t, repondre_avant: "2026-12-01" })).rejects.toThrow(/passée/);
    psur3 = (await transmettrePsur(ctx("collab"), renouvellement, t)).numero;
    expect(psur3).toBe("PSUR 2026-003");
    expect(copies).toHaveLength(1);
    expect(copies[0]![1]).toMatch(/^pieces\/rapport_periodique\//);
    await expect(transmettrePsur(ctx("collab"), renouvellement, t)).rejects.toThrow(/attend déjà/);
    const r3 = await rapport(psur3);
    expect(r3).toMatchObject({ etat: "a_evaluer", evaluer_avant: "2026-12-28" });
    const [v] = await sql<{ sha256: string; etat_analyse: string; deposee_par: string }[]>`
      select v.sha256, v.etat_analyse, v.deposee_par from piece_version v join piece p on p.id = v.piece_id where p.objet_type = 'rapport_periodique' and p.objet_id = ${r3.id}`;
    expect(v).toEqual({ sha256: SHA, etat_analyse: "saine", deposee_par: c.resp!.id });
    const vu = await fichePsur(sql, c.eva!, slugPsur(psur3), JOUR);
    expect(vu).toMatchObject({ source: "renouvellement", dossier: renouvellement, question: t.question });
    expect(vu.permis.conclure).toBe(true);
    // Le titulaire voit le rapport, pas la question interne.
    expect(await fichePsurPortail(sql, c.resp!, slugPsur(psur3), JOUR)).toMatchObject({ question: null, dossier: renouvellement });

    await conclurePsur(cv("eva"), slugPsur(psur3), { decision: "inchange", commentaire: "Profil inchangé : rien ne s'oppose au renouvellement." });
    expect(await sql`select titre, lien, dossier_id from notification where compte_id = ${c.collab!.id}`).toEqual([
      { titre: `${renouvellement} : la vigilance a répondu sur le dernier PSUR`, lien: null, dossier_id: f.id },
    ]);
    e = (await psurDuDossier(sql, c.collab!, f, JOUR))!;
    expect(e.demandes).toEqual([
      expect.objectContaining({ numero: psur3, repondreAvant: "2026-12-28", etat: "evalue", decision: "inchange", question: t.question, demandeePar: "Essai COLLAB", lien: null }),
    ]);
    expect(e.peutTransmettre).toBe(true);
    const [j] = await sql<{ details: Record<string, unknown> }[]>`select details from evenement where action = 'homologation' and details->>'operation' = 'psur_transmis'`;
    expect(j!.details).toMatchObject({ numero: renouvellement, rapport: psur3, sha256: SHA, repondre_avant: "2026-12-28" });
  });

  it("échéancier : une évaluation en retard prévient une fois ; un titulaire silencieux est relancé une fois", async () => {
    const e = { autorisation: amm, periode_debut: "2025-03-01", periode_fin: "2025-08-31", recu_le: "2026-12-01", canal: "courriel" };
    const tard = (await enregistrerPsur(cv("sai"), e)).numero;
    const silence = (await enregistrerPsur(cv("sai"), { ...e, periode_debut: "2024-09-01", periode_fin: "2025-02-28" })).numero;
    await expect(reprendrePsur(cv("eva"), slugPsur(silence), { reponse: "Rien." })).rejects.toThrow(/Aucun complément/);
    await demanderComplementsPsur(cv("eva"), slugPsur(silence), { demande: "Rapport complet manquant.", repondre_avant: "2026-12-31" });
    // Le 15/01 : le titulaire est en retard, pas l'évaluation (échéance du 30/01).
    expect(await escaladerPsur(sql, "2027-01-15")).toBe(1);
    expect(await escaladerPsur(sql, "2027-01-16")).toBe(0);
    const g = await sql<{ nature: string; numero: string }[]>`
      select g.nature, r.numero from geste_psur g join rapport_periodique r on r.id = g.rapport_id where g.nature in ('escalade', 'relance') order by g.ordre`;
    expect(g).toEqual([{ nature: "relance", numero: silence }]);
    expect((await titres("resp")).at(-1)).toBe(`${silence} : les compléments demandés sont attendus`);
    // Le 31/01, l'évaluation de « tard » est en retard : sans évaluateur désigné, toute la vigilance des PSUR est prévenue.
    expect(await escaladerPsur(sql, "2027-01-31")).toBe(1);
    for (const k of ["eva", "ivo"]) expect((await titres(k)).filter((t) => t.includes("en retard"))).toEqual([`${tard} : l'évaluation est en retard (échéance du 30/01/2027)`]);
    await reprendrePsur(cv("eva", "2027-02-01"), slugPsur(silence), { reponse: "Réponse reçue par courriel le 01/02/2027." });
    expect((await fichePsur(sql, c.lou!, slugPsur(silence), "2027-02-01")).gestes.map((x) => x.nature)).toEqual(["reception", "complements", "relance", "reponse"]);
  });

  it("immuabilité : ni effacement, ni changement d'identité, rien après l'évaluation ; journal intact", async () => {
    const r1 = await rapport(psur1);
    await expect(sql`delete from rapport_periodique where id = ${r1.id}`).rejects.toThrow();
    await expect(sql`update rapport_periodique set periode_fin = '2026-09-30' where id = ${r1.id}`).rejects.toThrow();
    await expect(sql`update rapport_periodique set commentaire = 'Autre' where id = ${r1.id}`).rejects.toThrow();
    await expect(sql`update rapport_periodique set exposition = 'Autre' where numero = ${psur3}`).rejects.toThrow();
    await expect(sql`delete from geste_psur`).rejects.toThrow();
    await expect(sql`update geste_psur set motif = 'x'`).rejects.toThrow();
    await expect(sql`truncate rapport_periodique cascade`).rejects.toThrow();
    // Un rapport naît à évaluer, sur une AMM du produit et du titulaire.
    const [autreProduit] = await sql<{ id: string }[]>`insert into produit (nom, titulaire_id, forme) values ('Autre produit', ${titulaire}, 'sirop') returning id`;
    await expect(sql`
      insert into rapport_periodique (numero, autorisation_id, produit_id, organisation_id, periode_debut, periode_fin, source, recu_le, cree_par, evaluer_avant)
      values ('PSUR 2026-900', ${amm}, ${autreProduit!.id}, ${titulaire}, '2026-01-01', '2026-06-30', 'portail', '2026-07-01', ${c.resp!.id}, '2026-08-30')`).rejects.toThrow();
    expect(await verifierJournal(sql)).toEqual([]);
    const ops = await sql<{ operation: string }[]>`select details->>'operation' as operation from evenement where entite = 'rapport_periodique' and entite_id = ${psur1} order by id`;
    expect(ops.map((x) => x.operation)).toEqual(["reception", "evaluateur", "complements", "reponse", "evaluation"]);
  });
});
