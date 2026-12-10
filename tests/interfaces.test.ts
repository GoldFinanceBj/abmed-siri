import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { verifierJournal } from "@/lib/journal";
import { openapi, POINTS } from "@/modules/interfaces/api-v1";
import {
  appelsRecents,
  basculerConnecteur,
  creerJeton,
  jetonsDuConnecteur,
  listeConnecteurs,
  reglerConnecteur,
  renouvelerJeton,
  revoquerJeton,
  testerConnecteur,
  adresseInterne,
  type ContexteInterfaces,
} from "@/modules/interfaces/interfaces";
import { traiterAppel } from "@/modules/interfaces/passerelle";
import { adresseValable, etiquetteEtat, jetonPresente, nouveauJeton, pagination, refusAppel } from "@/modules/interfaces/regles";
import { importerFichierE2B, preparerEnvoi } from "@/modules/vigilance/e2b";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Passerelle d'interfaces et API v1 (0036 ; TEC-06, TEC-07, PAR-06, REF-09) :
// jetons (forme, empreinte seule en base, portées, expiration, révocation,
// renouvellement avec 24 h de grâce), connecteurs (ouverture, réglages,
// coupure sélective, VigiFlow compris), suivi des appels, limite par minute,
// ce que l'API sert et ce qu'elle tait, document OpenAPI, immuabilité.

const JOUR = "2026-12-10";
const HOTE = "https://abmed-siri.essai.invalid";

