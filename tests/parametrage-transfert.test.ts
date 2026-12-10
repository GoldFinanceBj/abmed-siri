import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { TOUS_LES_DROITS } from "@/lib/droits";
import { ErreurMetier } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import type { Definition } from "@/modules/circuits/definition";
import { publierCircuit } from "@/modules/circuits/moteur";
import { PARAMETRE_EXEMPLE as HOMOLOGATION_EXEMPLE } from "@/modules/homologation/exemple";
import { PARAMETRE_EXEMPLE } from "@/modules/inspection/exemple";
import { PARAMETRE_EXEMPLE as VIGILANCE_EXEMPLE } from "@/modules/vigilance/regles";
import { ouvrirBrouillon as ouvrirBrouillonInspection } from "@/modules/inspection/parametrage";
import type { Parametre } from "@/modules/inspection/regles";
import { ouvrirBrouillon } from "@/modules/parametrage/circuits";
import { MODELE_VIERGE } from "@/modules/parametrage/modeles";
import { exporterParametrage, importerParametrage, lireFichier, type Bilan, type Fichier } from "@/modules/parametrage/transfert";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_ESSAI } from "@/tests/donnees-essai";

// Export et import du paramétrage entre deux bases : l'aperçu n'écrit rien,
// l'import ajoute et met à jour sans rien retirer, chaque élément passe les
// contrôles de son écran, le journal reste intact, et chacun n'importe que ce
// qu'il peut paramétrer.

const JOUR = "2027-01-05";
const IP = "192.0.2.10";

async function administrateur(sql: Sql, courriel: string): Promise<Compte> {
  const [c] = await sql<{ id: string }[]>`insert into compte (espace, courriel, nom, prenom) values ('agents', ${courriel}, 'Essai', 'Ada') returning id`;
  const [r] = await sql<{ id: string }[]>`
    insert into role (code, libelle, profil, espace) values ('administrateur', 'Administrateur', 'administration', 'agents')
    on conflict (code) do update set code = excluded.code returning id`;
  for (const d of TOUS_LES_DROITS) await sql`insert into role_droit (role_id, droit) values (${r!.id}, ${d}) on conflict do nothing`;
  await sql`insert into affectation (compte_id, role_id, debut) values (${c!.id}, ${r!.id}, '2026-01-01')`;
  return (await chargerCompte(sql, "bj", c!.id, JOUR))!;
}

const qui = (c: Compte) => ({ compteId: c.id, adresseIp: IP });
const compte = (b: Bilan, section: string, etat: string) =>
  b.sections.find((s) => s.section === section)!.lignes.filter((l) => l.etat === etat).length;
const ligneDe = (b: Bilan, section: string, cle: string) => b.sections.find((s) => s.section === section)!.lignes.find((l) => l.cle === cle)!;

