import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import { REGLAGE_SUPPORT_DEFAUT, scoreSus } from "@/modules/support/regles";
import {
  adoption,
  agirSurDemande,
  compterVue,
  creerCampagne,
  creerDemande,
  declarerVolume,
  demandesSupport,
  enregistrerReglageSupport,
  etatSupport,
  ficheDemande,
  fermerCampagne,
  fixerFinPapier,
  lireReglageSupport,
  majTraitement,
  mesDemandes,
  questionnaireEnAttente,
  registre,
  repondreQuestionnaire,
  saisieUnique,
} from "@/modules/support/support";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Support et usages sur base réelle : une demande ne se lit que par son
// auteur et le support, chaque geste prévient l'autre partie ; le
// questionnaire ne garde que des totaux ; l'audience ne garde que des
// compteurs ; le registre et l'adoption sont journalisés ; les tables
// refusent ce que l'application ne fait jamais.

const d = ESSAI_PG_URL ? describe : describe.skip;
const JOUR = "2026-12-10";
const NOTES = [
  [4, 2, 4, 2, 5, 1, 4, 2, 4, 3],
  [5, 1, 5, 1, 5, 1, 5, 1, 5, 1],
  [3, 3, 3, 3, 3, 3, 3, 3, 3, 3],
  [4, 2, 4, 2, 4, 2, 4, 2, 4, 2],
  [2, 4, 2, 4, 2, 4, 2, 4, 2, 4],
];