describe("règles pures des interfaces", () => {
  it("un jeton a la forme siri_<pays>_<préfixe>_<secret> et ne vaut que pour son pays", () => {
    const n = nouveauJeton("bj");
    expect(n.jeton).toMatch(/^siri_bj_[A-Za-z0-9]{8}_[A-Za-z0-9]{32}$/);
    expect(n.jeton.startsWith(`${n.prefixe}_`)).toBe(true);
    expect(n.empreinte.equals(createHash("sha256").update(n.jeton).digest())).toBe(true);
    expect(nouveauJeton("bj").jeton).not.toBe(n.jeton);
    expect(jetonPresente(`Bearer ${n.jeton}`, "bj")).toBe(n.jeton);
    expect(jetonPresente(`bearer   ${n.jeton} `, "bj")).toBe(n.jeton);
    expect(jetonPresente(`Bearer ${n.jeton}`, "ga")).toBeNull();
    expect(jetonPresente(n.jeton, "bj")).toBeNull();
    expect(jetonPresente(`Bearer ${n.jeton}x`, "bj")).toBeNull();
    expect(jetonPresente(null, "bj")).toBeNull();
  });

  it("un appel est refusé dans l'ordre : révoqué, expiré, connecteur fermé ou coupé, portée", () => {
    const t = new Date("2026-12-10T10:00:00Z");
    const j = { expire_le: new Date("2027-01-01"), revoque_le: null, portees: ["referentiels.lire"] };
    const c = { etat: "ouvert" as const, portees: ["referentiels.lire", "repertoire.lire"] };
    expect(refusAppel(c, j, "referentiels.lire", t)).toBeNull();
    expect(refusAppel(c, j, "repertoire.lire", t)).toBe("portee");
    expect(refusAppel({ ...c, portees: ["repertoire.lire"] }, j, "referentiels.lire", t)).toBe("portee");
    expect(refusAppel({ ...c, etat: "coupe" }, j, "referentiels.lire", t)).toBe("connecteur_coupe");
    expect(refusAppel({ ...c, etat: "prevu" }, j, "referentiels.lire", t)).toBe("connecteur_prevu");
    expect(refusAppel(c, { ...j, expire_le: t }, "referentiels.lire", t)).toBe("jeton_expire");
    expect(refusAppel({ ...c, etat: "coupe" }, { ...j, revoque_le: t }, "referentiels.lire", t)).toBe("jeton_revoque");
  });

  it("adresses de service, pagination, étiquettes", () => {
    expect(adresseValable("https://pnsp.gouv.bj/api")).toBe(true);
    for (const x of ["http://pnsp.gouv.bj", "https://10.0.0.1/api", "https://localhost/x", "https://[::1]/", "https://intranet/", "https://a:b@x.bj/", "ftp://x.bj"]) {
      expect(adresseValable(x), x).toBe(false);
    }
    for (const x of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "172.20.0.1", "192.168.1.1", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) {
      expect(adresseInterne(x), x).toBe(true);
    }
    expect(adresseInterne("196.192.10.4")).toBe(false);
    expect(pagination(new URLSearchParams(""))).toEqual({ page: 1, parPage: 50 });
    expect(pagination(new URLSearchParams("page=3&par_page=200"))).toEqual({ page: 3, parPage: 200 });
    expect(typeof pagination(new URLSearchParams("par_page=201"))).toBe("string");
    expect(typeof pagination(new URLSearchParams("page=0"))).toBe("string");
    expect(typeof pagination(new URLSearchParams("page=-1"))).toBe("string");
    expect(etiquetteEtat({ etat: "ouvert", environnement: "recette" }).libelle).toBe("En test");
    expect(etiquetteEtat({ etat: "ouvert", environnement: "production" }).libelle).toBe("Actif");
    expect(etiquetteEtat({ etat: "coupe", environnement: "production" }).libelle).toBe("Coupé");
    expect(etiquetteEtat({ etat: "prevu", environnement: "recette" }).libelle).toBe("Prévu");
  });

  it("le document OpenAPI décrit chaque point et chaque objet, sans donnée de personne", () => {
    const d = openapi(HOTE, "ABMed") as {
      openapi: string;
      servers: { url: string }[];
      paths: Record<string, { get: { security: unknown; parameters: { name: string }[] } }>;
      components: { schemas: Record<string, { properties?: Record<string, unknown>; $schema?: string }> };
    };
    expect(d.openapi).toBe("3.1.0");
    expect(d.servers[0]!.url).toBe(`${HOTE}/api/v1`);
    expect(Object.keys(d.paths).sort()).toEqual(POINTS.map((p) => p.chemin).sort());
    expect(d.paths["/produits/{id}"]!.get.parameters.map((p) => p.name)).toContain("id");
    expect(d.paths["/produits"]!.get.parameters.map((p) => p.name)).toEqual(expect.arrayContaining(["gtin", "page", "par_page"]));
    for (const s of ["Repertoire", "Produit", "Autorisation", "Organisation", "Etablissement", "Nomenclature", "Alerte", "Erreur"]) {
      expect(d.components.schemas[s], s).toBeDefined();
      expect(d.components.schemas[s]!.$schema).toBeUndefined();
    }
    expect(Object.keys(d.components.schemas.Produit!.properties!)).toEqual(expect.arrayContaining(["substances", "presentations", "fabricants"]));
    expect(Object.keys(d.components.schemas.Etablissement!.properties!)).not.toContain("responsable_nom");
    expect(Object.keys(d.components.schemas.Organisation!.properties!)).not.toEqual(expect.arrayContaining(["courriel"]));
    expect(Object.keys(d.components.schemas.Autorisation!.properties!)).not.toContain("conditions");
    expect(() => JSON.stringify(d)).not.toThrow();
  });
});