describe.skipIf(!ESSAI_PG_URL)("export et import du paramétrage (base réelle)", () => {
  let a: Sql;
  let b: Sql;
  let adminA: Compte;
  let adminB: Compte;
  let modeleur: Compte;
  let texte = "";

  const AVEC_DOCUMENT: Definition = {
    ...CIRCUIT_ESSAI,
    transitions: CIRCUIT_ESSAI.transitions.map((t) => (t.action === "accorder" ? { ...t, documents: ["lettre_essai"] } : t)),
  };

  beforeAll(async () => {
    [a, b] = await Promise.all([baseEssai("siri_essai_transfert_a"), baseEssai("siri_essai_transfert_b")]);
    adminA = await administrateur(a, "admin@a.invalid");
    adminB = await administrateur(b, "admin@b.invalid");

    const [d] = await a<{ id: string }[]>`insert into direction (code, libelle) values ('dg', 'Direction générale') returning id`;
    const [p] = await a<{ id: string }[]>`insert into direction (code, libelle, parent_id) values ('dpm', 'Direction de la pharmacie', ${d!.id}) returning id`;
    await a`insert into direction (code, libelle, parent_id) values ('sec-dpm', 'Secrétariat', ${p!.id})`;
    const roles = await a<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('evaluateur', 'Évaluateur', 'agent', 'agents'), ('chef_service', 'Chef de service', 'agent', 'agents'),
        ('signataire', 'Directeur général', 'signataire', 'agents'), ('redacteur', 'Rédacteur des modèles', 'agent', 'agents'),
        ('demandeur', 'Demandeur', 'usager_pro', 'usagers')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await a`insert into role_droit (role_id, droit) values (${r.evaluateur!}, 'referentiels.lire'), (${r.redacteur!}, 'parametrage.modeles')`;
    const [m] = await a<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('agents', 'modeles@a.invalid', 'Rédactrice', 'Rita') returning id`;
    await a`insert into affectation (compte_id, role_id, debut) values (${m!.id}, ${r.redacteur!}, '2026-01-01')`;
    modeleur = (await chargerCompte(a, "bj", m!.id, JOUR))!;

    const [md] = await a<{ id: string }[]>`
      insert into modele_document (code, libelle, fonction, visibilite) values ('lettre_essai', 'Lettre d''essai', 'rs', 'dossier') returning id`;
    await a`insert into modele_version (modele_id, numero, gabarit) values (${md!.id}, 1, ${MODELE_VIERGE})`;
    await publierCircuit(a, { code: "essai", fonction: "rs", libelle: "Circuit d'essai", definition: CIRCUIT_ESSAI, compteId: null });
    await publierCircuit(a, { code: "essai_doc", fonction: "rs", libelle: "Circuit avec lettre", definition: AVEC_DOCUMENT, compteId: null });
    await a`insert into calendrier_ferie (jour, libelle) values ('2027-08-01', 'Fête de l''indépendance')`;
    await a`insert into nomenclature (liste, code, libelle, ordre) values ('forme', 'LYOPHILISAT', 'Lyophilisat', 150)`;
    // Réglages d'inspection en vigueur, sans circuit (simple avertissement).
    const reglages: Parametre = { ...PARAMETRE_EXEMPLE, circuit: null };
    await a`insert into parametre_inspection (numero, statut, contenu, publiee_le) values (1, 'publiee', ${a.json(reglages)}, now())`;
    // Réglages de l'homologation : l'AMM suit le circuit d'essai, que l'import apporte avant eux.
    const homologation = { ...HOMOLOGATION_EXEMPLE, types: HOMOLOGATION_EXEMPLE.types.map((t) => (t.code === "amm" ? { ...t, circuit: "essai" } : t)) };
    await a`insert into parametre_homologation (numero, statut, contenu, publiee_le) values (1, 'publiee', ${a.json(homologation)}, now())`;
    await a`insert into parametre_vigilance (numero, statut, contenu, publiee_le) values (1, 'publiee', ${a.json(VIGILANCE_EXEMPLE)}, now())`;
  });

  afterAll(async () => {
    await Promise.all([a?.end(), b?.end()]);
  });

  it("exporte les neuf sections dans un fichier vérifiable, journalisé", async () => {
    const e = await exporterParametrage(a, adminA, qui(adminA), JOUR);
    texte = e.texte;
    expect(e.nom).toBe(`parametrage-siri-bj-${JOUR}.json`);
    expect(e.sections).toEqual(["listes", "jours_feries", "directions", "roles", "modeles", "circuits", "inspection", "homologation", "vigilance", "demarches"]);
    const { fichier, conforme } = lireFichier(e.texte);
    expect(conforme).toBe(true);
    expect(fichier.contenu.circuits!.map((c) => c.code)).toEqual(["essai", "essai_doc"]);
    expect(fichier.contenu.roles!.find((r) => r.code === "redacteur")!.droits).toEqual(["parametrage.modeles"]);
    expect(fichier.contenu.directions!.find((d) => d.code === "sec-dpm")!.parent).toBe("dpm");
    expect(fichier.contenu.inspection!.map((i) => i.version)).toEqual([1]);
    expect(fichier.contenu.homologation!.map((i) => i.version)).toEqual([1]);
    expect(fichier.contenu.vigilance!.map((i) => i.version)).toEqual([1]);
    expect(JSON.stringify(fichier)).not.toMatch(/@a\.invalid/);
    const [j] = await a<{ details: { empreinte: string } }[]>`select details from evenement where action = 'export' and entite = 'parametrage'`;
    expect(j!.details.empreinte).toBe(e.empreinte);
  });

  it("n'exporte que ce que le compte paramètre", async () => {
    const e = await exporterParametrage(a, modeleur, qui(modeleur), JOUR);
    expect(e.sections).toEqual(["modeles"]);
    expect(Object.keys(lireFichier(e.texte).fichier.contenu)).toEqual(["modeles"]);
  });

  it("refuse un fichier qui n'est pas un export", () => {
    expect(() => lireFichier("pas du JSON")).toThrow(ErreurMetier);
    expect(() => lireFichier(JSON.stringify({ format: "autre" }))).toThrow(/siri-parametrage\/1/);
  });

  it("aperçu : montre tout ce qui serait fait, sans rien écrire", async () => {
    const avant = (await b<{ n: number }[]>`select count(*)::int as n from evenement`)[0]!.n;
    const bilan = await importerParametrage(b, adminB, qui(adminB), JOUR, texte, null, false);
    expect(bilan.applique).toBe(false);
    expect(bilan.bloquant).toBeNull();
    expect(compte(bilan, "listes", "nouveau")).toBe(1);
    expect(compte(bilan, "jours_feries", "nouveau")).toBe(1);
    expect(compte(bilan, "directions", "nouveau")).toBe(3);
    expect(compte(bilan, "roles", "nouveau")).toBe(5);
    expect(ligneDe(bilan, "roles", "administrateur").etat).toBe("identique");
    expect(compte(bilan, "modeles", "nouveau")).toBe(1);
    // Les circuits citent des rôles et un modèle que l'import ajoute : l'aperçu en tient compte.
    expect(compte(bilan, "circuits", "nouveau")).toBe(2);
    expect(compte(bilan, "inspection", "nouveau")).toBe(1);
    expect(ligneDe(bilan, "inspection", "reglages").notes).toEqual(expect.arrayContaining([expect.stringMatching(/Aucun circuit des missions/)]));
    // Le circuit de l'AMM vient du même fichier : l'aperçu le connaît déjà.
    expect(compte(bilan, "homologation", "nouveau")).toBe(1);
    expect(ligneDe(bilan, "homologation", "reglages").notes).not.toEqual(expect.arrayContaining([expect.stringMatching(/Autorisation de mise sur le marché.*inconnu/)]));
    expect(compte(bilan, "vigilance", "nouveau")).toBe(1);
    const roles = (await b<{ n: number }[]>`select count(*)::int as n from role`)[0]!.n;
    const apres = (await b<{ n: number }[]>`select count(*)::int as n from evenement`)[0]!.n;
    expect(roles).toBe(1);
    expect(apres).toBe(avant);
  });

  it("importe, publie les circuits, journalise ; le journal reste intact", async () => {
    const bilan = await importerParametrage(b, adminB, qui(adminB), JOUR, texte, null, true);
    expect(bilan.applique).toBe(true);
    const [c] = await b<{ statut: string; numero: number; publiee_par: string }[]>`
      select v.statut, v.numero, v.publiee_par from circuit c join circuit_version v on v.circuit_id = c.id where c.code = 'essai_doc'`;
    expect(c).toMatchObject({ statut: "publiee", numero: 1, publiee_par: adminB.id });
    const [dir] = await b<{ parent: string }[]>`
      select p.code as parent from direction d join direction p on p.id = d.parent_id where d.code = 'sec-dpm'`;
    expect(dir!.parent).toBe("dpm");
    const droits = await b<{ droit: string }[]>`select d.droit from role_droit d join role r on r.id = d.role_id where r.code = 'redacteur'`;
    expect(droits.map((x) => x.droit)).toEqual(["parametrage.modeles"]);
    const reglages = await b<{ numero: number; statut: string; publiee_par: string }[]>`select numero, statut, publiee_par from parametre_inspection`;
    expect(reglages).toEqual([{ numero: 1, statut: "publiee", publiee_par: adminB.id }]);
    const [resume] = await b<{ details: { fichier: { conforme: boolean }; sections: { section: string; nouveaux: number }[] } }[]>`
      select details from evenement where entite = 'import'`;
    expect(resume!.details.fichier.conforme).toBe(true);
    expect(resume!.details.sections.find((s) => s.section === "roles")!.nouveaux).toBe(5);
    const n = (await b<{ n: number }[]>`select count(*)::int as n from evenement where details->>'import' is not null`)[0]!.n;
    expect(n).toBeGreaterThan(10);
    expect(await verifierJournal(b)).toEqual([]);
  });

  it("un second import du même fichier ne change rien", async () => {
    const bilan = await importerParametrage(b, adminB, qui(adminB), JOUR, texte, null, false);
    expect(bilan.sections.flatMap((s) => s.lignes.filter((l) => l.etat !== "identique"))).toEqual([]);
    await expect(importerParametrage(b, adminB, qui(adminB), JOUR, texte, null, true)).rejects.toThrow(/Rien à importer/);
  });

  it("met à jour ce qui diffère, sans rien retirer ; un fichier retouché est signalé", async () => {
    const f = lireFichier(texte).fichier;
    const c = structuredClone(f.contenu);
    const ev = c.roles!.find((r) => r.code === "evaluateur")!;
    ev.libelle = "Évaluateur des dossiers";
    ev.droits = ["dossiers.lire_tous", "referentiels.lire"];
    c.roles!.find((r) => r.code === "chef_service")!.actif = false;
    c.modeles![0]!.gabarit = `${MODELE_VIERGE}<p>Version révisée.</p>\n`;
    const essai = c.circuits!.find((x) => x.code === "essai")!;
    const def = structuredClone(essai.definition) as Definition;
    def.etapes[0]!.delai = { jours: 7, unite: "ouvres" };
    essai.definition = def;
    c.directions!.find((d) => d.code === "sec-dpm")!.parent = "dg";
    const ins = structuredClone(c.inspection![0]!.contenu) as Parametre;
    ins.seuils[0]!.majeurs = 4;
    c.inspection![0]!.contenu = ins;
    const retouche = JSON.stringify({ ...f, contenu: c } satisfies Fichier);

    const bilan = await importerParametrage(b, adminB, qui(adminB), JOUR, retouche, null, true);
    expect(bilan.fichier.conforme).toBe(false);
    expect(ligneDe(bilan, "roles", "evaluateur").details).toEqual(
      expect.arrayContaining(["nom : « Évaluateur » → « Évaluateur des dossiers »", "droit ajouté : dossiers.lire_tous"]),
    );
    // Retiré dans le fichier : non retiré ici.
    const chef = ligneDe(bilan, "roles", "chef_service");
    expect(chef.etat).toBe("identique");
    expect(chef.notes[0]).toMatch(/non retiré ici/);
    const actif = (await b<{ actif: boolean }[]>`select actif from role where code = 'chef_service'`)[0]!.actif;
    expect(actif).toBe(true);
    expect(ligneDe(bilan, "modeles", "lettre_essai").details).toContain("texte différent : version 2");
    expect(ligneDe(bilan, "directions", "sec-dpm").etat).toBe("modifie");
    const versions = await b<{ numero: number; statut: string }[]>`
      select v.numero, v.statut from circuit c join circuit_version v on v.circuit_id = c.id where c.code = 'essai' order by v.numero`;
    expect(versions).toEqual([{ numero: 1, statut: "retiree" }, { numero: 2, statut: "publiee" }]);
    expect(ligneDe(bilan, "inspection", "reglages")).toMatchObject({
      etat: "modifie",
      details: ["publié en version 2, remplace la version 1 : Seuils"],
    });
    const reglages = await b<{ numero: number; statut: string }[]>`select numero, statut from parametre_inspection order by numero`;
    expect(reglages).toEqual([{ numero: 1, statut: "retiree" }, { numero: 2, statut: "publiee" }]);
    expect(await verifierJournal(b)).toEqual([]);
  });

  it("écarte un élément refusé avec sa raison, et un circuit dont le brouillon est en cours", async () => {
    await ouvrirBrouillon(b, qui(adminB), "essai_doc");
    const f = lireFichier(texte).fichier;
    const c = structuredClone(f.contenu);
    c.roles!.push({ code: "Mauvais Code", libelle: "Rôle mal formé", profil: "agent", description: null, actif: true, droits: [] });
    const doc = c.circuits!.find((x) => x.code === "essai_doc")!;
    const def = structuredClone(doc.definition) as Definition;
    def.etapes[0]!.delai = { jours: 9, unite: "ouvres" };
    doc.definition = def;
    const ins = structuredClone(c.inspection![0]!.contenu) as Parametre;
    ins.photos_max = 12;
    c.inspection![0]!.contenu = ins;
    c.circuits!.push({ code: "orphelin", fonction: "ri", libelle: "Circuit orphelin", definition: { ...CIRCUIT_ESSAI, etapes: CIRCUIT_ESSAI.etapes.map((e) => (e.role === "evaluateur" ? { ...e, role: "inconnu" } : e)) } });
    await ouvrirBrouillonInspection(b, qui(adminB));
    let bilan = await importerParametrage(b, adminB, qui(adminB), JOUR, JSON.stringify({ ...f, contenu: c }), null, false);
    expect(ligneDe(bilan, "inspection", "reglages").details[0]).toMatch(/brouillon \(version 3\) est en cours/);
    // Des réglages incohérents sont écartés avec leur raison.
    ins.grilles.INCONNUE = ins.grilles.DEPOT!;
    bilan = await importerParametrage(b, adminB, qui(adminB), JOUR, JSON.stringify({ ...f, contenu: c }), null, false);
    expect(ligneDe(bilan, "inspection", "reglages")).toMatchObject({ etat: "ignore", details: [expect.stringMatching(/INCONNUE/)] });
    expect(ligneDe(bilan, "roles", "Mauvais Code")).toMatchObject({ etat: "ignore", details: [expect.stringMatching(/Code invalide/)] });
    expect(ligneDe(bilan, "circuits", "essai_doc").details[0]).toMatch(/brouillon \(version 2\) est en cours/);
    expect(ligneDe(bilan, "circuits", "orphelin").details[0]).toMatch(/Rôle « inconnu » inconnu/);
  });

  it("refuse de retirer à SIRI son dernier administrateur des rôles", async () => {
    const f = lireFichier(texte).fichier;
    const c = structuredClone(f.contenu);
    const ad = c.roles!.find((r) => r.code === "administrateur")!;
    ad.droits = ad.droits.filter((d) => d !== "administration.roles");
    const fichier = JSON.stringify({ ...f, contenu: c });
    const apercu = await importerParametrage(b, adminB, qui(adminB), JOUR, fichier, ["roles"], false);
    expect(apercu.bloquant).toMatch(/dernier administrateur/);
    await expect(importerParametrage(b, adminB, qui(adminB), JOUR, fichier, ["roles"], true)).rejects.toThrow(/dernier administrateur/);
  });

  it("n'importe que les sections que le compte paramètre", async () => {
    const bilan = await importerParametrage(a, modeleur, qui(modeleur), JOUR, texte, null, false);
    const permises = bilan.sections.filter((s) => s.permise).map((s) => s.section);
    expect(permises).toEqual(["modeles"]);
    expect(bilan.sections.filter((s) => s.choisie).map((s) => s.section)).toEqual(["modeles"]);
    await expect(importerParametrage(a, modeleur, qui(modeleur), JOUR, texte, ["roles"], true)).rejects.toThrow(/Cochez au moins une section/);
  });
});
