import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  chargerCompte,
  peutDesignerSignalement,
  peutEnregistrerSignalement,
  peutInstruireSignalement,
  peutLireSignalement,
  peutVoirSignalant,
  type Compte,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import { publierCircuit } from "@/modules/circuits/moteur";
import { PARAMETRE_EXEMPLE } from "@/modules/inspection/exemple";
import { programmerMission } from "@/modules/inspection/missions";
import type { Parametre } from "@/modules/inspection/regles";
import {
  choixInstruction,
  coterSignalement,
  deposerSignalementPublic,
  designerInstructeur,
  direRecevabilite,
  enregistrerSignalement,
  escaladerSignalements,
  ficheSignalement,
  listeSignalements,
  rattacherEtablissement,
  rattacherMission,
  signalementsAQualifier,
  SIGNALEMENTS_PAR_HEURE,
  suiviSignalement,
  transmettreResultats,
  type ContexteSignalements,
} from "@/modules/inspection/signalements";
import {
  echeanceSignalement,
  etatSignalement,
  numeroDeSaisie,
  schemaRecevabilite,
  schemaSignalementInterne,
  schemaSignalementPublic,
} from "@/modules/inspection/signalements-regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_MISSION_ESSAI } from "@/tests/donnees-essai";

// Signalements (migration 0021, IP-POS-0001) : règles pures, puis le parcours
// sur une base réelle — guichet public (numéro, code de suivi, limite par
// adresse), saisie interne, droits, désignation, recevabilité, cotation,
// mission rattachée, transmission à une direction, escalades de
// l'échéancier, immuabilité et journal.

const H = 3_600_000;

describe("règles des signalements", () => {
  it("états et échéances", () => {
    const base = { recevable: null, cote_le: null, transmis_le: null, recevabilite_avant: new Date(10 * H), transmission_avant: null };
    expect(etatSignalement(base)).toBe("a_qualifier");
    expect(etatSignalement({ ...base, recevable: false })).toBe("classe");
    expect(etatSignalement({ ...base, recevable: true })).toBe("a_coter");
    expect(etatSignalement({ ...base, recevable: true, cote_le: new Date() })).toBe("investigation");
    expect(etatSignalement({ ...base, recevable: true, cote_le: new Date(), transmis_le: new Date() })).toBe("transmis");
    expect(echeanceSignalement(base, new Date(0))).toEqual({ texte: "recevabilité : reste 10 h", niveau: "t-warn" });
    expect(echeanceSignalement(base, new Date(8 * H))).toEqual({ texte: "recevabilité : reste 2 h", niveau: "t-alerte" });
    expect(echeanceSignalement(base, new Date(13 * H))).toEqual({ texte: "recevabilité en retard de 3 h", niveau: "t-alerte" });
    const enquete = { ...base, recevable: true, cote_le: new Date(0), transmission_avant: new Date(72 * H) };
    expect(echeanceSignalement(enquete, new Date(0))).toEqual({ texte: "résultats à transmettre : reste 3 j", niveau: "t-cours" });
    expect(echeanceSignalement(enquete, new Date(H))).toEqual({ texte: "résultats à transmettre : reste 2 j 23 h", niveau: "t-cours" });
    expect(echeanceSignalement({ ...enquete, transmis_le: new Date() }, new Date(0))).toBeNull();
  });

  it("saisies : robot écarté, motif d'un refus, numéro saisi", () => {
    const s = { origine: "public", objet: "Vente de médicaments au marché", lieu: "Marché central", description: "Des comprimés vendus au détail sans boîte." };
    expect(schemaSignalementPublic.safeParse(s).success).toBe(true);
    expect(schemaSignalementPublic.safeParse({ ...s, site_web: "http://x" }).success).toBe(false);
    expect(schemaSignalementPublic.safeParse({ ...s, origine: "direction" }).success).toBe(false);
    expect(schemaSignalementPublic.safeParse({ ...s, description: "court" }).success).toBe(false);
    expect(schemaSignalementPublic.parse({ ...s, commune: " ", produit: "" })).toMatchObject({ commune: null, produit: null, faits_le: null, signalant_contact: null });
    expect(schemaSignalementInterne.safeParse({ ...s, origine: "direction", canal: "telephone", etablissement: "" }).success).toBe(true);
    expect(schemaRecevabilite.safeParse({ decision: "non_recevable", motif: "" }).success).toBe(false);
    expect(schemaRecevabilite.safeParse({ decision: "recevable", motif: "" }).success).toBe(true);
    expect([numeroDeSaisie("2026-031"), numeroDeSaisie("sig 2026-031"), numeroDeSaisie("SIG-2026-0042"), numeroDeSaisie("31")]).toEqual([
      "SIG 2026-031",
      "SIG 2026-031",
      "SIG 2026-0042",
      null,
    ]);
  });
});