describe.skipIf(!ESSAI_PG_URL)("passerelle d'interfaces et API v1 (base réelle)", () => {
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  const ctx = (k: string): ContexteInterfaces => ({ sql, compte: c[k]!, adresseIp: "192.0.2.80" });
  const ref: Record<string, string> = {};
  let jetonDouanes = "";
  let prefixeDouanes = "";

  const appel = (chemin: string, url: string, jeton: string | null, ident?: string, maintenant?: Date) =>
    traiterAppel(
      sql,
      "bj",
      new Request(`${HOTE}/api/v1${url}`, { headers: jeton === null ? {} : { authorization: `Bearer ${jeton}` } }),
      chemin,
      ident,
      maintenant,
    );
  const corps = async (r: Response) => (await r.json()) as Record<string, unknown> & { donnees: Record<string, unknown>[]; message: string };

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_interfaces");
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('interfaces', 'Administrateur des interfaces', 'agent', 'agents'), ('e2b', 'Gestionnaire des échanges VigiFlow', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values (${r.interfaces!}, 'administration.interfaces'), (${r.e2b!}, 'vigilance.echanges')`;
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'adi@essai.invalid', 'Adjovi', 'Adi'), ('agents', 'ana@essai.invalid', 'Dossou', 'Ana'), ('agents', 'zoe@essai.invalid', 'Zinsou', 'Zoé')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    await sql`insert into affectation (compte_id, role_id, debut) values (${id.adi!}, ${r.interfaces!}, '2026-01-01'), (${id.ana!}, ${r.e2b!}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;

    // Le référentiel : un titulaire (avec ses coordonnées), un produit autorisé et publié, un produit dont l'AMM attend sa
    // publication, une licence d'établissement (avec son responsable), une autorisation refusée.
    const [o] = await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle, courriel, telephone, ville)
      values (array['titulaire', 'fabricant'], 'Laboratoire fictif des interfaces', 'LFI', 'contact@lfi.invalid', '+229 00 00 00 00', 'Cotonou') returning id`;
    ref.org = o!.id;
    const [p] = await sql<{ id: string }[]>`insert into produit (nom, titulaire_id, forme, code_atc) values ('Paracétafictif 500 mg', ${ref.org}, 'comprime', 'N02BE01') returning id`;
    ref.produit = p!.id;
    await sql`insert into produit_substance (produit_id, rang, dci, dosage, unite) values (${ref.produit}, 1, 'paracétamol', 500, 'mg')`;
    await sql`insert into presentation (produit_id, libelle, code_gtin) values (${ref.produit}, 'Boîte de 16 comprimés', '06123456789012')`;
    await sql`insert into produit_fabricant (produit_id, organisation_id, operation) values (${ref.produit}, ${ref.org}, 'fabrication')`;
    const [p2] = await sql<{ id: string }[]>`insert into produit (nom, titulaire_id) values ('Secretofictif 10 mg', ${ref.org}) returning id`;
    ref.cache = p2!.id;
    const [e] = await sql<{ id: string }[]>`
      insert into etablissement (organisation_id, nom, categorie, commune, departement, responsable_nom, responsable_qualite, latitude, longitude)
      values (${ref.org}, 'Pharmacie fictive du Port', 'officine', 'Cotonou', 'Littoral', 'Dr Personne Physique', 'Pharmacien titulaire', 6.3654, 2.4183)
      returning id`;
    ref.etab = e!.id;
    const a = await sql<{ id: string; numero: string }[]>`
      insert into autorisation (type, numero, organisation_id, produit_id, etablissement_id, statut, delivree_le, expire_le, publiee_le, conditions) values
        ('amm', 'BJ-AMM-0001', ${ref.org}, ${ref.produit}, null, 'valide', '2025-01-10', '2030-01-09', '2025-01-12', 'Conditions confidentielles'),
        ('amm', 'BJ-AMM-0002', ${ref.org}, ${ref.cache}, null, 'valide', '2026-12-09', '2031-12-08', null, null),
        ('licence', 'BJ-LIC-0001', ${ref.org}, null, ${ref.etab}, 'valide', '2026-01-01', '2026-12-31', null, null),
        ('agrement', 'BJ-AGR-0009', ${ref.org}, null, ${ref.etab}, 'refusee', null, null, null, null)
      returning id, numero`;
    for (const x of a) ref[x.numero] = x.id;
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("la console est réservée au droit administration.interfaces (404 sinon)", async () => {
    await expect(listeConnecteurs(sql, c.zoe!)).rejects.toBeInstanceOf(Introuvable);
    await expect(creerJeton(ctx("zoe"), "douanes", { libelle: "x", portees: ["referentiels.lire"], duree: "90" })).rejects.toBeInstanceOf(Introuvable);
    await expect(basculerConnecteur(ctx("zoe"), "douanes", true)).rejects.toBeInstanceOf(Introuvable);
    await expect(appelsRecents(sql, c.zoe!)).rejects.toBeInstanceOf(Introuvable);
    const l = await listeConnecteurs(sql, c.adi!);
    expect(l.map((x) => [x.code, x.mode, x.etat])).toEqual([
      ["pnsp", "service", "prevu"],
      ["vigiflow", "fichiers", "ouvert"],
      ["ancq", "api", "prevu"],
      ["douanes", "api", "prevu"],
      ["tracabilite", "api", "prevu"],
      ["ama", "api", "prevu"],
    ]);
  });

  it("un jeton n'est rendu qu'une fois ; la base n'en garde que l'empreinte, le journal que le préfixe", async () => {
    await expect(creerJeton(ctx("adi"), "douanes", { libelle: "Guichet unique", portees: ["alertes.lire"], duree: "90" })).rejects.toThrow(/n'est pas ouverte à ce connecteur/);
    await expect(creerJeton(ctx("adi"), "vigiflow", { libelle: "VigiFlow", portees: ["referentiels.lire"], duree: "90" })).rejects.toThrow(/n'a pas de jeton/);
    await expect(creerJeton(ctx("adi"), "douanes", { libelle: "G", portees: ["referentiels.lire"], duree: "90" })).rejects.toBeInstanceOf(ErreurMetier);
    const r = await creerJeton(ctx("adi"), "douanes", { libelle: "Guichet unique des douanes", portees: ["referentiels.lire", "repertoire.lire"], duree: "365" });
    jetonDouanes = r.jeton;
    prefixeDouanes = r.prefixe;
    expect(r.jeton.startsWith(`${r.prefixe}_`)).toBe(true);
    const [j] = await sql<{ empreinte: Buffer; portees: string[]; jours: number }[]>`
      select empreinte, portees, round(extract(epoch from expire_le - cree_le) / 86400)::int as jours from jeton_api where prefixe = ${r.prefixe}`;
    expect(j!.empreinte.equals(createHash("sha256").update(r.jeton).digest())).toBe(true);
    expect(j!.portees).toEqual(["referentiels.lire", "repertoire.lire"]);
    expect(j!.jours).toBe(365);
    const [fuite] = await sql<{ n: number }[]>`
      select count(*)::int as n from evenement where action = 'interface' and details::text like ${`%${r.jeton.slice(-32)}%`}`;
    expect(fuite!.n).toBe(0);
    const [ev] = await sql<{ details: { geste: string; prefixe: string } }[]>`select details from evenement where action = 'interface' order by id desc limit 1`;
    expect(ev!.details).toMatchObject({ geste: "jeton_cree", prefixe: r.prefixe });
  });

  it("sans jeton, avec un jeton mal formé ou d'un autre pays : 401 ; connecteur pas encore ouvert : 403 ; tout s'inscrit", async () => {
    let rep = await appel("/produits", "/produits", null);
    expect(rep.status).toBe(401);
    expect(rep.headers.get("www-authenticate")).toContain("Bearer");
    expect((await corps(rep)).message).toMatch(/Authorization/);
    expect((await appel("/produits", "/produits", "pas-un-jeton")).status).toBe(401);
    expect((await appel("/produits", "/produits", jetonDouanes.replace("siri_bj_", "siri_ga_"))).status).toBe(401);
    expect((await appel("/produits", "/produits", nouveauJeton("bj").jeton)).status).toBe(401);
    rep = await appel("/produits", "/produits", jetonDouanes);
    expect(rep.status).toBe(403);
    expect((await corps(rep)).message).toMatch(/pas encore ouvert/);
    const a = await appelsRecents(sql, c.adi!, { limite: 5 });
    expect(a.map((x) => x.motif)).toEqual(["connecteur_prevu", "jeton_inconnu", "jeton_inconnu", "jeton_inconnu", "jeton_absent"]);
    expect(a[0]!.jeton).toBe(prefixeDouanes);
    expect(a[0]!.connecteur).toBe("douanes");
    expect(a[4]!.connecteur).toBeNull();
  });

  it("ouvert, le connecteur sert le référentiel, sans données de personne ni AMM non publiée", async () => {
    await basculerConnecteur(ctx("adi"), "douanes", true);
    await expect(basculerConnecteur(ctx("adi"), "douanes", true)).rejects.toThrow(/déjà ouvert/);

    const rep = await corps(await appel("/repertoire", "/repertoire", jetonDouanes));
    expect(rep.donnees.map((x) => x.numero)).toEqual(["BJ-AMM-0001"]);
    expect(rep.donnees[0]).toMatchObject({ produit: "Paracétafictif 500 mg", titulaire: "Laboratoire fictif des interfaces", delivree_le: "2025-01-10" });

    const prod = await corps(await appel("/produits", "/produits", jetonDouanes));
    expect(prod.total).toBe(1);
    expect(prod.donnees[0]).toMatchObject({
      id: ref.produit,
      code_atc: "N02BE01",
      substances: [{ rang: 1, dci: "paracétamol", dosage: 500, unite: "mg" }],
      presentations: [{ libelle: "Boîte de 16 comprimés", code_gtin: "06123456789012", statut: "active" }],
      fabricants: [{ organisation_id: ref.org, operation: "fabrication" }],
    });
    expect((await corps(await appel("/produits", "/produits?gtin=06123456789012", jetonDouanes))).total).toBe(1);
    expect((await corps(await appel("/produits", "/produits?gtin=00000000", jetonDouanes))).total).toBe(0);
    expect((await corps(await appel("/produits", "/produits?q=PARACÉTAMOL", jetonDouanes))).total).toBe(1);
    expect((await corps(await appel("/produits", "/produits?q=%25", jetonDouanes))).total).toBe(0);
    expect((await appel("/produits/{id}", `/produits/${ref.produit}`, jetonDouanes, ref.produit)).status).toBe(200);
    expect((await appel("/produits/{id}", `/produits/${ref.cache}`, jetonDouanes, ref.cache)).status).toBe(404);
    expect((await appel("/produits/{id}", "/produits/zzz", jetonDouanes, "zzz")).status).toBe(404);

    const aut = await corps(await appel("/autorisations", "/autorisations", jetonDouanes));
    expect(aut.donnees.map((x) => x.numero).sort()).toEqual(["BJ-AMM-0001", "BJ-LIC-0001"]);
    expect(aut.donnees[0]).not.toHaveProperty("conditions");
    expect(aut.donnees[0]).not.toHaveProperty("dossier_id");
    expect((await appel("/autorisations/{id}", "", jetonDouanes, ref["BJ-AMM-0002"])).status).toBe(404);
    expect((await appel("/autorisations/{id}", "", jetonDouanes, ref["BJ-AGR-0009"])).status).toBe(404);
    expect((await corps(await appel("/autorisations", "/autorisations?type=licence", jetonDouanes))).donnees.map((x) => x.etablissement_id)).toEqual([ref.etab]);

    const org = await corps(await appel("/organisations/{id}", "", jetonDouanes, ref.org));
    expect(org).toMatchObject({ raison_sociale: "Laboratoire fictif des interfaces", ville: "Cotonou", types: ["titulaire", "fabricant"] });
    expect(org).not.toHaveProperty("courriel");
    expect(org).not.toHaveProperty("telephone");
    expect(JSON.stringify(org)).not.toContain("lfi.invalid");

    const et = await corps(await appel("/etablissements", "/etablissements?commune=cotonou", jetonDouanes));
    expect(et.donnees).toHaveLength(1);
    expect(et.donnees[0]).toMatchObject({ nom: "Pharmacie fictive du Port", latitude: 6.3654, longitude: 2.4183, statut: "actif" });
    expect(JSON.stringify(et)).not.toContain("Personne Physique");
    expect(et.donnees[0]).not.toHaveProperty("responsable_qualite");

    // Hors des portées du jeton (alertes) : 403.
    const al = await appel("/alertes", "/alertes", jetonDouanes);
    expect(al.status).toBe(403);
    expect((await corps(al)).message).toMatch(/portée/);

    const [j] = await jetonsDuConnecteur(sql, c.adi!, "douanes");
    expect(j!.dernier_appel_le).not.toBeNull();
    expect(j!.etat).toBe("valable");
  });

  it("pagination et paramètres : page suivante, refus motivé (400)", async () => {
    await sql`insert into nomenclature (liste, code, libelle, ordre) values ('essai_api', 'a', 'A', 1), ('essai_api', 'b', 'B', 2), ('essai_api', 'c', 'C', 3)`;
    const p1 = await corps(await appel("/nomenclatures", "/nomenclatures?liste=essai_api&par_page=2", jetonDouanes));
    expect(p1).toMatchObject({ page: 1, par_page: 2, total: 3, suivante: "/api/v1/nomenclatures?liste=essai_api&par_page=2&page=2" });
    expect(p1.donnees.map((x) => x.code)).toEqual(["a", "b"]);
    const p2 = await corps(await appel("/nomenclatures", "/nomenclatures?liste=essai_api&par_page=2&page=2", jetonDouanes));
    expect(p2.donnees.map((x) => x.code)).toEqual(["c"]);
    expect(p2.suivante).toBeNull();
    for (const q of ["par_page=0", "par_page=500", "page=abc", "liste=Pas%20bon"]) {
      const r = await appel("/nomenclatures", `/nomenclatures?${q}`, jetonDouanes);
      expect(r.status, q).toBe(400);
      expect((await corps(r)).message, q).toMatch(/paramètre/);
    }
    expect((await appel("/autorisations", "/autorisations?type=permis", jetonDouanes)).status).toBe(400);
    expect((await appel("/produits", "/produits?titulaire_id=1", jetonDouanes)).status).toBe(400);
    const [x] = await appelsRecents(sql, c.adi!, { refus: true, limite: 1 });
    expect(x).toMatchObject({ statut: 400, motif: "requete", jeton: prefixeDouanes });
  });

  it("réglages : adresse contrôlée, portée retirée = refus immédiat, limite par minute (429)", async () => {
    const base = { adresse: "", authentification: "jeton", frequence: "temps_reel", environnement: "recette", limite_minute: "120", portees: ["referentiels.lire", "repertoire.lire"] };
    await expect(reglerConnecteur(ctx("adi"), "douanes", { ...base, adresse: "http://douanes.essai.invalid" })).rejects.toThrow(/https/);
    await expect(reglerConnecteur(ctx("adi"), "douanes", { ...base, adresse: "https://10.0.0.8/api" })).rejects.toThrow(/https/);
    await expect(reglerConnecteur(ctx("adi"), "douanes", { ...base, portees: [] })).rejects.toThrow(/au moins une portée/);
    await expect(reglerConnecteur(ctx("adi"), "douanes", { ...base, portees: ["tout.lire"] })).rejects.toThrow(/n'existe pas/);
    expect(await reglerConnecteur(ctx("adi"), "douanes", base)).toBe(0);
    expect(await reglerConnecteur(ctx("adi"), "douanes", { ...base, adresse: "https://douanes.essai.invalid/api", environnement: "production", portees: ["repertoire.lire"] })).toBe(3);
    const [ev] = await sql<{ details: { geste: string; changes: Record<string, unknown> } }[]>`select details from evenement where action = 'interface' order by id desc limit 1`;
    expect(Object.keys(ev!.details.changes).sort()).toEqual(["adresse du service", "environnement", "portées"]);
    // La portée « référentiels » n'est plus ouverte au connecteur : le jeton qui la porte est refusé aussitôt.
    expect((await appel("/produits", "/produits", jetonDouanes)).status).toBe(403);
    expect((await appel("/repertoire", "/repertoire", jetonDouanes)).status).toBe(200);
    expect((await listeConnecteurs(sql, c.adi!)).find((x) => x.code === "douanes")).toMatchObject({ environnement: "production", etat: "ouvert" });
    // Limite : deux appels par minute.
    await reglerConnecteur(ctx("adi"), "tracabilite", { ...base, limite_minute: "2", portees: ["referentiels.lire"] });
    await basculerConnecteur(ctx("adi"), "tracabilite", true);
    const t = await creerJeton(ctx("adi"), "tracabilite", { libelle: "Système national de traçabilité", portees: ["referentiels.lire"], duree: "90" });
    expect((await appel("/produits", "/produits", t.jeton)).status).toBe(200);
    expect((await appel("/produits", "/produits", t.jeton)).status).toBe(200);
    const trop = await appel("/produits", "/produits", t.jeton);
    expect(trop.status).toBe(429);
    expect(trop.headers.get("retry-after")).toBe("60");
    // Un service (PNSP) ne s'ouvre pas sans adresse.
    await expect(basculerConnecteur(ctx("adi"), "pnsp", true)).rejects.toThrow(/adresse du service/);
  });

  it("coupure sélective : un connecteur coupé refuse ses jetons, les autres continuent ; VigiFlow aussi", async () => {
    await expect(basculerConnecteur(ctx("adi"), "douanes", false, "")).rejects.toThrow(/pourquoi/);
    await basculerConnecteur(ctx("adi"), "douanes", false, "Appels anormaux depuis ce matin");
    const r = await appel("/repertoire", "/repertoire", jetonDouanes);
    expect(r.status).toBe(403);
    expect((await corps(r)).message).toMatch(/suspendu/);
    const d = (await listeConnecteurs(sql, c.adi!)).find((x) => x.code === "douanes")!;
    expect(d).toMatchObject({ etat: "coupe", motif_coupure: "Appels anormaux depuis ce matin", coupe_par: "Adi Adjovi" });
    expect(d.activite.refus).toBeGreaterThan(0);
    await expect(basculerConnecteur(ctx("adi"), "douanes", false, "encore")).rejects.toThrow(/rien à couper/);
    expect((await testerConnecteur(ctx("adi"), "douanes")).ok).toBe(false);
    await basculerConnecteur(ctx("adi"), "douanes", true);
    expect((await appel("/repertoire", "/repertoire", jetonDouanes)).status).toBe(200);
    const test = await testerConnecteur(ctx("adi"), "douanes");
    expect(test.ok).toBe(true);
    expect(test.message).toMatch(/^Prêt : 1 jeton valable ; dernier appel abouti le \d{2}\/\d{2}\/\d{4} à/);

    // VigiFlow coupé : ni envoi préparé, ni lot importé.
    const vig = { sql, compte: c.ana!, jour: JOUR, adresseIp: "192.0.2.81" };
    await basculerConnecteur(ctx("adi"), "vigiflow", false, "Certificat de VigiFlow à renouveler");
    await expect(preparerEnvoi(vig, ["VIG 2026-9999"])).rejects.toThrow(/VigiFlow.*coupés/);
    await expect(importerFichierE2B(vig, "lot.xml", "<MCCI_IN200100UV01/>")).rejects.toThrow(/coupés/);
    await basculerConnecteur(ctx("adi"), "vigiflow", true);
    await expect(preparerEnvoi(vig, ["VIG 2026-9999"])).rejects.toBeInstanceOf(Introuvable);
  });

  it("renouveler : le nouveau jeton sert, l'ancien reste valable 24 h ; révoquer : refus immédiat", async () => {
    const [ancien] = await jetonsDuConnecteur(sql, c.adi!, "douanes");
    const r = await renouvelerJeton(ctx("adi"), ancien!.id);
    expect(r.prefixe).not.toBe(prefixeDouanes);
    expect(r.ancienExpireLe.getTime() - Date.now()).toBeLessThanOrEqual(24 * 3600 * 1000 + 5000);
    expect(r.ancienExpireLe.getTime() - Date.now()).toBeGreaterThan(23 * 3600 * 1000);
    expect(Math.round((r.expireLe.getTime() - Date.now()) / 86400000)).toBe(365);
    await expect(renouvelerJeton(ctx("adi"), ancien!.id)).rejects.toThrow(/déjà été renouvelé/);
    expect((await appel("/repertoire", "/repertoire", r.jeton)).status).toBe(200);
    expect((await appel("/repertoire", "/repertoire", jetonDouanes)).status).toBe(200);
    const demain = new Date(Date.now() + 25 * 3600 * 1000);
    const tard = await appel("/repertoire", "/repertoire", jetonDouanes, undefined, demain);
    expect(tard.status).toBe(401);
    expect((await corps(tard)).message).toMatch(/expiré/);
    // Le nouveau jeton garde la seule portée encore ouverte au connecteur.
    const liste = await jetonsDuConnecteur(sql, c.adi!, "douanes");
    expect(liste[0]).toMatchObject({ prefixe: r.prefixe, portees: ["repertoire.lire"], remplace: prefixeDouanes });

    await expect(revoquerJeton(ctx("adi"), liste[0]!.id, "")).rejects.toThrow(/pourquoi/);
    await revoquerJeton(ctx("adi"), liste[0]!.id, "Jeton communiqué par erreur");
    const rev = await appel("/repertoire", "/repertoire", r.jeton);
    expect(rev.status).toBe(401);
    expect((await corps(rev)).message).toMatch(/révoqué/);
    await expect(revoquerJeton(ctx("adi"), liste[0]!.id, "encore")).rejects.toThrow(/déjà révoqué/);
    await expect(revoquerJeton(ctx("adi"), "pas-un-id", "x y z")).rejects.toBeInstanceOf(Introuvable);
    expect((await jetonsDuConnecteur(sql, c.adi!, "douanes"))[0]).toMatchObject({ etat: "revoque", motif_revocation: "Jeton communiqué par erreur", revoque_par: "Adi Adjovi" });
  });

  it("la base refuse d'effacer ou de réécrire connecteurs, jetons et appels", async () => {
    const [j] = await sql<{ id: string }[]>`select id from jeton_api order by cree_le limit 1`;
    await expect(sql`delete from jeton_api where id = ${j!.id}`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`update jeton_api set empreinte = ${Buffer.alloc(32)} where id = ${j!.id}`).rejects.toThrow(/ne change plus/);
    await expect(sql`update jeton_api set expire_le = expire_le + interval '1 year' where id = ${j!.id}`).rejects.toThrow(/ne se repousse pas/);
    await expect(sql`update jeton_api set revoque_le = null, revoque_par = null, motif_revocation = null where revoque_le is not null`).rejects.toThrow(/déjà révoqué/);
    await expect(sql`delete from connecteur where code = 'ama'`).rejects.toThrow(/ne s'efface pas/);
    await expect(sql`update connecteur set code = 'autre' where code = 'ama'`).rejects.toThrow(/ne changent pas/);
    await expect(sql`delete from appel_api`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`update appel_api set statut = 200 where statut <> 200`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`truncate appel_api`).rejects.toThrow(/ne s'effacent pas/);
    // Seule l'adresse IP s'efface, à douze mois.
    await sql`insert into appel_api (le, methode, chemin, statut, duree_ms, motif, adresse_ip) values (now() - interval '13 months', 'GET', '/api/v1/produits', 401, 3, 'jeton_absent', '192.0.2.99'), (now() - interval '11 months', 'GET', '/api/v1/produits', 401, 3, 'jeton_absent', '192.0.2.98')`;
    const [purge] = await sql<{ n: number }[]>`select purger_adresses_ip() as n`;
    expect(purge!.n).toBeGreaterThanOrEqual(1);
    const [vieux] = await sql<{ adresse_ip: string | null }[]>`select adresse_ip from appel_api where le < now() - interval '12 months'`;
    expect(vieux!.adresse_ip).toBeNull();
    const [recent] = await sql<{ n: number }[]>`select count(*)::int as n from appel_api where adresse_ip = '192.0.2.98'`;
    expect(recent!.n).toBe(1);
  });

  it("le journal reste intact", async () => {
    const gestes = await sql<{ geste: string }[]>`select details->>'geste' as geste from evenement where action = 'interface' order by id`;
    expect(new Set(gestes.map((g) => g.geste))).toEqual(new Set(["jeton_cree", "ouverture", "reglage", "coupure", "test", "jeton_renouvele", "jeton_revoque"]));
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
