import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import type { Droit } from "@/lib/droits";
import { verifierJournal } from "@/lib/journal";
import { franchir, publierCircuit } from "@/modules/circuits/moteur";
import { CIRCUITS_DEMARCHES_EXEMPLE } from "@/modules/demarches/circuit-exemple";
import { decisionDeLaDemarche, deciderDemarche } from "@/modules/demarches/decisions";
import { deposerDemarche, enregistrerDemarche, etatDemarche, ouvrirDemarche, type Contexte } from "@/modules/demarches/demarches";
import { detacherEig, essaiDeLaDemarche, essaiDuCas, gesteEssai, rattacherEig, registreEssais } from "@/modules/demarches/essais";
import { PARAMETRE_EXEMPLE } from "@/modules/demarches/exemple";
import { demanderAnalyseLot, inscrireResultat, lotDeLaDemarche, rendreResultat } from "@/modules/demarches/laboratoire";
import { enregistrerBrouillon, ouvrirBrouillon, publierBrouillon } from "@/modules/demarches/parametrage";
import { essaiPublic, essaisPublics, lotsLiberes, repertoireTextes, textesPublics } from "@/modules/demarches/registres";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Essais cliniques, libération des lots et textes publiés (lot 6, #6d à #6f)
// en base : l'autorisation inscrit l'essai au registre (public sans
// investigateur ni conditions) ; une modification et le rapport final le
// font évoluer ; le registre suspend, lève, rattache les événements
// indésirables graves. Un lot se libère après une analyse conforme rendue
// par le laboratoire, jamais après une analyse non conforme. Un texte publié
// entre au répertoire, en abroge un autre ; seuls les textes à diffusion
// publique sortent. Rien de ce qui est inscrit ne change plus.

describe.skipIf(!ESSAI_PG_URL)("essais, lots et textes en base", () => {
  const JOUR = "2027-03-01";
  let sql: Sql;
  let essais: Compte;
  let registre: Compte;
  let sig: Compte;
  let lots: Compte;
  let labo: Compte;
  let regl: Compte;
  let representant: Compte;
  let promoteur: string;
  let autrePromoteur: string;
  let fabricant: string;
  let vaccin: string;
  let essai: { id: string; numero: string; dossier: string };

  const ctx = (compte: Compte): Contexte => ({ sql, compte, jour: JOUR, adresseIp: "192.0.2.63" });

  async function creerAgent(nom: string, role: string, droits: Droit[]): Promise<Compte> {
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('agents', ${`${nom}@essai.invalid`}, ${nom}, 'Essai') returning id`;
    const [r] = await sql<{ id: string }[]>`
      insert into role (code, libelle, profil, espace) values (${role}, ${`Rôle ${role}`}, 'agent', 'agents') returning id`;
    await sql`insert into role_droit ${sql(droits.map((droit) => ({ role_id: r!.id, droit })))}`;
    await sql`insert into affectation (compte_id, role_id) values (${c!.id}, ${r!.id})`;
    return (await chargerCompte(sql, "bj", c!.id, JOUR))!;
  }

  const idDe = async (numero: string) => (await sql<{ id: string }[]>`select id from dossier where numero = ${numero}`)[0]!.id;
  const etape = async (dossierId: string) => (await sql<{ etape_code: string; statut: string }[]>`select etape_code, statut from dossier where id = ${dossierId}`)[0];

  /** Démarche reçue hors plateforme, complétée, pièces jointes, déposée. */
  async function deposee(par: Compte, typeCode: string, o: { organisationId?: string; produitId?: string }, formulaire: Record<string, unknown>) {
    const { numero } = await ouvrirDemarche(ctx(par), { typeCode, ...o });
    await enregistrerDemarche(ctx(par), numero, formulaire);
    const dossierId = await idDe(numero);
    const t = PARAMETRE_EXEMPLE.types.find((x) => x.code === typeCode)!;
    for (const p of t.pieces.filter((x) => x.obligatoire)) {
      const [piece] = await sql<{ id: string }[]>`
        insert into piece (objet_type, objet_id, libelle, origine, visibilite, cree_par)
        values ('dossier', ${dossierId}, ${p.libelle}, 'agents', 'dossier', ${par.id}) returning id`;
      await sql`
        insert into piece_version (piece_id, numero, nom_fichier, type_mime, taille, sha256, cle_stockage, deposee_par, etat_analyse)
        values (${piece!.id}, 1, 'piece.pdf', 'application/pdf', 1024, ${randomBytes(32).toString("hex")}, ${`essai/${randomBytes(8).toString("hex")}`}, ${par.id}, 'saine')`;
    }
    await deposerDemarche(ctx(par), numero);
    return { numero, dossierId };
  }

  async function jusquA(dossierId: string, par: Compte, actions: string[]) {
    for (const action of actions) await franchir(sql, { dossierId, action, compteId: par.id, jour: JOUR, autoriser: () => true });
  }

  /** La décision proposée à qui tient l'étape, modifiée au besoin, puis délivrée. */
  async function delivrer(par: Compte, numero: string, retouches: Record<string, unknown> = {}) {
    const d = await decisionDeLaDemarche(sql, par, await etatDemarche(sql, par, numero), JOUR);
    expect(d?.possible).toBeTruthy();
    return deciderDemarche(ctx(par), numero, { ...d!.possible!.valeurs, ...retouches });
  }

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_essais_lots_textes");
    essais = await creerAgent("essais", "agent_essais", ["essais.lire", "essais.ouvrir"]);
    registre = await creerAgent("registre", "registre_essais", ["essais.lire", "essais.registre"]);
    sig = await creerAgent("signataire", "signataire", ["essais.lire", "liberation.lire", "systeme.lire"]);
    lots = await creerAgent("lots", "agent_lots", ["liberation.lire", "liberation.ouvrir"]);
    labo = await creerAgent("labo", "agent_laboratoire", ["laboratoire.lire", "laboratoire.ouvrir"]);
    regl = await creerAgent("regl", "agent_reglementation", ["systeme.lire", "systeme.ouvrir"]);
    [promoteur, autrePromoteur, fabricant] = (await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle)
      values (array['promoteur'], 'Institut de recherche Modèle', 'IRM'),
             (array['promoteur'], 'Fondation Modèle pour la santé', 'FMS'),
             (array['fabricant', 'exploitant'], 'Vaccins Modèles SA', 'VMS')
      returning id`).map((x) => x.id) as [string, string, string];
    const [u] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('usagers', 'promoteur@essai.invalid', 'promoteur', 'Essai') returning id`;
    representant = (await chargerCompte(sql, "bj", u!.id, JOUR))!;
    await sql`insert into representation (organisation_id, compte_id, qualite, cree_par) values (${promoteur}, ${representant.id}, 'responsable', ${essais.id})`;
    [vaccin] = (await sql<{ id: string }[]>`insert into produit (nom) values ('Vaccin antiamaril Modèle') returning id`).map((x) => x.id) as [string];

    for (const c of CIRCUITS_DEMARCHES_EXEMPLE) {
      await publierCircuit(sql, { code: c.code, fonction: c.fonction, libelle: c.libelle, definition: c.definition, compteId: essais.id });
    }
    const qui = { compteId: essais.id, adresseIp: "192.0.2.63" };
    const n = await ouvrirBrouillon(sql, qui);
    await enregistrerBrouillon(sql, n, structuredClone(PARAMETRE_EXEMPLE));
    await publierBrouillon(sql, qui, n);
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("autorisation : le signataire inscrit l'essai au registre ; le public le lit sans investigateur ni conditions", async () => {
    const { numero, dossierId } = await deposee(essais, "autorisation_essai", { organisationId: promoteur }, {
      titre: "Essai Modèle de phase III de l'artésunate injectable dans le paludisme grave de l'enfant",
      titre_public: "Un traitement injectable du paludisme grave chez l'enfant",
      phase: "phase 3",
      produit: "Artésunate Modèle 60 mg",
      pathologie: "Paludisme grave",
      participants: 300,
      sites: "CHU Modèle, Cotonou\nHôpital Modèle, Parakou",
      investigateur: "Pr I. Modèle",
      fin_prevue: "2028-12-31",
    });
    await jusquA(dossierId, essais, ["recevable", "avis_favorable", "evaluation_favorable"]);
    const d = await decisionDeLaDemarche(sql, sig, await etatDemarche(sql, sig, numero), JOUR);
    expect(d!.possible!.valeurs).toMatchObject({ phase: "III", participants: "300", fin_prevue: "2028-12-31", pathologie: "Paludisme grave" });
    await expect(deciderDemarche(ctx(essais), numero, d!.possible!.valeurs)).rejects.toThrow("Introuvable");
    await expect(deciderDemarche(ctx(sig), numero, { ...d!.possible!.valeurs, fin_prevue: "2027-01-01" })).rejects.toThrow("La fin prévue ne peut pas précéder");
    await expect(deciderDemarche(ctx(sig), numero, { ...d!.possible!.valeurs, phase: "V" })).rejects.toThrow("Choisir la phase");

    expect(await delivrer(sig, numero, { conditions: "Rapport de sécurité tous les six mois." })).toEqual({ autorisation: "BJ-EC-2027-0001" });
    const [x] = await sql<{ id: string; statut: string; promoteur_id: string; urgence: boolean; autorise_le: string; participants: number; conditions: string }[]>`
      select id, statut, promoteur_id, urgence, autorise_le, participants, conditions from essai_clinique where numero = 'BJ-EC-2027-0001'`;
    expect(x).toMatchObject({ statut: "en_cours", promoteur_id: promoteur, urgence: false, autorise_le: JOUR, participants: 300 });
    essai = { id: x!.id, numero: "BJ-EC-2027-0001", dossier: numero };
    expect(await etape(dossierId)).toEqual({ etape_code: "autorise", statut: "clos" });

    // Le registre : pour qui voit la fonction CT, pas pour l'agent des lots.
    expect((await registreEssais(sql, essais))!.map((e) => [e.numero, e.statut, e.dossier])).toEqual([["BJ-EC-2027-0001", "en_cours", numero]]);
    expect(await registreEssais(sql, lots)).toBeNull();
    // Le dossier montre l'essai inscrit ; le promoteur ne lit pas l'investigateur.
    const vu = await essaiDeLaDemarche(sql, essais, await etatDemarche(sql, essais, numero));
    expect(vu).toMatchObject({ relation: "inscrit", fiche: { numero: "BJ-EC-2027-0001", investigateur: "Pr I. Modèle" }, gestes: [], tenir: false });
    const tenu = await essaiDeLaDemarche(sql, registre, await etatDemarche(sql, registre, numero));
    expect(tenu).toMatchObject({ gestes: ["suspendre", "retirer"], tenir: true });

    // Public : le titre en langage courant, ni investigateur ni conditions.
    const pub = await essaisPublics(sql, { q: "paludisme" });
    expect(pub.map((e) => [e.numero, e.titre, e.phase, e.promoteur])).toEqual([["BJ-EC-2027-0001", "Un traitement injectable du paludisme grave chez l'enfant", "III", "IRM"]]);
    expect(JSON.stringify(pub)).not.toContain("Modèle, Pr");
    expect(JSON.stringify(pub)).not.toContain("Pr I. Modèle");
    expect(JSON.stringify(pub)).not.toContain("six mois");
    expect((await essaiPublic(sql, "BJ-EC-2027-0001"))!.evenements).toEqual([{ nature: "autorisation", le: JOUR }]);
    expect(await essaisPublics(sql, { statut: "termine" })).toEqual([]);
  });

  it("urgence : l'autorisation porte un terme obligatoire", async () => {
    const { numero, dossierId } = await deposee(essais, "essai_urgence", { organisationId: autrePromoteur }, {
      titre: "Essai Modèle d'un vaccin candidat contre une fièvre hémorragique",
      phase: "II-III",
      produit: "Vaccin candidat Modèle",
      pathologie: "Fièvre hémorragique (épidémie déclarée)",
      participants: 1200,
      sites: "Centres de santé Modèles du département du Couffo",
      investigateur: "Dr U. Modèle",
      fin_prevue: "2027-09-30",
    });
    await jusquA(dossierId, essais, ["evaluation_favorable"]);
    await expect(delivrer(sig, numero, { fin_prevue: "" })).rejects.toThrow("Terme de l'autorisation");
    expect(await delivrer(sig, numero)).toEqual({ autorisation: "BJ-EC-2027-0002" });
    const [x] = await sql<{ urgence: boolean; fin_prevue: string; titre_public: string | null }[]>`
      select urgence, fin_prevue, titre_public from essai_clinique where numero = 'BJ-EC-2027-0002'`;
    expect(x).toEqual({ urgence: true, fin_prevue: "2027-09-30", titre_public: null });
    // Sans titre en langage courant, le public lit le titre.
    expect((await essaiPublic(sql, "BJ-EC-2027-0002"))!.titre).toBe("Essai Modèle d'un vaccin candidat contre une fièvre hémorragique");
  });

  it("modification substantielle : l'essai du promoteur seul, ce qui change s'inscrit avec l'avant et l'après", async () => {
    const { numero, dossierId } = await deposee(essais, "modification_essai", { organisationId: promoteur }, {
      essai: "bj-ec-2027-1",
      modification: "Ajout d'un site à Abomey et de 60 participants.",
    });
    await jusquA(dossierId, essais, ["recevable", "avis_favorable", "evaluation_favorable"]);
    const d = await decisionDeLaDemarche(sql, sig, await etatDemarche(sql, sig, numero), JOUR);
    expect(d!.possible!.valeurs).toMatchObject({ essai: essai.id, objet: "Ajout d'un site à Abomey et de 60 participants." });
    // Seuls les essais en cours du promoteur sont au choix : pas celui de la fondation.
    expect(d!.choix.essais.map((e) => e.code)).toEqual([essai.id]);
    const [urgence] = await sql<{ id: string }[]>`select id from essai_clinique where numero = 'BJ-EC-2027-0002'`;
    await expect(delivrer(sig, numero, { essai: urgence!.id })).rejects.toThrow("pas un essai en cours du promoteur");

    await delivrer(sig, numero, { sites: "CHU Modèle, Cotonou\nHôpital Modèle, Parakou\nCHD Modèle, Abomey", participants: "360" });
    const [x] = await sql<{ participants: number; sites: string }[]>`select participants, sites from essai_clinique where id = ${essai.id}`;
    expect(x).toEqual({ participants: 360, sites: "CHU Modèle, Cotonou\nHôpital Modèle, Parakou\nCHD Modèle, Abomey" });
    const [v] = await sql<{ nature: string; details: { objet: string; avant: { participants: number }; apres: { participants: number } } }[]>`
      select nature, details from evenement_essai where dossier_id = ${dossierId}`;
    expect(v).toMatchObject({ nature: "modification", details: { avant: { participants: 300 }, apres: { participants: 360 } } });
    const vise = await essaiDeLaDemarche(sql, essais, await etatDemarche(sql, essais, numero));
    expect(vise).toMatchObject({ relation: "vise", fiche: { numero: essai.numero, participants: 360 } });
    expect((await essaiPublic(sql, essai.numero))!.modifications).toBe(1);
  });

  it("registre : suspendre, lever la suspension ; motivé, daté, le promoteur prévenu ; droit essais.registre seul", async () => {
    await expect(gesteEssai(ctx(essais), essai.id, "suspendre", { le: JOUR, motif: "Analyse de sécurité" })).rejects.toThrow("Introuvable");
    await expect(gesteEssai(ctx(registre), essai.id, "suspendre", { le: JOUR, motif: "x" })).rejects.toThrow("Motif");
    await expect(gesteEssai(ctx(registre), essai.id, "suspendre", { le: "2027-02-01", motif: "Analyse de sécurité" })).rejects.toThrow("précéder l'autorisation");
    await expect(gesteEssai(ctx(registre), essai.id, "suspendre", { le: "2027-03-02", motif: "Analyse de sécurité" })).rejects.toThrow("postérieure");
    await expect(gesteEssai(ctx(registre), essai.id, "reprendre", { le: JOUR, motif: "Analyse terminée" })).rejects.toThrow("ce geste ne s'y applique pas");
    await gesteEssai(ctx(registre), essai.id, "suspendre", { le: JOUR, motif: "Deux événements indésirables graves en cours d'analyse." });
    expect((await sql<{ statut: string }[]>`select statut from essai_clinique where id = ${essai.id}`)[0]!.statut).toBe("suspendu");
    const notes = await sql<{ titre: string; type: string }[]>`select titre, type from notification where compte_id = ${representant.id}`;
    expect(notes).toEqual([{ type: "essai", titre: "Essai BJ-EC-2027-0001 : suspendu — Deux événements indésirables graves en cours d'analyse." }]);
    await gesteEssai(ctx(registre), essai.id, "reprendre", { le: JOUR, motif: "Imputabilité écartée par le comité." });
    const histoire = await sql<{ nature: string }[]>`select nature from evenement_essai where essai_id = ${essai.id} order by cree_le`;
    expect(histoire.map((h) => h.nature)).toEqual(["autorisation", "modification", "suspension", "reprise"]);
    expect((await essaiPublic(sql, essai.numero))!.statut).toBe("en_cours");
  });

  it("événements indésirables graves : rattachés au registre, une fois, détachés avec un motif", async () => {
    const [c1, c2] = (await sql<{ id: string }[]>`
      insert into cas_vigilance (numero, recu_le, canal, declarant, nature, saisi_par, grave_declare, trier_avant)
      values ('VIG 2027-0001', now(), 'telephone', 'medecin', 'effet_indesirable', ${essais.id}, true, now() + interval '1 day'),
             ('VIG 2027-0002', now(), 'telephone', 'medecin', 'effet_indesirable', ${essais.id}, true, now() + interval '1 day')
      returning id`).map((x) => x.id) as [string, string];
    await expect(rattacherEig(ctx(essais), essai.id, { cas: "VIG 2027-0001" })).rejects.toThrow("Introuvable");
    await expect(rattacherEig(ctx(registre), essai.id, { cas: "2027-1" })).rejects.toThrow("Numéro de cas attendu");
    await expect(rattacherEig(ctx(registre), essai.id, { cas: "vig 2027-99" })).rejects.toThrow("Aucun cas VIG 2027-0099");
    expect(await rattacherEig(ctx(registre), essai.id, { cas: "vig 2027-1" })).toBe("VIG 2027-0001");
    await expect(rattacherEig(ctx(registre), essai.id, { cas: "VIG 2027-0001" })).rejects.toThrow("déjà rattaché à cet essai");
    const [urgence] = await sql<{ id: string }[]>`select id from essai_clinique where numero = 'BJ-EC-2027-0002'`;
    await expect(rattacherEig(ctx(registre), urgence!.id, { cas: "VIG 2027-0001" })).rejects.toThrow("déjà rattaché à l'essai BJ-EC-2027-0001");
    expect(await essaiDuCas(sql, c1)).toMatchObject({ numero: essai.numero, statut: "en_cours" });
    expect(await essaiDuCas(sql, c2)).toBeNull();

    // Rattaché par erreur : détaché avec un motif, puis rattaché au bon essai.
    const [g] = await sql<{ id: string }[]>`select id from eig_essai where cas_id = ${c1}`;
    await expect(detacherEig(ctx(registre), g!.id, { motif: "x" })).rejects.toThrow("Motif du détachement");
    await detacherEig(ctx(registre), g!.id, { motif: "Patient hors essai : cas rattaché par erreur." });
    await expect(detacherEig(ctx(registre), g!.id, { motif: "Encore" })).rejects.toThrow("déjà détaché");
    expect(await essaiDuCas(sql, c1)).toBeNull();
    await rattacherEig(ctx(registre), urgence!.id, { cas: "VIG 2027-0001" });
    await rattacherEig(ctx(registre), essai.id, { cas: "VIG 2027-0002" });
    expect((await registreEssais(sql, essais))!.map((e) => [e.numero, e.eig])).toEqual([
      ["BJ-EC-2027-0002", 1],
      ["BJ-EC-2027-0001", 1],
    ]);
    const vu = await essaiDeLaDemarche(sql, registre, await etatDemarche(sql, registre, essai.dossier));
    expect(vu!.fiche!.eig.map((x) => [x.cas, x.detache?.motif ?? null])).toEqual([
      ["VIG 2027-0002", null],
      ["VIG 2027-0001", "Patient hors essai : cas rattaché par erreur."],
    ]);
    // Le promoteur ne lit pas les cas de vigilance.
    expect((await essaiDeLaDemarche(sql, representant, await etatDemarche(sql, representant, essai.dossier)))!.fiche!.eig).toEqual([]);
    // Le rattachement ne s'efface pas, ne se refait pas.
    await expect(sql`delete from eig_essai where id = ${g!.id}`).rejects.toThrow();
    await expect(sql`update eig_essai set detache_le = null where id = ${g!.id}`).rejects.toThrow();
  });

  it("rapport final : l'essai se termine, s'archive et publie ses résultats ; il ne change plus", async () => {
    const { numero, dossierId } = await deposee(essais, "rapport_final_essai", { organisationId: promoteur }, {
      essai: essai.numero,
      fin: JOUR,
      resultats: "Mortalité réduite de 22 % par rapport au bras de référence ; tolérance comparable.",
    });
    // L'examen accepte le rapport : l'agent des essais tient l'étape.
    const d = await decisionDeLaDemarche(sql, essais, await etatDemarche(sql, essais, numero), JOUR);
    expect(d!.possible!.valeurs).toMatchObject({ essai: essai.id, termine_le: JOUR });
    await expect(delivrer(essais, numero, { termine_le: "2027-01-01" })).rejects.toThrow("La fin de l'essai ne peut pas précéder son autorisation");
    await delivrer(essais, numero);
    expect(await etape(dossierId)).toEqual({ etape_code: "archive", statut: "clos" });
    const [x] = await sql<{ statut: string; termine_le: string; archive_le: string }[]>`select statut, termine_le, archive_le from essai_clinique where id = ${essai.id}`;
    expect(x).toEqual({ statut: "termine", termine_le: JOUR, archive_le: JOUR });
    const pub = (await essaiPublic(sql, essai.numero))!;
    expect(pub).toMatchObject({ statut: "termine", termineLe: JOUR, resultats: expect.stringContaining("Mortalité réduite") });
    expect(pub.evenements.map((v) => v.nature)).toEqual(["autorisation", "modification", "suspension", "reprise", "rapport_final"]);

    // Terminé : plus de geste, plus de modification, plus de rattachement ; la base refuse aussi.
    expect((await essaiDeLaDemarche(sql, registre, await etatDemarche(sql, registre, essai.dossier)))!.gestes).toEqual([]);
    await expect(gesteEssai(ctx(registre), essai.id, "retirer", { le: JOUR, motif: "Trop tard" })).rejects.toThrow("ce geste ne s'y applique pas");
    await expect(sql`update essai_clinique set statut = 'en_cours' where id = ${essai.id}`).rejects.toThrow();
    await expect(sql`update essai_clinique set titre = 'Autre titre' where id = ${essai.id}`).rejects.toThrow();
    await expect(sql`delete from essai_clinique where id = ${essai.id}`).rejects.toThrow();
    await expect(sql`update evenement_essai set motif = 'x' where essai_id = ${essai.id}`).rejects.toThrow();
  });

  it("libération d'un lot : l'analyse demandée au laboratoire fait avancer le dossier ; certificat après analyse conforme", async () => {
    const { numero, dossierId } = await deposee(lots, "liberation_lot", { organisationId: fabricant, produitId: vaccin }, {
      lot: "YF-27-001",
      fabrication: "2027-01-05",
      peremption: "2029-01-04",
      doses: 50000,
    });
    // À la revue du protocole, le circuit n'attend pas encore l'analyse.
    expect(await lotDeLaDemarche(sql, lots, await etatDemarche(sql, lots, numero), JOUR)).toEqual({ analyses: [], demander: false, attendue: false });
    await jusquA(dossierId, lots, ["analyse_requise"]);
    expect(await lotDeLaDemarche(sql, lots, await etatDemarche(sql, lots, numero), JOUR)).toEqual({ analyses: [], demander: true, attendue: false });
    await expect(demanderAnalyseLot(ctx(labo), numero, { essais: "Identité", echantillons: "3" })).rejects.toThrow("Introuvable");
    await expect(demanderAnalyseLot(ctx(lots), numero, { essais: "Identité, activité", echantillons: "0" })).rejects.toThrow("Échantillons");
    const a = await demanderAnalyseLot(ctx(lots), numero, { essais: "Identité, activité, stérilité, endotoxines", echantillons: "3" });
    await expect(demanderAnalyseLot(ctx(lots), numero, { essais: "Identité", echantillons: "3" })).rejects.toThrow("déjà demandée");
    const l = (await lotDeLaDemarche(sql, lots, await etatDemarche(sql, lots, numero), JOUR))!;
    expect(l).toMatchObject({ demander: false, attendue: true, analyses: [{ numero: a, rendue: false, resultat: null }] });
    // Avant le résultat, aucune décision n'est possible : le dossier attend à l'étape « analyse ».
    expect((await decisionDeLaDemarche(sql, sig, await etatDemarche(sql, sig, numero), JOUR))!.possible).toBeNull();

    const idA = await idDe(a);
    await jusquA(idA, labo, ["recus"]);
    await inscrireResultat(ctx(labo), a, { resultat: "conforme", conclusion: "Activité et stérilité conformes aux spécifications." }, "analyse");
    expect(await etape(dossierId)).toMatchObject({ etape_code: "analyse" });
    await rendreResultat(ctx(labo), a, "certificat");
    expect(await etape(dossierId)).toMatchObject({ etape_code: "certificat" });

    const d = await decisionDeLaDemarche(sql, sig, await etatDemarche(sql, sig, numero), JOUR);
    expect(d!.analyses).toEqual([{ numero: a, resultat: "conforme", rendue: true }]);
    expect(d!.possible!.valeurs).toMatchObject({ lot: "YF-27-001", fabrique_le: "2027-01-05", perime_le: "2029-01-04", doses: "50000" });
    await expect(delivrer(sig, numero, { perime_le: JOUR })).rejects.toThrow("périmé à la date de libération");
    expect(await delivrer(sig, numero)).toEqual({ autorisation: "BJ-CL-2027-0001" });
    expect(await etape(dossierId)).toEqual({ etape_code: "libere", statut: "clos" });
    expect(await lotsLiberes(sql, lots)).toEqual([
      { certificat: "BJ-CL-2027-0001", produit: "Vaccin antiamaril Modèle", demandeur: "VMS", lot: "YF-27-001", doses: 50000, perimeLe: "2029-01-04", libereLe: JOUR, apresAnalyse: true, dossier: numero },
    ]);
    expect(await lotsLiberes(sql, essais)).toBeNull();
    await expect(sql`update lot_libere set perime_le = '2030-01-01'`).rejects.toThrow();
    await expect(sql`delete from lot_libere`).rejects.toThrow();
  });

  it("un lot analysé non conforme est refusé ; un lot déjà libéré ne se libère pas deux fois", async () => {
    const nc = await deposee(lots, "liberation_lot", { organisationId: fabricant, produitId: vaccin }, { lot: "YF-27-002", fabrication: "2027-01-20", peremption: "2029-02-01", doses: 50000 });
    await jusquA(nc.dossierId, lots, ["analyse_requise"]);
    const a = await demanderAnalyseLot(ctx(lots), nc.numero, { essais: "Activité", echantillons: "2" });
    await jusquA(await idDe(a), labo, ["recus"]);
    await inscrireResultat(ctx(labo), a, { resultat: "non_conforme", conclusion: "Activité inférieure à la limite." }, "analyse");
    await rendreResultat(ctx(labo), a, "certificat");
    expect(await etape(nc.dossierId)).toMatchObject({ etape_code: "refuse" });

    // Le même lot, déposé à nouveau sur protocole seul : déjà libéré.
    const bis = await deposee(lots, "liberation_lot", { organisationId: fabricant, produitId: vaccin }, { lot: " yf-27-001 ", fabrication: "2027-01-05", peremption: "2029-01-04", doses: 50000 });
    await jusquA(bis.dossierId, lots, ["protocole_conforme"]);
    await expect(delivrer(sig, bis.numero)).rejects.toThrow("Ce lot est déjà libéré (certificat BJ-CL-2027-0001)");
    const autre = await deposee(lots, "liberation_lot", { organisationId: fabricant, produitId: vaccin }, { lot: "YF-27-003", fabrication: "2027-02-01", peremption: "2029-03-01", doses: 20000 });
    await jusquA(autre.dossierId, lots, ["protocole_conforme"]);
    expect(await delivrer(sig, autre.numero)).toEqual({ autorisation: "BJ-CL-2027-0002" });
    const [x] = await sql<{ apres_analyse: boolean }[]>`select apres_analyse from lot_libere where certificat = 'BJ-CL-2027-0002'`;
    expect(x!.apres_analyse).toBe(false);
  });

  it("textes : publiés au répertoire, l'un abroge l'autre ; le public ne lit que la diffusion publique", async () => {
    async function texte(formulaire: Record<string, unknown>) {
      const o = await ouvrirDemarche(ctx(regl), { typeCode: "texte_reglementaire", formulaire });
      expect(o.mode).toBe("office");
      const id = await idDe(o.numero);
      await jusquA(id, regl, ["soumettre", "signer"]);
      return { numero: o.numero, dossierId: id };
    }
    const t1 = await texte({
      nature: "Décision",
      titre: "Décision fixant les pièces du dossier de libération des lots de vaccins",
      reference: "N° 2027-001/ABMed/DG",
      resume: "Liste des pièces exigées pour la libération d'un lot.",
    });
    const d1 = await decisionDeLaDemarche(sql, regl, await etatDemarche(sql, regl, t1.numero), JOUR);
    expect(d1!.possible!.valeurs).toMatchObject({ nature: "decision", reference: "N° 2027-001/ABMed/DG", signe_le: "", diffusion: "publique", abroge: "" });
    await expect(delivrer(regl, t1.numero)).rejects.toThrow("Date de signature");
    await expect(delivrer(regl, t1.numero, { signe_le: "2027-03-02" })).rejects.toThrow();
    expect(await delivrer(regl, t1.numero, { signe_le: "2027-02-25", domaine: "lr" })).toEqual({ autorisation: "N° 2027-001/ABMed/DG" });
    expect(await etape(t1.dossierId)).toEqual({ etape_code: "publie", statut: "clos" });

    // Une note interne : au répertoire des agents, pas au public.
    const t2 = await texte({ nature: "Procédure", titre: "Procédure interne de revue des protocoles résumés", reference: "PI-LR-01", resume: "Étapes de la revue, par l'agent des lots." });
    await delivrer(regl, t2.numero, { signe_le: "2027-02-26", diffusion: "interne" });

    // Une nouvelle décision abroge la première ; la même référence ne se publie pas deux fois.
    const t3 = await texte({ nature: "décision", titre: "Décision fixant les pièces du dossier de libération des lots (révisée)", reference: "N° 2027-014/ABMed/DG", resume: "Liste révisée des pièces." });
    const d3 = await decisionDeLaDemarche(sql, regl, await etatDemarche(sql, regl, t3.numero), JOUR);
    const [premier] = await sql<{ id: string }[]>`select id from texte_reglementaire where reference = 'N° 2027-001/ABMed/DG'`;
    expect(d3!.choix.textes.map((t) => t.code)).toContain(premier!.id);
    await expect(delivrer(regl, t3.numero, { signe_le: "2027-02-28", reference: "n° 2027-001/abmed/dg" })).rejects.toThrow("porte déjà cette référence");
    await delivrer(regl, t3.numero, { signe_le: "2027-02-28", abroge: premier!.id });
    const [ancien] = await sql<{ abroge_le: string; abroge_par: string }[]>`
      select t.abroge_le, p.reference as abroge_par from texte_reglementaire t join texte_reglementaire p on p.id = t.abroge_par_id where t.id = ${premier!.id}`;
    expect(ancien).toEqual({ abroge_le: JOUR, abroge_par: "N° 2027-014/ABMed/DG" });
    // Abrogé, il ne s'abroge plus.
    const d4 = await decisionDeLaDemarche(sql, regl, await etatDemarche(sql, regl, (await texte({ nature: "arrêté", titre: "Arrêté Modèle sans objet", reference: "A-1", resume: "Projet d'essai." })).numero), JOUR);
    expect(d4!.choix.textes.map((t) => t.code)).not.toContain(premier!.id);

    expect((await textesPublics(sql, { enVigueur: true })).map((t) => t.reference)).toEqual(["N° 2027-014/ABMed/DG"]);
    expect((await textesPublics(sql, {})).map((t) => [t.reference, t.abroge, t.abrogePar])).toEqual([
      ["N° 2027-014/ABMed/DG", "N° 2027-001/ABMed/DG", null],
      ["N° 2027-001/ABMed/DG", null, "N° 2027-014/ABMed/DG"],
    ]);
    expect(await textesPublics(sql, { q: "interne" })).toEqual([]);
    expect((await repertoireTextes(sql, regl))!.map((t) => [t.reference, t.diffusion])).toEqual([
      ["N° 2027-014/ABMed/DG", "publique"],
      ["PI-LR-01", "interne"],
      ["N° 2027-001/ABMed/DG", "publique"],
    ]);
    expect(await repertoireTextes(sql, lots)).toBeNull();
    await expect(sql`update texte_reglementaire set titre = 'Autre' where id = ${premier!.id}`).rejects.toThrow();
    await expect(sql`update texte_reglementaire set abroge_par_id = null where id = ${premier!.id}`).rejects.toThrow();
    await expect(sql`delete from texte_reglementaire`).rejects.toThrow();
  });

  it("le journal est intact et retrace chaque geste du registre", async () => {
    const ops = await sql<{ operation: string }[]>`select details->>'operation' as operation from evenement where action = 'essai' order by id`;
    expect(ops.map((x) => x.operation)).toEqual(["suspension", "reprise", "eig_rattache", "eig_detache", "eig_rattache", "eig_rattache"]);
    const decisions = await sql<{ n: number }[]>`select count(*)::int as n from evenement where action = 'demarche' and details->>'operation' = 'decision'`;
    expect(decisions[0]!.n).toBe(9);
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