describe.skipIf(!ESSAI_PG_URL)("signalements (base réelle)", () => {
  const JOUR = "2026-12-09";
  const FUSEAU = "Africa/Porto-Novo";
  const P: Parametre = structuredClone(PARAMETRE_EXEMPLE);
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  let etab = "";
  let dh = "";
  const ctx = (k: string): ContexteSignalements => ({ sql, compte: c[k]!, jour: JOUR, fuseau: FUSEAU, adresseIp: "192.0.2.61" });
  const notifs = async (k: string) =>
    (await sql<{ titre: string; lien: string | null }[]>`select titre, lien from notification where compte_id = ${id[k]!} order by cree_le, titre`).map((x) => [x.titre, x.lien]);
  const brut = (x: object = {}) => ({
    origine: "public",
    objet: "Médicaments vendus au marché sans autorisation",
    lieu: "Marché Fictif de Dantokpa",
    commune: "Cotonou",
    produit: "Antipaludiques en vrac",
    faits_le: "2026-12-08",
    description: "Des comprimés sont vendus au détail, sans boîte ni notice, à l'entrée du marché.",
    signalant_nom: "Signalant Fictif",
    signalant_contact: "+229 00 00 00 00",
    ...x,
  });

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_inspection_signalements");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('inspecteur', 'Inspecteur', 'agent', 'agents'), ('directeur_inspection', 'Directeur de l''inspection', 'agent', 'agents'),
        ('lecteur', 'Lecteur de l''inspection', 'agent', 'agents'), ('homologation', 'Agent de l''homologation', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.inspecteur!}, 'inspection.programmer'), (${r.inspecteur!}, 'inspection.inspecter'), (${r.inspecteur!}, 'inspection.signalements'),
      (${r.directeur_inspection!}, 'inspection.valider'), (${r.lecteur!}, 'inspection.lire'), (${r.homologation!}, 'dossiers.ouvrir')`;
    const [d] = await sql<{ id: string }[]>`insert into direction (code, libelle) values ('dh', 'Direction de l''homologation') returning id`;
    dh = d!.id;
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'koffi@essai.invalid', 'Dossou', 'Koffi'), ('agents', 'awa@essai.invalid', 'Tossou', 'Awa'),
        ('agents', 'herve@essai.invalid', 'Agossou', 'Hervé'), ('agents', 'zoe@essai.invalid', 'Adjovi', 'Zoé'),
        ('agents', 'paul@essai.invalid', 'Zinsou', 'Paul')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    await sql`insert into affectation (compte_id, role_id, direction_id, debut) values
      (${id.koffi!}, ${r.inspecteur!}, null, '2026-01-01'), (${id.awa!}, ${r.inspecteur!}, null, '2026-01-01'),
      (${id.herve!}, ${r.directeur_inspection!}, null, '2026-01-01'), (${id.zoe!}, ${r.lecteur!}, null, '2026-01-01'),
      (${id.paul!}, ${r.homologation!}, ${dh}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;
    const [e] = await sql<{ id: string }[]>`
      insert into etablissement (nom, categorie, commune, niveau_risque) values ('Grossiste Fictif du Sud', 'GROSSISTE', 'Cotonou', 'moyen') returning id`;
    etab = e!.id;
    await publierCircuit(sql, { code: "inspection", fonction: "ri", libelle: "Mission d'inspection", definition: CIRCUIT_MISSION_ESSAI, compteId: null });
    await sql`insert into parametre_inspection (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(P)}, now())`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("les droits : l'inspection voit ; les instructeurs et le directeur lisent le signalant ; le directeur désigne", () => {
    expect([peutEnregistrerSignalement(c.zoe!), peutEnregistrerSignalement(c.paul!)]).toEqual([true, false]);
    expect([peutVoirSignalant(c.koffi!), peutVoirSignalant(c.herve!), peutVoirSignalant(c.zoe!)]).toEqual([true, true, false]);
    expect([peutDesignerSignalement(c.herve!), peutDesignerSignalement(c.koffi!)]).toEqual([true, false]);
    expect([peutInstruireSignalement(c.koffi!, null), peutInstruireSignalement(c.koffi!, id.awa!), peutInstruireSignalement(c.herve!, id.awa!), peutInstruireSignalement(c.zoe!, null)]).toEqual([
      true,
      false,
      true,
      false,
    ]);
    expect([peutLireSignalement(c.paul!, false), peutLireSignalement(c.paul!, true)]).toEqual([false, true]);
  });

  let public1 = { numero: "", code: "" };

  it("le formulaire public : numéro, code de suivi, direction et instructeurs prévenus, journal sans coordonnées", async () => {
    public1 = await deposerSignalementPublic(sql, brut(), { jour: JOUR, adresseIp: "192.0.2.10" });
    expect(public1.numero).toBe("SIG 2026-001");
    expect(public1.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const [s] = await sql<{ canal: string; saisi_par: string | null; code: Buffer; heures: number }[]>`
      select canal, saisi_par, code_suivi as code, (extract(epoch from recevabilite_avant - recu_le) / 3600)::int as heures from signalement where numero = 'SIG 2026-001'`;
    expect(s).toMatchObject({ canal: "formulaire", saisi_par: null, heures: 24 });
    expect(s!.code.toString("hex")).not.toContain(public1.code);
    for (const k of ["herve", "koffi", "awa"]) {
      expect(await notifs(k)).toEqual([["Nouveau signalement SIG 2026-001 : recevabilité à dire sous 24 h", "/inspection/signalements/2026-001"]]);
    }
    expect(await notifs("zoe")).toEqual([]);
    const [ev] = await sql<{ compte_id: string | null; adresse_ip: string; details: Record<string, unknown> }[]>`
      select compte_id, host(adresse_ip) as adresse_ip, details from evenement where entite = 'signalement' and entite_id = 'SIG 2026-001'`;
    expect(ev).toMatchObject({ compte_id: null, adresse_ip: "192.0.2.10", details: { operation: "recu", canal: "formulaire", origine: "public" } });
    expect(JSON.stringify(ev!.details)).not.toMatch(/Fictif|229|comprimés/);
  });

  it("refuse un robot, des faits dans le futur, et trop d'envois depuis une même adresse", async () => {
    await expect(deposerSignalementPublic(sql, brut({ site_web: "spam" }), { jour: JOUR, adresseIp: "192.0.2.11" })).rejects.toBeInstanceOf(ErreurMetier);
    await expect(deposerSignalementPublic(sql, brut({ faits_le: "2026-12-10" }), { jour: JOUR, adresseIp: "192.0.2.11" })).rejects.toThrow(/futur/);
    for (let i = 1; i < SIGNALEMENTS_PAR_HEURE; i++) await deposerSignalementPublic(sql, brut(), { jour: JOUR, adresseIp: "192.0.2.10" });
    await expect(deposerSignalementPublic(sql, brut(), { jour: JOUR, adresseIp: "192.0.2.10" })).rejects.toThrow(/dans une heure/);
    expect((await deposerSignalementPublic(sql, brut(), { jour: JOUR, adresseIp: "192.0.2.12" })).numero).toBe(`SIG 2026-00${SIGNALEMENTS_PAR_HEURE + 1}`);
  });

  it("le suivi du signalant : l'état en clair avec le bon code, rien sinon", async () => {
    expect(await suiviSignalement(sql, "2026-001", public1.code.toLowerCase().replace(/-/g, ""))).toMatchObject({ numero: "SIG 2026-001", etat: "a_qualifier" });
    expect(await suiviSignalement(sql, "SIG 2026-001", "ABCD-EFGH-JKMN")).toBeNull();
    expect(await suiviSignalement(sql, "SIG 2026-002", public1.code)).toBeNull();
    expect(await suiviSignalement(sql, "n'importe quoi", public1.code)).toBeNull();
  });

  let interne = "";

  it("la saisie interne : un agent enregistre un signalement reçu par téléphone, sans se prévenir lui-même", async () => {
    const avant = (await notifs("koffi")).length;
    await expect(enregistrerSignalement(ctx("paul"), brut({ origine: "direction", canal: "telephone" }))).rejects.toBeInstanceOf(Introuvable);
    await expect(enregistrerSignalement(ctx("koffi"), brut({ origine: "direction", canal: "formulaire" }))).rejects.toBeInstanceOf(ErreurMetier);
    interne = (await enregistrerSignalement(ctx("koffi"), brut({ origine: "direction", canal: "telephone", etablissement: etab, objet: "Stockage à même le sol" }))).numero;
    expect(interne).toBe(`SIG 2026-00${SIGNALEMENTS_PAR_HEURE + 2}`);
    expect((await notifs("koffi")).length).toBe(avant);
    expect((await notifs("awa")).at(-1)).toEqual([`Nouveau signalement ${interne} : recevabilité à dire sous 24 h`, `/inspection/signalements/${interne.slice(4)}`]);
    const [s] = await sql<{ saisi_par: string; code_suivi: Buffer | null; etablissement_id: string }[]>`select saisi_par, code_suivi, etablissement_id from signalement where numero = ${interne}`;
    expect(s).toEqual({ saisi_par: id.koffi, code_suivi: null, etablissement_id: etab });
    expect(await suiviSignalement(sql, interne, public1.code)).toBeNull();
  });

  it("la liste et la fiche : l'inspection lit, le signalant n'est montré qu'aux instructeurs ; ailleurs, rien", async () => {
    const l = await listeSignalements(sql, c.zoe!);
    expect(l.length).toBe(SIGNALEMENTS_PAR_HEURE + 2);
    expect(l.find((x) => x.numero === interne)).toMatchObject({ vise: "Grossiste Fictif du Sud", etat: "a_qualifier", canal: "telephone" });
    expect(l.find((x) => x.numero === "SIG 2026-001")).toMatchObject({ vise: "Marché Fictif de Dantokpa, Cotonou", slug: "2026-001" });
    expect((await ficheSignalement(sql, c.zoe!, "2026-001")).signalant).toBeNull();
    expect((await ficheSignalement(sql, c.koffi!, "2026-001")).signalant).toEqual({ nom: "Signalant Fictif", contact: "+229 00 00 00 00" });
    await expect(listeSignalements(sql, c.paul!)).rejects.toBeInstanceOf(Introuvable);
    await expect(ficheSignalement(sql, c.paul!, "2026-001")).rejects.toBeInstanceOf(Introuvable);
    await expect(ficheSignalement(sql, c.koffi!, "2026-999")).rejects.toBeInstanceOf(Introuvable);
    expect(await signalementsAQualifier(sql)).toBe(SIGNALEMENTS_PAR_HEURE + 2);
  });

  it("désignation : le directeur confie le signalement ; l'autre instructeur ne peut plus agir", async () => {
    await expect(designerInstructeur(ctx("koffi"), "2026-001", { inspecteur: id.awa })).rejects.toBeInstanceOf(Introuvable);
    await expect(designerInstructeur(ctx("herve"), "2026-001", { inspecteur: id.zoe })).rejects.toThrow(/droit d'instruire/);
    await designerInstructeur(ctx("herve"), "2026-001", { inspecteur: id.awa });
    expect((await notifs("awa")).at(-1)).toEqual(["Signalement SIG 2026-001 confié par Hervé Agossou", "/inspection/signalements/2026-001"]);
    await expect(direRecevabilite(ctx("koffi"), "2026-001", { decision: "recevable" })).rejects.toThrow(/inspecteur désigné/);
    const choix = await choixInstruction(sql, { etablissementId: null, recuLe: new Date(`${JOUR}T12:00:00Z`) }, JOUR);
    expect(choix.instructeurs.map((x) => x.nom)).toEqual(["Koffi Dossou", "Awa Tossou"]);
    expect(choix.directions.map((x) => x.libelle)).toEqual(["Direction de l'homologation"]);
  });

  it("recevabilité, établissement, cotation, mission et transmission à une direction", async () => {
    await expect(coterSignalement(ctx("awa"), "2026-001", { risque: "eleve", qualification: "Vente illicite." })).rejects.toThrow(/recevable/);
    await expect(direRecevabilite(ctx("awa"), "2026-001", { decision: "non_recevable", motif: "" })).rejects.toThrow(/se motive/);
    await direRecevabilite(ctx("awa"), "2026-001", { decision: "recevable" });
    await expect(direRecevabilite(ctx("awa"), "2026-001", { decision: "recevable" })).rejects.toThrow(/déjà dite/);
    await coterSignalement(ctx("awa"), "2026-001", { risque: "eleve", qualification: "Vente illicite au détail, risque de produits falsifiés." });
    await expect(coterSignalement(ctx("awa"), "2026-001", { risque: "faible", qualification: "Autre." })).rejects.toThrow(/déjà coté/);
    const [h] = await sql<{ heures: number }[]>`select (extract(epoch from transmission_avant - cote_le) / 3600)::int as heures from signalement where numero = 'SIG 2026-001'`;
    expect(h!.heures).toBe(72);
    await expect(rattacherMission(ctx("awa"), "2026-001", { mission: "MIS 2026-T4-01" })).rejects.toThrow(/établissement visé/);
    await rattacherEtablissement(ctx("awa"), "2026-001", { etablissement: etab });
    await expect(rattacherEtablissement(ctx("awa"), "2026-001", { etablissement: etab })).rejects.toThrow(/déjà rattaché/);
    const m = await programmerMission(sql, { compteId: id.koffi!, adresseIp: null }, { etablissements: [etab], type: "ROUTINE", equipe: [id.koffi!, id.awa!], debut: "2026-12-14", fin: "2026-12-14", soumettre: true }, JOUR);
    const choix = await choixInstruction(sql, { etablissementId: etab, recuLe: new Date(`${JOUR}T12:00:00Z`) }, JOUR);
    expect(choix.missions.map((x) => x.reference)).toEqual([m.reference]);
    await expect(rattacherMission(ctx("awa"), "2026-001", { mission: "MIS 2099-T1-01" })).rejects.toThrow(/mission en cours/);
    await rattacherMission(ctx("awa"), "2026-001", { mission: m.reference });
    await expect(transmettreResultats(ctx("awa"), "2026-001", { direction: dh, resultats: "" })).rejects.toBeInstanceOf(ErreurMetier);
    await transmettreResultats(ctx("awa"), "2026-001", { direction: dh, resultats: "Vente illicite confirmée ; lots saisis ; produits à retirer du registre." });
    expect((await notifs("paul")).at(-1)).toEqual(["Résultats du signalement SIG 2026-001 transmis par l'inspection", "/inspection/signalements/2026-001"]);
    await expect(transmettreResultats(ctx("awa"), "2026-001", { direction: dh, resultats: "Encore." })).rejects.toThrow(/déjà transmis/);
    // La direction destinataire lit désormais la fiche, sans les coordonnées du signalant.
    const f = await ficheSignalement(sql, c.paul!, "2026-001");
    expect(f).toMatchObject({ etat: "transmis", risque: "eleve", signalant: null, mission: { reference: m.reference }, transmission: { direction: "Direction de l'homologation" } });
    expect(f.historique.map((x) => x.operation)).toEqual(["recu", "designation", "recevabilite", "cotation", "etablissement", "mission", "transmission"]);
    expect(await suiviSignalement(sql, "2026-001", public1.code)).toMatchObject({ etat: "transmis" });
    await expect(designerInstructeur(ctx("herve"), "2026-001", { inspecteur: id.koffi })).rejects.toThrow(/classé ou transmis/);
  });

  it("non recevable : motivé, classé ; le directeur ne prend pas l'instruction, l'instructeur non désigné si", async () => {
    await direRecevabilite(ctx("herve"), "2026-002", { decision: "non_recevable", motif: "Doublon du signalement SIG 2026-001." });
    const [a] = await sql<{ designe_id: string | null; recevable: boolean }[]>`select designe_id, recevable from signalement where numero = 'SIG 2026-002'`;
    expect(a).toEqual({ designe_id: null, recevable: false });
    await expect(coterSignalement(ctx("herve"), "2026-002", { risque: "faible", qualification: "x x x" })).rejects.toThrow(/n'est pas recevable/);
    await direRecevabilite(ctx("koffi"), "2026-003", { decision: "recevable" });
    const [b] = await sql<{ designe_id: string | null }[]>`select designe_id from signalement where numero = 'SIG 2026-003'`;
    expect(b!.designe_id).toBe(id.koffi);
    await expect(coterSignalement(ctx("awa"), "2026-003", { risque: "faible", qualification: "Sans gravité." })).rejects.toThrow(/inspecteur désigné/);
  });

  it("l'échéancier prévient la direction d'un délai dépassé, une fois", async () => {
    await sql`
      insert into signalement (numero, recu_le, canal, origine, objet, description, lieu, saisi_par, recevabilite_avant)
      values ('SIG 2026-900', now() - interval '30 hours', 'courrier', 'autre', 'Délai dépassé', 'Un signalement resté sans réponse.', 'Lieu fictif',
              ${id.koffi!}, now() - interval '6 hours'),
             ('SIG 2026-901', now() - interval '90 hours', 'courrier', 'autre', 'Transmission en retard', 'Un signalement coté mais non transmis.', 'Lieu fictif',
              ${id.koffi!}, now() - interval '70 hours')`;
    await sql`update signalement set recevable = true, recevabilite_le = now() - interval '85 hours', recevabilite_par = ${id.koffi!} where numero = 'SIG 2026-901'`;
    await sql`
      update signalement set risque = 'moyen', qualification = 'Coté', cote_le = now() - interval '80 hours', cote_par = ${id.koffi!},
             transmission_avant = now() - interval '8 hours', designe_id = ${id.awa!}, designe_le = now(), designe_par = ${id.herve!}
      where numero = 'SIG 2026-901'`;
    const enRetard = await sql<{ numero: string }[]>`select numero from signalement where recevable is null and recevabilite_avant < now()`;
    expect(await escaladerSignalements(sql, JOUR)).toBe(enRetard.length + 1);
    expect(await escaladerSignalements(sql, JOUR)).toBe(0);
    const titres = (await notifs("herve")).map((x) => x[0]);
    expect(titres).toContain("Signalement SIG 2026-900 : délai de recevabilité dépassé");
    expect(titres).toContain("Signalement SIG 2026-901 : résultats non transmis dans le délai");
    expect((await notifs("awa")).map((x) => x[0])).toContain("Signalement SIG 2026-901 : résultats non transmis dans le délai");
    const [ev] = await sql<{ details: { operation: string } }[]>`select details from evenement where action = 'escalade' and entite_id = 'SIG 2026-900'`;
    expect(ev!.details.operation).toBe("escalade_recevabilite");
  });

  it("immuabilité : la réception ne change pas, chaque geste s'inscrit une fois, rien ne s'efface", async () => {
    await expect(sql`update signalement set objet = 'Autre objet' where numero = 'SIG 2026-001'`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`update signalement set recevable = false, motif_recevabilite = 'Revu' where numero = 'SIG 2026-001'`).rejects.toThrow(/déjà inscrite/);
    await expect(sql`update signalement set risque = 'faible' where numero = 'SIG 2026-001'`).rejects.toThrow(/déjà inscrite/);
    await expect(sql`update signalement set resultats = 'Autres' where numero = 'SIG 2026-001'`).rejects.toThrow(/déjà transmis/);
    await expect(sql`update signalement set etablissement_id = null where numero = 'SIG 2026-001'`).rejects.toThrow(/déjà rattaché/);
    await expect(sql`update signalement set escalade_recevabilite_le = now() where numero = 'SIG 2026-900'`).rejects.toThrow(/déjà inscrite/);
    await expect(sql`delete from signalement where numero = 'SIG 2026-002'`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`truncate signalement cascade`).rejects.toThrow(/ne s'effacent pas/);
    await expect(
      sql`insert into signalement (numero, canal, origine, objet, description, lieu, saisi_par, recevabilite_avant, recevable, recevabilite_le, recevabilite_par)
          values ('SIG 2026-950', 'courrier', 'autre', 'Né décidé', 'Un signalement né recevable.', 'Lieu', ${id.koffi!}, now() + interval '1 hour', true, now(), ${id.koffi!})`,
    ).rejects.toThrow(/naît reçu/);
    await expect(
      sql`insert into signalement (numero, canal, origine, objet, description, lieu, recevabilite_avant)
          values ('SIG 2026-951', 'courrier', 'autre', 'Sans auteur', 'Un signalement interne sans auteur.', 'Lieu', now() + interval '1 hour')`,
    ).rejects.toThrow(/check/);
  });

  it("le journal reste intègre", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
