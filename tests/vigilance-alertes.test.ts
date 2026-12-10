import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, peutDiffuserAlerte, peutRedigerAlerte, peutVoirAlertes, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import type { Droit } from "@/lib/droits";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { aujourdhui } from "@/lib/format";
import { verifierJournal } from "@/lib/journal";
import { ajouterJours } from "@/modules/circuits/jours-ouvres";
import {
  abandonnerAlerte,
  accuserReception,
  alertePortail,
  alertePublique,
  alertesAFaire,
  alertesPortail,
  alertesPubliques,
  completerAlerte,
  diffuserAlerte,
  ficheAlerte,
  inscrireAccuse,
  leverAlerte,
  listeAlertes,
  modifierAlerte,
  optionsDiffusion,
  redigerAlerte,
  relancerAccuses,
  relancerAlerte,
  resumeAlertesPortail,
  transmettreAlerte,
} from "@/modules/vigilance/alertes";
import {
  bilanAccuses,
  gestesDeLAlerte,
  lotsDeSaisie,
  numeroAlerte,
  numeroAlerteDeSaisie,
  schemaAccusePortail,
  schemaDiffusion,
  slugAlerte,
} from "@/modules/vigilance/alertes-regles";
import type { ContexteVigilance } from "@/modules/vigilance/cas";
import { controlerParametre, PARAMETRE_EXEMPLE } from "@/modules/vigilance/regles";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Alertes sur les produits de qualité inférieure ou falsifiés (migration
// 0034, VIG-06, SUR-02) : règles pures (numéros, lots, saisies, gestes,
// bilan), puis sur une base réelle — rédaction et brouillon, diffusion au
// public et aux établissements visés (comptes du portail prévenus une fois),
// accusés au portail avec la détention des lots, accusés hors plateforme,
// partenaires, relances (geste et échéancier), complément, levée, pages
// publiques, cloisonnement, immuabilité et journal.

// Le jour de l'agence : la transmission se compare à l'heure réelle de la diffusion.
const JOUR = aujourdhui();
const UUID = "00000000-0000-4000-8000-000000000000";

describe("règles des alertes qualité", () => {
  it("numéros et saisie libre", () => {
    expect(numeroAlerte(2026, 3)).toBe("AL 2026-03");
    expect(numeroAlerte(2026, 123)).toBe("AL 2026-123");
    expect(slugAlerte("AL 2026-03")).toBe("2026-03");
    expect(["2026-03", "al 2026-03", "AL-2026-03", " AL 2026-03 "].map(numeroAlerteDeSaisie)).toEqual(Array(4).fill("AL 2026-03"));
    expect(numeroAlerteDeSaisie("SIG 2026-03")).toBeNull();
    expect(numeroAlerteDeSaisie("2026-3")).toBeNull();
  });

  it("lots : séparateurs libres, sans doublon, lots illisibles refusés", () => {
    expect(lotsDeSaisie("B2311, b2311 ; C-0042\n  LOT 7/A  ")).toEqual({ lots: ["B2311", "C-0042", "LOT 7/A"], refuses: [] });
    expect(lotsDeSaisie("A1, <script>").refuses).toEqual(["<script>"]);
    expect(lotsDeSaisie("")).toEqual({ lots: [], refuses: [] });
  });

  it("diffusion : au public ou à des établissements ; la quantité suppose des lots détenus", () => {
    expect(schemaDiffusion.safeParse({ publique: "", categories: [], departements: [] }).success).toBe(false);
    expect(schemaDiffusion.safeParse({ publique: "on", categories: [] }).data).toMatchObject({ publique: true, categories: [], departements: [] });
    expect(schemaDiffusion.safeParse({ categories: "OFFICINE" }).data).toMatchObject({ publique: false, categories: ["OFFICINE"] });
    expect(schemaAccusePortail.safeParse({ etablissement: UUID, detention: "aucun", quantite: "12" }).success).toBe(false);
    expect(schemaAccusePortail.safeParse({ etablissement: UUID, detention: "quarantaine", quantite: "12" }).data).toMatchObject({ quantite: 12 });
    expect(schemaAccusePortail.safeParse({ etablissement: UUID, detention: "" }).success).toBe(false);
  });

  it("les gestes suivent l'état et le droit ; le bilan compte les accusés et les lots", () => {
    const s = { etat: "brouillon" as const, rediger: true, diffuser: false, enAttente: 0 };
    expect(gestesDeLAlerte(s)).toMatchObject({ modifier: true, abandonner: true, diffuser: false, lever: false });
    expect(gestesDeLAlerte({ ...s, diffuser: true })).toMatchObject({ diffuser: true });
    expect(gestesDeLAlerte({ ...s, etat: "diffusee", enAttente: 2 })).toMatchObject({ modifier: false, transmettre: true, accuser: true, relancer: true, completer: false, lever: false });
    expect(gestesDeLAlerte({ ...s, etat: "diffusee", diffuser: true })).toMatchObject({ accuser: false, relancer: false, completer: true, lever: true });
    expect(Object.values(gestesDeLAlerte({ ...s, etat: "levee", diffuser: true, enAttente: 3 })).some(Boolean)).toBe(false);
    const b = bilanAccuses([
      { etablissement: true, comptesPrevenus: 1, accuse: true, detention: "quarantaine", quantite: 30 },
      { etablissement: true, comptesPrevenus: 0, accuse: false, detention: null, quantite: null },
      { etablissement: true, comptesPrevenus: 0, accuse: true, detention: "aucun", quantite: null },
      { etablissement: false, comptesPrevenus: 0, accuse: false, detention: null, quantite: null },
    ]);
    expect(b).toEqual({ destinataires: 4, accuses: 2, taux: 50, detenteurs: 1, unites: 30, aJoindre: 1 });
  });

  it("réglages : délai d'accusé, mesures, catégories et partenaires bornés, sans doublon", () => {
    expect(controlerParametre(PARAMETRE_EXEMPLE)).toMatchObject({ ok: true, parametre: { alertes: { accuse_jours: 2 } } });
    expect(controlerParametre({ ...PARAMETRE_EXEMPLE, alertes: { ...PARAMETRE_EXEMPLE.alertes, accuse_jours: 0 } })).toMatchObject({ ok: false });
    expect(controlerParametre({ ...PARAMETRE_EXEMPLE, alertes: { ...PARAMETRE_EXEMPLE.alertes, mesures: [] } })).toMatchObject({ ok: false });
    const p = structuredClone(PARAMETRE_EXEMPLE);
    p.alertes.mesures.push({ ...p.alertes.mesures[0]! });
    p.alertes.partenaires.push(p.alertes.partenaires[0]!.toUpperCase());
    expect(JSON.stringify(controlerParametre(p))).toMatch(/mesure « retrait_rappel » en double/);
    expect(JSON.stringify(controlerParametre(p))).toMatch(/partenaire « douanes » en double/);
  });
});

describe.skipIf(!ESSAI_PG_URL)("alertes qualité (base réelle)", () => {
  let sql: Sql;
  const c: Record<string, Compte> = {};
  const e: Record<string, string> = {};
  let al1 = "";
  let al2 = "";
  let produit = "";
  const cv = (k: string, jour = JOUR): ContexteVigilance => ({ sql, compte: c[k]!, jour, adresseIp: "192.0.2.97" });
  const titres = async (k: string) => (await sql<{ titre: string }[]>`select titre from notification where compte_id = ${c[k]!.id} order by cree_le, titre`).map((x) => x.titre);
  const types = async (k: string) => (await sql<{ type: string }[]>`select type from notification where compte_id = ${c[k]!.id} order by cree_le, titre`).map((x) => x.type);
  const redaction = {
    nature: "falsifie",
    titre: "Artésunate 100 mg falsifié en circulation",
    designation: "Artésunate 100 mg, boîte de 12 comprimés",
    produit: "",
    lots: "B2311, C0042",
    fabricant: "Laboratoire déclaré inconnu",
    description: "Analyse au laboratoire national : aucune substance active détectée.",
    conseil: "Ne pas utiliser. Rapportez le produit à votre pharmacie.",
    note_interne: "Saisie de 40 boîtes au marché de Dantokpa.",
    mesure: "retrait_rappel",
    origine: "surveillance",
    signal: "",
    cas: "",
    precision: "",
  };

  async function creerCompte(cle: string, espace: "agents" | "usagers", droits: Droit[] = []) {
    const [x] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values (${espace}, ${`${cle}@essai.invalid`}, ${cle.toUpperCase()}, 'Essai') returning id`;
    if (droits.length) {
      const [r] = await sql<{ id: string }[]>`insert into role (code, libelle, profil, espace) values (${`role_${cle}`}, ${`Rôle ${cle}`}, 'agent', ${espace}) returning id`;
      await sql`insert into role_droit ${sql(droits.map((droit) => ({ role_id: r!.id, droit })))}`;
      await sql`insert into affectation (compte_id, role_id, debut) values (${x!.id}, ${r!.id}, '2026-01-01')`;
    }
    c[cle] = (await chargerCompte(sql, "bj", x!.id, JOUR))!;
  }
  async function organisation(sigle: string, representant: string | null) {
    const [o] = await sql<{ id: string }[]>`insert into organisation (types, raison_sociale, sigle) values (array['distributeur'], ${`Société ${sigle}`}, ${sigle}) returning id`;
    if (representant) {
      await sql`insert into representation (organisation_id, compte_id, qualite, reference, cree_par) values (${o!.id}, ${c[representant]!.id}, 'responsable', 'Mandat', ${c.red!.id})`;
    }
    return o!.id;
  }
  async function etablissement(cle: string, nom: string, categorie: string, departement: string, organisationId: string | null, statut = "actif") {
    const [x] = await sql<{ id: string }[]>`
      insert into etablissement (nom, categorie, commune, departement, organisation_id, statut)
      values (${nom}, ${categorie}, 'Commune', ${departement}, ${organisationId}, ${statut}) returning id`;
    e[cle] = x!.id;
  }

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_vigilance_alertes");
    await creerCompte("red", "agents", ["vigilance.alertes"]);
    await creerCompte("dif", "agents", ["vigilance.alertes.diffuser"]);
    await creerCompte("dif2", "agents", ["vigilance.alertes.diffuser"]);
    await creerCompte("lec", "agents", ["vigilance.lire"]);
    await creerCompte("insp", "agents", ["inspection.lire"]);
    await creerCompte("hom", "agents", ["dossiers.ouvrir"]);
    await creerCompte("off", "usagers");
    await creerCompte("gro", "usagers");
    await creerCompte("sans", "usagers");
    const pharma = await organisation("PHARMA", "off");
    const repart = await organisation("REPART", "gro");
    await etablissement("a", "Pharmacie du Marché", "OFFICINE", "Littoral", pharma);
    await etablissement("b", "Pharmacie de la Gare", "OFFICINE", "Ouémé", pharma);
    await etablissement("g", "Grossiste du Sud", "GROSSISTE", "Littoral", repart);
    await etablissement("s", "Pharmacie sans compte", "OFFICINE", "Littoral", null);
    await etablissement("f", "Fabricant du Nord", "FABRICANT", "Borgou", null);
    await etablissement("x", "Pharmacie fermée", "OFFICINE", "Littoral", pharma, "ferme");
    const [p] = await sql<{ id: string }[]>`insert into produit (nom, forme) values ('Artésunate 100 mg', 'comprimé') returning id`;
    produit = p!.id;
    await sql`insert into parametre_vigilance (numero, statut, contenu, publiee_le) values (1, 'publiee', ${sql.json(PARAMETRE_EXEMPLE)}, now())`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("les droits : rédiger, diffuser ; l'inspection lit ; les autres ne voient rien", async () => {
    expect([c.red!, c.dif!, c.lec!, c.insp!, c.hom!, c.off!].map(peutVoirAlertes)).toEqual([true, true, true, true, false, false]);
    expect([c.red!, c.dif!, c.lec!, c.insp!].map(peutRedigerAlerte)).toEqual([true, true, false, false]);
    expect([c.red!, c.dif!, c.lec!].map(peutDiffuserAlerte)).toEqual([false, true, false]);
    await expect(listeAlertes(sql, c.hom!)).rejects.toBeInstanceOf(Introuvable);
    await expect(listeAlertes(sql, c.off!)).rejects.toBeInstanceOf(Introuvable);
    expect(await listeAlertes(sql, c.insp!)).toEqual([]);
  });

  it("rédaction : le brouillon est numéroté, rien ne sort ; qui diffuse est prévenu", async () => {
    await expect(redigerAlerte(cv("lec"), redaction)).rejects.toBeInstanceOf(Introuvable);
    await expect(redigerAlerte(cv("off"), redaction)).rejects.toBeInstanceOf(Introuvable);
    await expect(redigerAlerte(cv("red"), { ...redaction, mesure: "inconnue" })).rejects.toThrow(/plus dans les réglages/);
    await expect(redigerAlerte(cv("red"), { ...redaction, lots: "B2311, <b>" })).rejects.toThrow(/illisible/);
    await expect(redigerAlerte(cv("red"), { ...redaction, origine: "signal" })).rejects.toThrow(/numéro du signal/);
    await expect(redigerAlerte(cv("red"), { ...redaction, origine: "signal", signal: "SIG 2026-99" })).rejects.toThrow(/n'existe pas/);
    await expect(redigerAlerte(cv("red"), { ...redaction, conseil: "" })).rejects.toBeInstanceOf(ErreurMetier);
    al1 = (await redigerAlerte(cv("red"), redaction)).numero;
    expect(al1).toBe(numeroAlerte(Number(JOUR.slice(0, 4)), 1));
    for (const k of ["dif", "dif2"]) expect(await titres(k)).toEqual([`${al1} à diffuser : ${redaction.titre}`]);
    expect(await titres("red")).toEqual([]);
    expect(await alertesAFaire(sql, c.dif!)).toBe(1);
    expect(await alertesAFaire(sql, c.red!)).toBe(0);
    const f = await ficheAlerte(sql, c.red!, slugAlerte(al1));
    expect(f).toMatchObject({ etat: "brouillon", lots: ["B2311", "C0042"], mesure: "Retrait et rappel des lots", publique: null, destinatairesLus: [] });
    expect(f.permis).toMatchObject({ modifier: true, abandonner: true, diffuser: false });
    expect((await ficheAlerte(sql, c.dif!, slugAlerte(al1))).permis).toMatchObject({ diffuser: true });
    expect((await ficheAlerte(sql, c.insp!, slugAlerte(al1))).permis).toMatchObject({ modifier: false, diffuser: false });
    await expect(ficheAlerte(sql, c.hom!, slugAlerte(al1))).rejects.toBeInstanceOf(Introuvable);
    // Un brouillon n'est pas public.
    expect(await alertesPubliques(sql, undefined, true)).toEqual([]);
    await expect(alertePublique(sql, slugAlerte(al1))).rejects.toBeInstanceOf(Introuvable);
  });

  it("le brouillon se modifie, ou s'abandonne avec un motif ; abandonné, il ne se diffuse plus", async () => {
    await modifierAlerte(cv("red"), slugAlerte(al1), { ...redaction, produit, lots: "B2311, C0042, D0007" });
    expect((await ficheAlerte(sql, c.lec!, slugAlerte(al1))).lots).toEqual(["B2311", "C0042", "D0007"]);
    const brouillon = (await redigerAlerte(cv("dif"), { ...redaction, titre: "Doublon à écarter" })).numero;
    await expect(abandonnerAlerte(cv("red"), slugAlerte(brouillon), { motif: "" })).rejects.toBeInstanceOf(ErreurMetier);
    await abandonnerAlerte(cv("red"), slugAlerte(brouillon), { motif: "Doublon de l'alerte précédente." });
    await expect(diffuserAlerte(cv("dif"), slugAlerte(brouillon), { publique: "on" })).rejects.toThrow(/déjà diffusée, levée ou abandonnée/);
    await expect(modifierAlerte(cv("red"), slugAlerte(brouillon), redaction)).rejects.toThrow(/ne se modifie pas/);
    expect((await listeAlertes(sql, c.lec!)).map((x) => [x.numero, x.etat])).toEqual([
      [al1, "brouillon"],
      [brouillon, "abandonnee"],
    ]);
  });

  it("diffusion : public et établissements actifs des catégories ; un compte n'est prévenu qu'une fois", async () => {
    const o = await optionsDiffusion(sql);
    expect(o.parDefaut).toEqual(["OFFICINE", "GROSSISTE", "DEPOT", "ETABLISSEMENT_SANTE"]);
    expect(o.categories.find((x) => x.code === "OFFICINE")).toMatchObject({ etablissements: 3, joignables: 2 });
    expect(o.departements).toEqual(["Borgou", "Littoral", "Ouémé"]);
    await expect(diffuserAlerte(cv("red"), slugAlerte(al1), { publique: "on" })).rejects.toBeInstanceOf(Introuvable);
    await expect(diffuserAlerte(cv("dif"), slugAlerte(al1), { categories: [] })).rejects.toThrow(/au moins un destinataire/);
    await expect(diffuserAlerte(cv("dif"), slugAlerte(al1), { categories: ["INCONNUE"] })).rejects.toThrow(/pas une catégorie/);
    await expect(diffuserAlerte(cv("dif"), slugAlerte(al1), { categories: ["DEPOT"] })).rejects.toThrow(/Aucun établissement actif/);
    const b = await diffuserAlerte(cv("dif"), slugAlerte(al1), { publique: "on", categories: ["OFFICINE", "GROSSISTE"] });
    expect(b).toEqual({ etablissements: 4, joignables: 3, comptes: 2, publique: true });
    const echeance = ajouterJours(JOUR, 2);
    const portail = `${al1} · alerte qualité : ${redaction.titre}. Accusez réception avant le ${echeance.split("-").reverse().join("/")}`;
    expect(await titres("off")).toEqual([portail]);
    expect(await titres("gro")).toEqual([portail]);
    expect(await titres("sans")).toEqual([]);
    expect(await titres("red")).toEqual([`${al1} diffusée`]);
    const f = await ficheAlerte(sql, c.lec!, slugAlerte(al1));
    expect(f).toMatchObject({ etat: "diffusee", publique: true, accusesAvant: echeance, categories: ["OFFICINE", "GROSSISTE"], diffuseePar: "Essai DIF" });
    expect(f.destinatairesLus.map((d) => [d.nom, d.comptesPrevenus]).sort()).toEqual([
      ["Grossiste du Sud", 1],
      ["Pharmacie de la Gare", 1],
      ["Pharmacie du Marché", 1],
      ["Pharmacie sans compte", 0],
    ]);
    expect(f.bilan).toMatchObject({ destinataires: 4, accuses: 0, aJoindre: 1 });
    await expect(modifierAlerte(cv("red"), slugAlerte(al1), redaction)).rejects.toThrow(/ne se modifie pas/);
    await expect(diffuserAlerte(cv("dif"), slugAlerte(al1), { publique: "on" })).rejects.toThrow(/déjà diffusée/);
  });

  it("une alerte interne, par département : seuls les établissements visés la reçoivent, rien n'est public", async () => {
    al2 = (await redigerAlerte(cv("dif"), { ...redaction, nature: "qualite_inferieure", titre: "Sirop pédiatrique hors spécification", lots: "S-19", mesure: "quarantaine" })).numero;
    expect(await diffuserAlerte(cv("dif"), slugAlerte(al2), { categories: ["OFFICINE"], departements: ["Ouémé"] })).toEqual({
      etablissements: 1,
      joignables: 1,
      comptes: 1,
      publique: false,
    });
    expect((await alertesPortail(sql, c.off!)).map((a) => [a.numero, a.etablissements.map((x) => x.nom)])).toEqual([
      [al2, ["Pharmacie de la Gare"]],
      [al1, ["Pharmacie de la Gare", "Pharmacie du Marché"]],
    ]);
    expect((await alertesPortail(sql, c.gro!)).map((a) => a.numero)).toEqual([al1]);
    expect((await alertesPubliques(sql, undefined, true)).map((a) => a.numero)).toEqual([al1]);
    await expect(alertePublique(sql, slugAlerte(al2))).rejects.toBeInstanceOf(Introuvable);
  });

  it("page publique : recherche par produit, lot ou numéro ; la note interne n'en sort pas", async () => {
    expect((await alertesPubliques(sql, "c0042", false)).map((a) => a.numero)).toEqual([al1]);
    expect((await alertesPubliques(sql, "artesunate", false)).map((a) => a.numero)).toEqual([al1]);
    expect((await alertesPubliques(sql, slugAlerte(al1), false)).map((a) => a.numero)).toEqual([al1]);
    expect(await alertesPubliques(sql, "S-19", false)).toEqual([]);
    expect(await alertesPubliques(sql, "100%", false)).toEqual([]);
    const p = await alertePublique(sql, slugAlerte(al1));
    expect(p).toMatchObject({ numero: al1, lots: ["B2311", "C0042", "D0007"], conseil: redaction.conseil, leveeLe: null, complements: [] });
    expect(JSON.stringify(p)).not.toContain("Dantokpa");
  });

  it("portail : chaque établissement accuse réception et déclare les lots ; un autre compte n'y touche pas", async () => {
    expect(await resumeAlertesPortail(sql, c.off!)).toEqual({ acces: true, aFaire: 3 });
    expect(await resumeAlertesPortail(sql, c.sans!)).toEqual({ acces: false, aFaire: 0 });
    expect(await resumeAlertesPortail(sql, c.red!)).toEqual({ acces: false, aFaire: 0 });
    expect(await alertesPortail(sql, c.sans!)).toEqual([]);
    await expect(alertePortail(sql, c.sans!, slugAlerte(al1))).rejects.toBeInstanceOf(Introuvable);
    await expect(alertesPortail(sql, c.red!)).rejects.toBeInstanceOf(Introuvable);
    const accuse = { etablissement: e.a!, detention: "quarantaine", quantite: "30", observation: "" };
    await expect(accuserReception(cv("gro"), slugAlerte(al1), accuse)).rejects.toBeInstanceOf(Introuvable);
    await expect(accuserReception(cv("red"), slugAlerte(al1), accuse)).rejects.toBeInstanceOf(Introuvable);
    await expect(accuserReception(cv("off"), slugAlerte(al1), { ...accuse, detention: "aucun" })).rejects.toThrow(/lots détenus/);
    await accuserReception(cv("off"), slugAlerte(al1), accuse);
    await expect(accuserReception(cv("off"), slugAlerte(al1), accuse)).rejects.toThrow(/déjà accusé/);
    expect((await titres("red")).at(-1)).toBe(`${al1} · Pharmacie du Marché détient des lots (30 unités) : mis en quarantaine`);
    await accuserReception(cv("gro"), slugAlerte(al1), { etablissement: e.g!, detention: "aucun", quantite: "", observation: "Aucun stock reçu de ces lots." });
    expect((await titres("red")).filter((t) => t.includes("Grossiste"))).toEqual([]);
    const a = await alertePortail(sql, c.off!, slugAlerte(al1));
    expect(a.etablissements.map((x) => [x.nom, x.detention, x.quantite, x.accusePar])).toEqual([
      ["Pharmacie de la Gare", null, null, null],
      ["Pharmacie du Marché", "quarantaine", 30, "Essai OFF"],
    ]);
    expect(await resumeAlertesPortail(sql, c.off!)).toEqual({ acces: true, aFaire: 2 });
  });

  it("hors plateforme : l'agence inscrit les accusés et les transmissions aux partenaires, avec date et canal", async () => {
    const f = await ficheAlerte(sql, c.red!, slugAlerte(al1));
    const sansCompte = f.destinatairesLus.find((d) => d.nom === "Pharmacie sans compte")!;
    const demain = ajouterJours(JOUR, 1);
    await expect(inscrireAccuse(cv("lec"), slugAlerte(al1), { destinataire: sansCompte.id, recu_le: JOUR, canal: "telephone" })).rejects.toBeInstanceOf(Introuvable);
    await expect(inscrireAccuse(cv("red"), slugAlerte(al1), { destinataire: sansCompte.id, recu_le: demain, canal: "telephone" })).rejects.toThrow(/futur/);
    await expect(inscrireAccuse(cv("red"), slugAlerte(al1), { destinataire: sansCompte.id, recu_le: JOUR, canal: "plateforme" })).rejects.toBeInstanceOf(ErreurMetier);
    await expect(inscrireAccuse(cv("red"), slugAlerte(al1), { destinataire: UUID, recu_le: JOUR, canal: "telephone" })).rejects.toThrow(/n'a pas reçu/);
    await inscrireAccuse(cv("red"), slugAlerte(al1), { destinataire: sansCompte.id, recu_le: JOUR, canal: "telephone", detention: "retourne", quantite: "4" });

    const t = { partenaire: "Douanes", canal: "courrier", transmis_le: JOUR };
    await expect(transmettreAlerte(cv("lec"), slugAlerte(al1), t)).rejects.toBeInstanceOf(Introuvable);
    await expect(transmettreAlerte(cv("red"), slugAlerte(al1), { ...t, transmis_le: demain })).rejects.toThrow(/futur/);
    await expect(transmettreAlerte(cv("red"), slugAlerte(al1), { ...t, transmis_le: ajouterJours(JOUR, -5) })).rejects.toThrow(/après sa diffusion/);
    await transmettreAlerte(cv("red"), slugAlerte(al1), t);
    await expect(transmettreAlerte(cv("red"), slugAlerte(al1), { ...t, partenaire: " douanes " })).rejects.toThrow(/déjà reçu/);
    await transmettreAlerte(cv("red"), slugAlerte(al1), { partenaire: "OMS (système mondial de surveillance, GSMS)", canal: "courriel", transmis_le: JOUR });
    const douanes = (await ficheAlerte(sql, c.red!, slugAlerte(al1))).destinatairesLus.find((d) => d.nom === "Douanes")!;
    expect(douanes).toMatchObject({ etablissementId: null, canal: "courrier", accuseLe: null });
    await expect(inscrireAccuse(cv("red"), slugAlerte(al1), { destinataire: douanes.id, recu_le: JOUR, canal: "courriel", detention: "aucun" })).rejects.toThrow(/qu'aux établissements/);
    await inscrireAccuse(cv("red"), slugAlerte(al1), { destinataire: douanes.id, recu_le: JOUR, canal: "courriel", observation: "Bureau des douanes du port informé." });
    const g = await ficheAlerte(sql, c.lec!, slugAlerte(al1));
    expect(g.bilan).toEqual({ destinataires: 6, accuses: 4, taux: 67, detenteurs: 2, unites: 34, aJoindre: 0 });
  });

  it("relance : les établissements sans accusé qui ont un compte ; puis l'échéancier, une fois", async () => {
    await expect(relancerAlerte(cv("lec"), slugAlerte(al1), {})).rejects.toBeInstanceOf(Introuvable);
    expect(await relancerAlerte(cv("red"), slugAlerte(al1), { message: "Relance téléphonique prévue demain." })).toEqual({ relances: 1, aJoindre: 0 });
    expect((await titres("off")).at(-1)).toBe(`${al1} · relance : accusez réception de l'alerte « ${redaction.titre} »`);
    expect((await types("off")).at(-1)).toBe("relance");
    expect((await titres("gro")).filter((t) => t.includes("relance"))).toEqual([]);
    // Avant l'échéance, rien ; après, une relance automatique par alerte, une seule fois.
    expect(await relancerAccuses(sql, ajouterJours(JOUR, 2))).toBe(0);
    expect(await relancerAccuses(sql, ajouterJours(JOUR, 3))).toBe(2);
    expect(await relancerAccuses(sql, ajouterJours(JOUR, 4))).toBe(0);
    expect((await titres("red")).filter((t) => t.includes("pas accusé"))).toEqual([`${al1} : 1 établissement n'a pas accusé réception`]);
    expect((await titres("dif")).filter((t) => t.includes("pas accusé"))).toEqual([`${al2} : 1 établissement n'a pas accusé réception`]);
    const f = await ficheAlerte(sql, c.lec!, slugAlerte(al1));
    expect(f.destinatairesLus.find((d) => d.nom === "Pharmacie de la Gare")).toMatchObject({ relances: 2, accuseLe: null });
    expect(f.gestes.map((g) => g.nature)).toEqual(["redaction", "modification", "diffusion", "accuse", "accuse", "accuse", "transmission", "transmission", "accuse", "relance", "relance_auto"]);
  });

  it("complément publié et levée motivée : le public et les établissements le voient ; plus rien ne s'inscrit ensuite", async () => {
    await expect(completerAlerte(cv("red"), slugAlerte(al1), { texte: "Lot E0001 également concerné." })).rejects.toBeInstanceOf(Introuvable);
    await completerAlerte(cv("dif"), slugAlerte(al1), { texte: "Lot E0001 également concerné." });
    expect((await titres("gro")).at(-1)).toBe(`${al1} · complément à l'alerte « ${redaction.titre} »`);
    expect((await alertePublique(sql, slugAlerte(al1))).complements.map((x) => x.texte)).toEqual(["Lot E0001 également concerné."]);
    expect((await alertePortail(sql, c.off!, slugAlerte(al1))).complements.map((x) => x.texte)).toEqual(["Lot E0001 également concerné."]);

    await expect(leverAlerte(cv("red"), slugAlerte(al1), { motif: "Lots retirés." })).rejects.toBeInstanceOf(Introuvable);
    await expect(leverAlerte(cv("dif"), slugAlerte(al1), { motif: "" })).rejects.toBeInstanceOf(ErreurMetier);
    await leverAlerte(cv("dif"), slugAlerte(al1), { motif: "Lots retirés du marché ; aucun nouveau cas rapporté." });
    expect((await titres("off")).at(-1)).toBe(`${al1} · alerte levée : ${redaction.titre}`);
    expect((await alertesPubliques(sql, undefined, false)).map((a) => a.numero)).toEqual([]);
    expect(await alertePublique(sql, slugAlerte(al1))).toMatchObject({ motifLevee: "Lots retirés du marché ; aucun nouveau cas rapporté.", leveeLe: expect.any(Date) });
    const gare = { etablissement: e.b!, detention: "aucun", quantite: "", observation: "" };
    await expect(accuserReception(cv("off"), slugAlerte(al1), gare)).rejects.toThrow(/levée/);
    await expect(relancerAlerte(cv("red"), slugAlerte(al1), {})).rejects.toThrow(/levée/);
    await expect(completerAlerte(cv("dif"), slugAlerte(al1), { texte: "Trop tard." })).rejects.toThrow(/non levée/);
    await expect(leverAlerte(cv("dif"), slugAlerte(al1), { motif: "Encore." })).rejects.toThrow(/Seule une alerte diffusée/);
    expect(await resumeAlertesPortail(sql, c.off!)).toEqual({ acces: true, aFaire: 1 });
    expect((await ficheAlerte(sql, c.dif!, slugAlerte(al1))).permis).toEqual({
      modifier: false, abandonner: false, diffuser: false, transmettre: false, accuser: false, relancer: false, completer: false, lever: false,
    });
  });

  it("immuabilité : ni effacement, ni contenu changé après la diffusion, ni accusé réécrit ; journal intact", async () => {
    const [a] = await sql<{ id: string }[]>`select id from alerte_qualite where numero = ${al1}`;
    const [b] = await sql<{ id: string }[]>`select id from alerte_qualite where numero = ${al2}`;
    await expect(sql`delete from alerte_qualite where id = ${a!.id}`).rejects.toThrow();
    await expect(sql`update alerte_qualite set motif_levee = 'Autre' where id = ${a!.id}`).rejects.toThrow();
    await expect(sql`update alerte_qualite set etat = 'diffusee', levee_le = null, levee_par = null, motif_levee = null where id = ${a!.id}`).rejects.toThrow();
    await expect(sql`update alerte_qualite set titre = 'Autre titre' where id = ${b!.id}`).rejects.toThrow();
    await expect(sql`update alerte_qualite set lots = array['Z9'] where id = ${b!.id}`).rejects.toThrow();
    await expect(sql`update alerte_qualite set numero = 'AL 2026-99' where id = ${b!.id}`).rejects.toThrow();
    await expect(sql`update destinataire_alerte set detention = 'aucun' where alerte_id = ${a!.id} and detention = 'quarantaine'`).rejects.toThrow();
    await expect(sql`update destinataire_alerte set relances = 0 where alerte_id = ${a!.id}`).rejects.toThrow();
    await expect(sql`delete from destinataire_alerte where alerte_id = ${b!.id}`).rejects.toThrow();
    await expect(sql`insert into destinataire_alerte (alerte_id, partenaire, transmis_par, canal) values (${a!.id}, 'Après la levée', ${c.red!.id}, 'courrier')`).rejects.toThrow();
    await expect(sql`delete from geste_alerte`).rejects.toThrow();
    await expect(sql`update geste_alerte set motif = 'x'`).rejects.toThrow();
    await expect(sql`truncate alerte_qualite cascade`).rejects.toThrow();
    // Une alerte naît brouillon.
    await expect(sql`
      insert into alerte_qualite (numero, nature, titre, designation, description, conseil, mesure_code, mesure_libelle, origine, redigee_par, etat)
      values ('AL 2026-90', 'falsifie', 'Titre', 'Produit', 'Constat', 'Conseil', 'retrait_rappel', 'Retrait', 'autre', ${c.red!.id}, 'diffusee')`).rejects.toThrow();
    expect(await verifierJournal(sql)).toEqual([]);
    const ops = await sql<{ operation: string }[]>`select details->>'operation' as operation from evenement where entite = 'alerte_qualite' and entite_id = ${al1} order by id`;
    expect(ops.map((x) => x.operation)).toEqual([
      "redaction", "modification", "diffusion", "accuse", "accuse", "accuse", "transmission", "transmission", "accuse", "relance", "relance_auto", "complement", "levee",
    ]);
    // Le journal ne reprend ni les textes ni les observations.
    const details = await sql<{ d: string }[]>`select details::text as d from evenement where entite = 'alerte_qualite'`;
    expect(details.map((x) => x.d).join(" ")).not.toMatch(/Dantokpa|Bureau des douanes|E0001|retirés du marché/);
  });
});