d("support et usages (base réelle)", () => {
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  const qui = (k: string) => ({ compte: c[k]!, adresseIp: "192.0.2.20" });
  const notifs = async (compte: string) =>
    sql<{ type: string; titre: string; lien: string | null }[]>`select type, titre, lien from notification where compte_id = ${compte} order by cree_le, id`;

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_support");
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'support@essai.invalid', 'Support', 'Ada'),
        ('agents', 'agent@essai.invalid', 'Agent', 'Bea'),
        ('agents', 'autre@essai.invalid', 'Autre', 'Cyr'),
        ('agents', 'a4@essai.invalid', 'Quatre', 'Dan'),
        ('agents', 'a5@essai.invalid', 'Cinq', 'Eli'),
        ('usagers', 'usager@essai.invalid', 'Usager', 'Ugo')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    const [r] = await sql<{ id: string }[]>`insert into role (code, libelle, profil, espace) values ('support', 'Support', 'administration', 'agents') returning id`;
    await sql`insert into role_droit (role_id, droit) values (${r!.id}, 'administration.support')`;
    await sql`insert into affectation (compte_id, role_id, debut) values (${id.support!}, ${r!.id}, '2026-01-01')`;
    for (const k of Object.keys(id)) c[k] = (await chargerCompte(sql, "bj", id[k]!, JOUR))!;
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("prévoit des engagements par défaut, puis les enregistre", async () => {
    const r = await lireReglageSupport(sql);
    expect(r.enregistre).toBe(false);
    expect(r.priseEnCharge.bloquant).toEqual({ valeur: 4, unite: "heures" });
    await expect(enregistrerReglageSupport(sql, qui("agent"), REGLAGE_SUPPORT_DEFAUT)).rejects.toBeInstanceOf(Introuvable);
    await expect(enregistrerReglageSupport(sql, qui("support"), { ...REGLAGE_SUPPORT_DEFAUT, horaires: { debut: "08:00", fin: "08:15" } })).rejects.toBeInstanceOf(ErreurMetier);
    await enregistrerReglageSupport(sql, qui("support"), { ...REGLAGE_SUPPORT_DEFAUT, horaires: { debut: "07:30", fin: "16:30" } });
    const apres = await lireReglageSupport(sql);
    expect(apres.enregistre).toBe(true);
    expect(apres.horaires).toEqual({ debut: "07:30", fin: "16:30" });
  });

  let numero = "";
  it("enregistre la demande d'un usager, avec ses échéances, et prévient le support", async () => {
    await expect(creerDemande(sql, qui("usager"), JOUR, { titre: "x", description: "", priorite: "majeur" })).rejects.toBeInstanceOf(ErreurMetier);
    await expect(creerDemande(sql, qui("usager"), JOUR, { titre: "Reçu absent", description: "Le reçu manque.", priorite: "urgentissime" })).rejects.toBeInstanceOf(ErreurMetier);
    const r = await creerDemande(sql, qui("usager"), JOUR, {
      titre: "Le reçu de paiement ne s'affiche pas",
      description: "Après le paiement, le reçu n'apparaît pas.",
      priorite: "majeur",
      ecran: "/mon-espace/paiements",
    });
    numero = r.numero;
    expect(numero).toMatch(/^SUP-\d{4}$/);
    const [l] = await sql<{ statut: string; cree_le: Date; echeance_prise: Date; echeance_resolution: Date | null }[]>`
      select statut, cree_le, echeance_prise, echeance_resolution from demande_support where numero = ${numero}`;
    expect(l!.statut).toBe("nouvelle");
    expect(l!.echeance_prise.getTime()).toBeGreaterThan(l!.cree_le.getTime());
    expect(l!.echeance_resolution!.getTime()).toBeGreaterThan(l!.echeance_prise.getTime());
    const n = await notifs(id.support!);
    expect(n).toEqual([{ type: "support", titre: `Demande de support ${numero} : Le reçu de paiement ne s'affiche pas`, lien: `/administration/support/${numero}` }]);
    expect(await notifs(id.agent!)).toEqual([]);
  });

  it("ne montre une demande qu'à son auteur et au support (404 pour les autres)", async () => {
    expect((await mesDemandes(sql, c.usager!)).map((x) => x.numero)).toEqual([numero]);
    expect(await mesDemandes(sql, c.agent!)).toEqual([]);
    expect((await demandesSupport(sql, c.support!)).map((x) => x.numero)).toContain(numero);
    await expect(demandesSupport(sql, c.agent!)).rejects.toBeInstanceOf(Introuvable);
    await expect(ficheDemande(sql, c.agent!, numero)).rejects.toBeInstanceOf(Introuvable);
    await expect(ficheDemande(sql, c.usager!, "SUP-9999")).rejects.toBeInstanceOf(Introuvable);
    const f = await ficheDemande(sql, c.usager!, numero);
    expect(f.estAuteur).toBe(true);
    expect(f.estSupport).toBe(false);
    expect(f.ecran).toBe("/mon-espace/paiements");
    await expect(agirSurDemande(sql, qui("agent"), JOUR, numero, { geste: "message", texte: "Je regarde." })).rejects.toBeInstanceOf(Introuvable);
    // L'auteur ne prend pas en charge, ne résout pas, ne requalifie pas sa demande.
    await expect(agirSurDemande(sql, qui("usager"), JOUR, numero, { geste: "prise_en_charge" })).rejects.toBeInstanceOf(Introuvable);
    await expect(agirSurDemande(sql, qui("usager"), JOUR, numero, { geste: "resolution", texte: "Réglé." })).rejects.toBeInstanceOf(Introuvable);
    await expect(agirSurDemande(sql, qui("usager"), JOUR, numero, { geste: "requalification", priorite: "bloquant", texte: "Urgent." })).rejects.toBeInstanceOf(Introuvable);
  });

  it("suit les gestes du support et de l'auteur, chacun prévenant l'autre", async () => {
    await agirSurDemande(sql, qui("support"), JOUR, numero, { geste: "prise_en_charge" });
    await expect(agirSurDemande(sql, qui("support"), JOUR, numero, { geste: "prise_en_charge" })).rejects.toThrow("déjà prise en charge");
    await expect(agirSurDemande(sql, qui("support"), JOUR, numero, { geste: "requalification", priorite: "majeur", texte: "Même chose." })).rejects.toThrow("déjà cette priorité");
    const [avant] = await sql<{ echeance_resolution: Date }[]>`select echeance_resolution from demande_support where numero = ${numero}`;
    await agirSurDemande(sql, qui("support"), JOUR, numero, { geste: "requalification", priorite: "bloquant", texte: "Paiements bloqués pour tous." });
    const [apres] = await sql<{ priorite: string; echeance_resolution: Date }[]>`select priorite, echeance_resolution from demande_support where numero = ${numero}`;
    expect(apres!.priorite).toBe("bloquant");
    expect(apres!.echeance_resolution.getTime()).toBeLessThan(avant!.echeance_resolution.getTime());
    await agirSurDemande(sql, qui("usager"), JOUR, numero, { geste: "message", texte: "Merci, c'est toujours le cas." });
    await expect(agirSurDemande(sql, qui("usager"), JOUR, numero, { geste: "reouverture", texte: "Pas résolue." })).rejects.toThrow("Seule une demande résolue");
    await agirSurDemande(sql, qui("support"), JOUR, numero, { geste: "resolution", texte: "Reçu régénéré." });
    await expect(agirSurDemande(sql, qui("support"), JOUR, numero, { geste: "requalification", priorite: "mineur", texte: "Finalement." })).rejects.toThrow("rouvrez-la");
    await agirSurDemande(sql, qui("usager"), JOUR, numero, { geste: "reouverture", texte: "Le reçu est vide." });

    const f = await ficheDemande(sql, c.support!, numero);
    expect(f.statut).toBe("en_cours");
    expect(f.resolue_le).toBeNull();
    expect(f.prisPar).toBe("Ada Support");
    expect(f.messages.map((m) => [m.geste, m.duSupport])).toEqual([
      ["prise_en_charge", true],
      ["requalification", true],
      ["message", false],
      ["resolution", true],
      ["reouverture", false],
    ]);
    expect(f.messages[1]!.priorite).toBe("bloquant");
    const u = (await notifs(id.usager!)).map((x) => [x.titre, x.lien]);
    expect(u).toEqual([
      [`Votre demande ${numero} est prise en charge`, `/mon-espace/support/${numero}`],
      [`Votre demande ${numero} passe en priorité « bloquant »`, `/mon-espace/support/${numero}`],
      [`Votre demande ${numero} est résolue`, `/mon-espace/support/${numero}`],
    ]);
    // Une fois prise, seule la personne qui l'a en charge est prévenue des messages de l'auteur.
    const s = (await notifs(id.support!)).map((x) => x.titre);
    expect(s).toEqual([expect.stringContaining("Demande de support"), `Nouveau message sur ${numero}`, `${numero} est rouverte`]);
  });

  it("refuse d'effacer ou de réécrire une demande et ses messages", async () => {
    await expect(sql`delete from demande_support where numero = ${numero}`).rejects.toThrow();
    await expect(sql`update demande_support set titre = 'Autre' where numero = ${numero}`).rejects.toThrow();
    await expect(sql`update message_support set texte = 'Réécrit'`).rejects.toThrow();
    await expect(sql`delete from message_support`).rejects.toThrow();
    await expect(sql`truncate demande_support cascade`).rejects.toThrow();
  });

  let campagne = "";
  it("ouvre une campagne, une à la fois, aux agents seulement", async () => {
    await expect(creerCampagne(sql, qui("agent"), JOUR, { titre: "Satisfaction", ouverte_le: JOUR, fermee_le: "2026-12-24" })).rejects.toBeInstanceOf(Introuvable);
    await expect(creerCampagne(sql, qui("support"), JOUR, { titre: "Passée", ouverte_le: "2026-11-01", fermee_le: "2026-11-15" })).rejects.toThrow("déjà fermée");
    campagne = await creerCampagne(sql, qui("support"), JOUR, { titre: "Satisfaction décembre", ouverte_le: JOUR, fermee_le: "2026-12-24" });
    await expect(creerCampagne(sql, qui("support"), JOUR, { titre: "Doublon", ouverte_le: "2026-12-20", fermee_le: "2026-12-31" })).rejects.toThrow("une seule à la fois");
    expect((await questionnaireEnAttente(sql, c.agent!, JOUR))?.id).toBe(campagne);
    expect(await questionnaireEnAttente(sql, c.usager!, JOUR)).toBeNull();
    expect(await questionnaireEnAttente(sql, c.agent!, "2026-12-25")).toBeNull();
  });

  it("ne garde que les totaux des réponses, et ne montre le score qu'à partir de cinq", async () => {
    await expect(repondreQuestionnaire(sql, qui("usager"), JOUR, { campagne, notes: NOTES[0] })).rejects.toBeInstanceOf(Introuvable);
    await expect(repondreQuestionnaire(sql, qui("agent"), JOUR, { campagne, notes: [4, 2, 4] })).rejects.toBeInstanceOf(ErreurMetier);
    const repondants = ["agent", "autre", "a4", "a5"];
    for (let i = 0; i < repondants.length; i++) await repondreQuestionnaire(sql, qui(repondants[i]!), JOUR, { campagne, notes: NOTES[i] });
    await expect(repondreQuestionnaire(sql, qui("agent"), JOUR, { campagne, notes: NOTES[0] })).rejects.toThrow("déjà répondu");
    expect(await questionnaireEnAttente(sql, c.agent!, JOUR)).toBeNull();

    let e = await etatSupport(sql, c.support!, JOUR);
    expect(e.campagnes[0]!.reponses).toBe(4);
    expect(e.campagnes[0]!.score).toBeNull();
    expect(e.campagnes[0]!.repartition).toBeNull();

    await repondreQuestionnaire(sql, qui("support"), JOUR, { campagne, notes: NOTES[4] });
    e = await etatSupport(sql, c.support!, JOUR);
    const attendu = NOTES.reduce((s, n) => s + scoreSus(n), 0) / 5;
    expect(e.campagnes[0]!.score).toBe(Math.round(attendu * 10) / 10);
    expect(e.campagnes[0]!.repartition!.reduce((s, n) => s + n, 0)).toBe(5);
    expect(e.campagnes[0]!.moyennes![0]).toBe(3.6);

    // Aucune note individuelle n'est gardée : la participation ne porte que la campagne et le compte.
    const colonnes = await sql<{ column_name: string }[]>`
      select column_name from information_schema.columns where table_name = 'participation_satisfaction' order by ordinal_position`;
    expect(colonnes.map((x) => x.column_name)).toEqual(["campagne_id", "compte_id"]);
    const j = await sql<{ details: Record<string, unknown> }[]>`select details from evenement where entite = 'campagne_satisfaction' and details->>'geste' = 'participation'`;
    expect(j).toHaveLength(5);
    expect(j.every((x) => Object.keys(x.details).join() === "geste")).toBe(true);

    // Les totaux ne bougent qu'avec une réponse ; une réponse ne se retire pas.
    await expect(sql`update campagne_satisfaction set somme_scores = 0 where id = ${campagne}`).rejects.toThrow();
    await expect(sql`update campagne_satisfaction set reponses = reponses + 2 where id = ${campagne}`).rejects.toThrow();
    await expect(sql`delete from participation_satisfaction`).rejects.toThrow();
    await expect(sql`delete from campagne_satisfaction`).rejects.toThrow();
  });

  it("ferme une campagne qui a des réponses sans toucher son ouverture", async () => {
    await fermerCampagne(sql, qui("support"), "2026-12-12", campagne);
    const [x] = await sql<{ ouverte_le: string; fermee_le: string }[]>`select ouverte_le::text, fermee_le::text from campagne_satisfaction where id = ${campagne}`;
    expect(x).toEqual({ ouverte_le: JOUR, fermee_le: "2026-12-11" });
    await expect(fermerCampagne(sql, qui("support"), "2026-12-12", campagne)).rejects.toThrow("déjà fermée");
  });

  it("compte les écrans sans rien garder d'autre", async () => {
    await compterVue(sql, JOUR, "agents", "/inspection/missions/:n", 800);
    await compterVue(sql, JOUR, "agents", "/inspection/missions/:n", 2600);
    await compterVue(sql, JOUR, "agents", "/inspection/missions/:n", null);
    await compterVue(sql, JOUR, "public", "/medicaments", 400);
    const l = await sql`select * from mesure_audience order by gabarit`;
    expect(l.map((x) => ({ ...x }))).toEqual([
      { jour: expect.anything(), espace: "agents", gabarit: "/inspection/missions/:n", vues: 3, chargements: 2, lents: 1 },
      { jour: expect.anything(), espace: "public", gabarit: "/medicaments", vues: 1, chargements: 1, lents: 0 },
    ]);
    await expect(sql`insert into mesure_audience (jour, espace, gabarit, vues) values (${JOUR}, 'agents', '/dossiers/BJ-2026-001', 1)`).rejects.toThrow();
    const e = await etatSupport(sql, c.support!, JOUR);
    expect(e.audience.parEspace).toEqual({ agents: 3, usagers: 0, public: 1 });
    expect(e.audience.lents).toBe(1);
  });

  it("calcule l'adoption avec les volumes déclarés et la fin du papier", async () => {
    await expect(declarerVolume(sql, qui("agent"), JOUR, { fonction: "rs", mois: "2026-11", nombre: "3" })).rejects.toBeInstanceOf(Introuvable);
    await expect(declarerVolume(sql, qui("support"), JOUR, { fonction: "rs", mois: "2027-01", nombre: "3" })).rejects.toThrow("pas commencé");
    await declarerVolume(sql, qui("support"), JOUR, { fonction: "rs", mois: "2026-11", nombre: "3", note: "Registre papier" });
    await declarerVolume(sql, qui("support"), JOUR, { fonction: "rs", mois: "2026-11", nombre: "4", note: "Registre corrigé" });
    await fixerFinPapier(sql, qui("support"), { fonction: "ri", fin_papier_le: "2026-10-31", note: "Note de service" });
    const a = await adoption(sql, JOUR, "Africa/Porto-Novo");
    const rs = a.find((x) => x.fonction === "rs")!;
    expect(rs.mois.map((m) => m.mois)).toEqual(["2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01"]);
    expect(rs.mois[4]).toEqual({ mois: "2026-11-01", siri: 0, horsSiri: 4, part: 0 });
    expect(rs.mois[3]!.part).toBeNull();
    const ri = a.find((x) => x.fonction === "ri")!;
    expect(ri.finPapier).toBe("2026-10-31");
    // Après la fin du papier, aucun dossier ne se tient hors SIRI, mais sans dossier la part reste inconnue.
    expect(ri.mois[4]).toEqual({ mois: "2026-11-01", siri: 0, horsSiri: null, part: null });
    const j = await sql<{ details: { avant: number | null; apres: number } }[]>`
      select details from evenement where action = 'adoption' and entite = 'volume_hors_siri' order by id`;
    expect(j.map((x) => [x.details.avant, x.details.apres])).toEqual([
      [null, 3],
      [3, 4],
    ]);
  });

  it("repère les fiches de référentiel saisies deux fois", async () => {
    await sql`insert into organisation (types, raison_sociale, pays) values ('{titulaire}', 'Laboratoires Fictifs SA', 'FR'), ('{titulaire}', 'LABORATOIRES FICTIFS S.A.', 'FR'), ('{titulaire}', 'Autre Labo', 'FR')`;
    const s = await saisieUnique(sql);
    expect(s.total).toBe(3);
    expect(s.groupes).toHaveLength(1);
    expect(s.groupes[0]!.nature).toBe("organisations");
    expect(s.part).toBeCloseTo(2 / 3);
  });

  it("tient le registre des traitements, chaque modification au journal", async () => {
    const r = await registre(sql);
    expect(r.map((x) => x.code)).toEqual(["comptes", "homologation", "inspection", "vigilance", "portail", "demarches", "support"]);
    const v = r.find((x) => x.code === "vigilance")!;
    const brut = { ...v, conservation: "10 ans, données de santé pseudonymisées", analyse_impact: "faite", analyse_le: "2026-12-01" };
    await expect(majTraitement(sql, qui("agent"), JOUR, brut)).rejects.toBeInstanceOf(Introuvable);
    await expect(majTraitement(sql, qui("support"), JOUR, { ...brut, analyse_le: "" })).rejects.toThrow("porte sa date");
    await expect(majTraitement(sql, qui("support"), JOUR, { ...brut, analyse_le: "2026-12-31" })).rejects.toThrow("à venir");
    await majTraitement(sql, qui("support"), JOUR, brut);
    const apres = (await registre(sql)).find((x) => x.code === "vigilance")!;
    expect(apres.analyse_impact).toBe("faite");
    expect(apres.maj_par).toBe("Ada Support");
    const [j] = await sql<{ details: { code: string; champs: string[] } }[]>`select details from evenement where action = 'registre'`;
    expect(j!.details.code).toBe("vigilance");
    expect(j!.details.champs).toEqual(["conservation", "analyse_impact", "analyse_le"]);
    await expect(sql`delete from traitement_donnees where code = 'vigilance'`).rejects.toThrow();
  });

  it("garde le journal intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
