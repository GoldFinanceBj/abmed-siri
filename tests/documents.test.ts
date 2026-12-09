import { createHash } from "node:crypto";
import { AwsClient } from "aws4fetch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  chargerCompte,
  peutAnnulerDocument,
  peutProduireDocument,
  peutTelechargerDocument,
  peutVoirDocument,
  type Compte,
  type PorteeDossier,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { verifierJournal } from "@/lib/journal";
import { creerStockage } from "@/lib/stockage";
import { franchir, ouvrirDossier, publierCircuit } from "@/modules/circuits/moteur";
import {
  ESSAIS_MAX,
  produireDocument,
  produireEnAttente,
  publierModele,
  verifierDocument,
} from "@/modules/documents/documents";
import {
  codeVerification,
  controlerGabarit,
  normaliserCode,
  pageDocument,
  qrSvg,
  remplir,
} from "@/modules/documents/gabarit";
import {
  annulerDocument,
  documentsVisibles,
  preparerTelechargementDocument,
  produireALaDemande,
  type ContexteDocument,
} from "@/modules/documents/gestes";
import { gotenberg, type Convertisseur } from "@/modules/documents/gotenberg";
import { chargerFiche } from "@/modules/dossiers/fiche";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_ESSAI } from "@/tests/donnees-essai";

// Documents produits par SIRI : modèles contrôlés, valeurs échappées, code de
// vérification, production en tâche de fond (reprise, échec), PDF figé,
// annulation, droits, page publique de vérification, journal intact.

describe("modèles de documents", () => {
  it("refuse ce qui exécuterait ou chargerait quelque chose", () => {
    expect(controlerGabarit("<p>{{dossier.numero}}</p>")).toEqual([]);
    expect(controlerGabarit("<p style=\"text-align:right\">{{dossier.donnees.duree_validite}}</p>")).toEqual([]);
    expect(controlerGabarit("<script>alert(1)</script>")).toHaveLength(1);
    expect(controlerGabarit('<p onclick="x()">a</p>')[0]).toMatch(/évènement/);
    expect(controlerGabarit('<img src="https://exemple.org/x.png">')[0]).toMatch(/externe/);
    expect(controlerGabarit('<p style="background:url(x.png)">a</p>')[0]).toMatch(/url/);
    expect(controlerGabarit("<svg></svg>")).toHaveLength(1);
    expect(controlerGabarit("{{dossier.inexistant}}")[0]).toMatch(/Champ inconnu/);
    expect(controlerGabarit("{{ Dossier.Numero }}")[0]).toMatch(/mal écrit/);
    expect(controlerGabarit("   ")[0]).toMatch(/vide/);
  });

  it("échappe les valeurs et signale les champs manquants", () => {
    const r = remplir("<p>{{dossier.objet}}</p><p>{{dossier.motif}}</p><p>{{produit.nom}}</p>", {
      "dossier.objet": "<b>AMM</b> & « essai »",
      "dossier.motif": "ligne 1\nligne 2",
    });
    expect(r.html).toBe("<p>&lt;b&gt;AMM&lt;/b&gt; &amp; « essai »</p><p>ligne 1<br>ligne 2</p><p></p>");
    expect(r.manquants).toEqual(["produit.nom"]);
  });

  it("met en page : en-tête de l'agence, code et QR code, sans rien d'extérieur", () => {
    const html = pageDocument({
      agence: { nom: "Agence <fictive>", sigle: "AF", pays: "Bénin" },
      numero: "DOC-2027-00001",
      code: "ABCD-EFGH-JKMN",
      titre: "Décision",
      date: "05/01/2027",
      urlVerification: "https://siri.exemple/verifier/ABCD-EFGH-JKMN",
      corps: "<p>Corps</p>",
    });
    expect(html).toContain("Agence &lt;fictive&gt;");
    expect(html).toContain("ABCD-EFGH-JKMN");
    expect(html).toMatch(/<svg [^>]*aria-label="QR code de vérification"/);
    expect(html).not.toMatch(/(src|href)\s*=\s*["']?(https?:|\/\/)/);
    expect(qrSvg("x")).toMatch(/^<svg [^>]*viewBox="0 0 21 21"/);
  });
});

describe("code de vérification", () => {
  it("12 caractères lisibles, sans 0 O 1 I L", () => {
    const codes = Array.from({ length: 200 }, codeVerification);
    for (const c of codes) expect(c).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(new Set(codes).size).toBe(200);
  });
  it("accepte une saisie approximative, refuse un code mal formé", () => {
    expect(normaliserCode("abcd efgh jkmn")).toBe("ABCD-EFGH-JKMN");
    expect(normaliserCode(" ABCDEFGHJKMN ")).toBe("ABCD-EFGH-JKMN");
    expect(normaliserCode("ABCD-EFGH-JKM0")).toBeNull();
    expect(normaliserCode("ABCD-EFGH-JKMNP")).toBeNull();
    expect(normaliserCode("<script>")).toBeNull();
  });
});

describe("droits sur les documents", () => {
  const compte = (id: string, espace: "agents" | "usagers", droits: string[] = [], roles: string[] = []): Compte => ({
    id, pays: "bj", espace, courriel: `${id}@x.invalid`, nom: id, prenom: null, roles, supplee: [],
    droits: new Set(droits) as Compte["droits"], profils: new Set(),
  });
  const d: PorteeDossier = { demandeur_id: "dem", statut: "clos", rolesCircuit: new Set(["evaluateur"]), intervenants: new Set() };
  const ev = compte("ev", "agents", ["documents.produire", "documents.annuler"], ["evaluateur"]);
  const evSansDroit = compte("ev2", "agents", [], ["evaluateur"]);
  const etranger = compte("x", "agents", ["documents.produire", "documents.annuler"], ["inspecteur"]);
  const dem = compte("dem", "usagers");
  const pret = { visibilite: "dossier", etat: "pret", annule: false } as const;

  it("le demandeur voit ce qui lui est adressé, une fois prêt ; jamais l'interne", () => {
    expect(peutVoirDocument(dem, d, pret)).toBe(true);
    expect(peutVoirDocument(dem, d, { ...pret, annule: true })).toBe(true);
    expect(peutVoirDocument(dem, d, { ...pret, etat: "en_preparation" })).toBe(false);
    expect(peutVoirDocument(dem, d, { ...pret, visibilite: "interne" })).toBe(false);
    expect(peutVoirDocument(compte("autre", "usagers"), d, pret)).toBe(false);
    expect(peutVoirDocument(ev, d, { ...pret, visibilite: "interne", etat: "echec" })).toBe(true);
  });
  it("on ne télécharge qu'un document prêt", () => {
    expect(peutTelechargerDocument(ev, d, { ...pret, etat: "en_preparation" })).toBe(false);
    expect(peutTelechargerDocument(dem, d, pret)).toBe(true);
  });
  it("produire et annuler : un agent du dossier qui en a le droit ; une annulation, une fois", () => {
    expect(peutProduireDocument(ev, d)).toBe(true);
    expect(peutProduireDocument(evSansDroit, d)).toBe(false);
    expect(peutProduireDocument(etranger, d)).toBe(false);
    expect(peutProduireDocument(dem, d)).toBe(false);
    expect(peutAnnulerDocument(ev, d, pret)).toBe(true);
    expect(peutAnnulerDocument(ev, d, { ...pret, annule: true })).toBe(false);
    expect(peutAnnulerDocument(ev, d, { ...pret, etat: "en_preparation" })).toBe(false);
    expect(peutAnnulerDocument(evSansDroit, d, pret)).toBe(false);
  });
});

const S3 = process.env.ESSAI_S3_ENDPOINT;
const GOTENBERG = process.env.ESSAI_GOTENBERG;
const d = ESSAI_PG_URL && S3 ? describe : describe.skip;
const JOUR = "2027-01-05";
const ORIGINE = "https://siri.exemple";
const sha = (o: Uint8Array) => createHash("sha256").update(o).digest("hex");
const PDF_FACTICE = new TextEncoder().encode("%PDF-1.7\n% document d'essai\n%%EOF\n");

d("documents d'un dossier (base et stockage réels)", () => {
  const config = { endpoint: S3!, region: "us-east-1", bucket: "siri-essai", cle: "siri-dev", secret: "siri-dev-secret" };
  const s3 = creerStockage(config);
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  let numero = "";
  let dossierId = "";
  const conversions: string[] = [];
  const factice: Convertisseur = async (x) => {
    conversions.push(x.html);
    return PDF_FACTICE;
  };
  const enPanne: Convertisseur = async () => {
    throw new Error("Gotenberg ne répond pas");
  };
  const ctx = (k: string): ContexteDocument => ({ sql, stockage: s3, compte: c[k]!, jour: JOUR, pays: "bj", origine: ORIGINE });

  beforeAll(async () => {
    const admin = new AwsClient({ accessKeyId: config.cle, secretAccessKey: config.secret, service: "s3", region: config.region });
    await admin.fetch(`${config.endpoint}/${config.bucket}`, { method: "PUT" });
    sql = await baseEssai("siri_essai_documents");
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'ev@essai.invalid', 'Évaluateur', 'Un'),
        ('agents', 'sig@essai.invalid', 'Signataire', 'Une'),
        ('agents', 'lecteur@essai.invalid', 'Lecteur', 'Sans droit'),
        ('usagers', 'demandeur@essai.invalid', 'Demandeur', 'Essai'),
        ('usagers', 'autre@essai.invalid', 'Autre', 'Usager')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('evaluateur', 'Évaluateur', 'agent', 'agents'), ('signataire', 'Signataire', 'signataire', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    for (const droit of ["documents.produire", "documents.annuler"]) {
      await sql`insert into role_droit (role_id, droit) values (${r.evaluateur!}, ${droit}), (${r.signataire!}, ${droit})`;
    }
    await sql`
      insert into affectation (compte_id, role_id, debut) values
        (${id.ev!}, ${r.evaluateur!}, '2026-01-01'), (${id.sig!}, ${r.signataire!}, '2026-01-01'),
        (${id.lecteur!}, ${r.evaluateur!}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;
    // Le lecteur tient un rôle du circuit (il lit le dossier) mais n'a aucun droit sur les documents.
    c.lecteur = { ...c.lecteur!, droits: new Set() };

    const [org] = await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle, pays, ville) values (array['titulaire'], 'Laboratoire <Fictif>', 'LF', 'BJ', 'Cotonou')
      returning id`;
    await publierModele(sql, {
      code: "decision_essai", libelle: "Décision d'essai", fonction: "rs", visibilite: "dossier", compteId: null,
      gabarit: "<h1>Décision</h1><p>{{organisation.raison_sociale}} — {{dossier.numero}} — {{dossier.decision}} : {{dossier.motif}}</p>",
    });
    await publierModele(sql, {
      code: "note_interne", libelle: "Note interne", fonction: "transverse", visibilite: "interne", compteId: null,
      gabarit: "<p>Note sur {{dossier.numero}} par {{agent.nom}}</p>",
    });
    await publierModele(sql, {
      code: "inspection_seule", libelle: "Rapport d'inspection", fonction: "ri", visibilite: "dossier", compteId: null,
      gabarit: "<p>{{dossier.numero}}</p>",
    });
    const def = structuredClone(CIRCUIT_ESSAI);
    for (const t of def.transitions) if (t.action === "rejeter" || t.action === "accorder") t.documents = ["decision_essai"];
    await publierCircuit(sql, { code: "essai", fonction: "rs", libelle: "Circuit d'essai", definition: def, compteId: null });
    const o = await ouvrirDossier(sql, {
      circuitCode: "essai", objet: "Produit fictif", demandeurId: id.demandeur!, organisationId: org!.id, dateDepot: "2027-01-04", compteId: id.ev!,
    });
    numero = o.numero;
    dossierId = o.id;
  });

  afterAll(async () => {
    await sql?.end();
  });

  const fiche = async () => (await chargerFiche(sql, numero))!;

  it("un modèle se contrôle à la publication et se versionne", async () => {
    await expect(
      publierModele(sql, { code: "mauvais", libelle: "x", fonction: "rs", visibilite: "dossier", gabarit: "<script></script>", compteId: null }),
    ).rejects.toThrow(/Modèle refusé/);
    const v2 = await publierModele(sql, {
      code: "decision_essai", libelle: "Décision d'essai", fonction: "rs", visibilite: "dossier", compteId: null,
      gabarit: "<h1>Décision</h1><p>{{organisation.raison_sociale}} — {{dossier.numero}} — {{dossier.decision}} : {{dossier.motif}}</p><p>v2</p>",
    });
    expect(v2.numero).toBe(2);
    await expect(sql`update modele_version set gabarit = 'x' where modele_id = ${v2.modeleId}`).rejects.toThrow();
  });

  it("un circuit qui cite un modèle inconnu est refusé", async () => {
    const def = structuredClone(CIRCUIT_ESSAI);
    def.transitions[0]!.documents = ["inconnu"];
    await expect(publierCircuit(sql, { code: "essai2", fonction: "rs", libelle: "x", definition: def, compteId: null })).rejects.toThrow(/inconnu/);
  });

  let decisionId = "";

  it("franchir une étape qui le prévoit inscrit le document, journalisé avec la transition", async () => {
    await franchir(sql, { dossierId, etapeLue: "recevabilite", action: "recevable", compteId: id.ev!, jour: JOUR, autoriser: () => true });
    // Sans pays ni adresse publique, pas de document (le lien de vérification serait faux).
    await expect(
      franchir(sql, { dossierId, etapeLue: "decision", action: "rejeter", motif: "Dossier incomplet", compteId: id.sig!, jour: JOUR, autoriser: () => true }),
    ).rejects.toThrow(/pays et origine/);
    const r = await franchir(sql, {
      dossierId, etapeLue: "decision", action: "rejeter", motif: "Données de stabilité <insuffisantes>", compteId: id.sig!, jour: JOUR,
      autoriser: () => true, pays: "bj", origine: ORIGINE,
    });
    expect(r.etape).toBe("rejete");
    expect(r.documents).toHaveLength(1);
    decisionId = r.documents[0]!;
    const [doc] = await sql<{ numero: string; etat: string; titre: string; code_verification: string; donnees: { valeurs: Record<string, string>; verification: string } }[]>`
      select numero, etat, titre, code_verification, donnees from document where id = ${decisionId}`;
    expect(doc).toMatchObject({ numero: "DOC-2027-00001", etat: "en_preparation", titre: "Décision d'essai" });
    expect(doc!.donnees.verification).toBe(`${ORIGINE}/verifier/${doc!.code_verification}`);
    expect(doc!.donnees.valeurs).toMatchObject({
      "dossier.numero": numero, "dossier.decision": "Rejeter", "dossier.motif": "Données de stabilité <insuffisantes>",
      "organisation.raison_sociale": "Laboratoire <Fictif>", "agent.nom": "Une Signataire", "document.date": "05/01/2027",
    });
    const ev = await sql<{ action: string }[]>`
      select action from evenement where entite_id = ${dossierId} order by id desc limit 2`;
    expect(ev.map((x) => x.action)).toEqual(["document_genere", "transition"]);
  });

  it("en préparation, le document n'existe pas encore pour le demandeur ni pour la vérification", async () => {
    expect(await documentsVisibles(sql, c.demandeur!, await fiche())).toEqual([]);
    const [ligne] = await sql<{ code_verification: string }[]>`select code_verification from document where id = ${decisionId}`;
    const code = ligne!.code_verification;
    expect(await verifierDocument(sql, code)).toMatchObject({ etat: "en_preparation", sha256: null });
    await expect(preparerTelechargementDocument(ctx("ev"), decisionId)).rejects.toThrow(/en cours de production/);
  });

  it("la production fige le PDF, son empreinte et son emplacement ; elle ne se rejoue pas", async () => {
    expect(await produireDocument(sql, s3, factice, "bj", decisionId)).toBe("pret");
    expect(await produireDocument(sql, s3, factice, "bj", decisionId)).toBe("deja");
    expect(conversions).toHaveLength(1);
    // Le modèle est rempli avec les valeurs échappées, la version du jour de la demande (v2).
    expect(conversions[0]).toContain("Laboratoire &lt;Fictif&gt;");
    expect(conversions[0]).toContain("Données de stabilité &lt;insuffisantes&gt;");
    expect(conversions[0]).toContain("<p>v2</p>");
    const [doc] = await sql<{ sha256: string; cle_stockage: string; nom_fichier: string; taille: string }[]>`
      select sha256, cle_stockage, nom_fichier, taille from document where id = ${decisionId}`;
    expect(doc!.sha256).toBe(sha(PDF_FACTICE));
    expect(Number(doc!.taille)).toBe(PDF_FACTICE.length);
    expect(doc!.nom_fichier).toBe("Décision d'essai DOC-2027-00001.pdf");
    expect(sha((await s3.lire(doc!.cle_stockage))!)).toBe(sha(PDF_FACTICE));
    // Le demandeur est prévenu une fois que le document est prêt, pas avant ni deux fois.
    const avis = await sql<{ type: string; titre: string }[]>`
      select type, titre from notification where compte_id = ${id.demandeur!} and type = 'document'`;
    expect(avis).toEqual([{ type: "document", titre: `Nouveau document · ${numero}` }]);
  });

  it("un document produit ne se modifie ni ne s'efface, même avec un accès direct à la base", async () => {
    await expect(sql`update document set titre = 'Autre' where id = ${decisionId}`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`update document set sha256 = ${"0".repeat(64)} where id = ${decisionId}`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`delete from document where id = ${decisionId}`).rejects.toThrow(/ne s'efface pas/);
    // Les lettres de l'inspection (0016) le référencent : Postgres refuse d'abord la troncature simple ;
    // en cascade, les triggers de troncature la refusent.
    await expect(sql`truncate document`).rejects.toThrow(/ne s'efface pas|referenced in a foreign key constraint/);
    await expect(sql`truncate document cascade`).rejects.toThrow(/ne s'efface(nt)? pas/);
  });

  it("le demandeur voit et télécharge la décision ; un autre usager, rien", async () => {
    const vus = await documentsVisibles(sql, c.demandeur!, await fiche());
    expect(vus).toMatchObject([{ id: decisionId, telechargeable: true, annulable: false }]);
    const t = await preparerTelechargementDocument(ctx("demandeur"), decisionId);
    expect(t.url).toMatch(/X-Amz-Expires=60/);
    expect(new URL(t.url).searchParams.get("response-content-disposition")).toMatch(/attachment/);
    await expect(preparerTelechargementDocument(ctx("autre"), decisionId)).rejects.toThrow(/Introuvable/);
    const [ev] = await sql<{ details: { document: string } }[]>`
      select details from evenement where action = 'telechargement' and compte_id = ${id.demandeur!}`;
    expect(ev!.details.document).toBe("DOC-2027-00001");
  });

  let noteId = "";

  it("production à la demande : modèles de la fonction et transverses, droit requis", async () => {
    await expect(produireALaDemande(ctx("demandeur"), numero, "note_interne")).rejects.toThrow(/Introuvable/);
    await expect(produireALaDemande(ctx("lecteur"), numero, "note_interne")).rejects.toThrow(/Introuvable/);
    await expect(produireALaDemande(ctx("ev"), numero, "inspection_seule")).rejects.toThrow(/pas disponible/);
    const r = await produireALaDemande(ctx("ev"), numero, "note_interne");
    expect(r.numero).toBe("DOC-2027-00002");
    noteId = r.id;
    // Gotenberg en panne : le document reste en préparation, puis passe en échec après ESSAIS_MAX essais.
    for (let n = 1; n < ESSAIS_MAX; n++) expect(await produireDocument(sql, s3, enPanne, "bj", noteId)).toBe("en_preparation");
    expect(await produireDocument(sql, s3, enPanne, "bj", noteId)).toBe("echec");
    const [doc] = await sql<{ etat: string; essais: number; erreur: string; code_verification: string }[]>`
      select etat, essais, erreur, code_verification from document where id = ${noteId}`;
    expect(doc).toMatchObject({ etat: "echec", essais: ESSAIS_MAX, erreur: "Gotenberg ne répond pas" });
    expect(await verifierDocument(sql, doc!.code_verification)).toBeNull();
    const [ev] = await sql<{ action: string }[]>`select action from evenement order by id desc limit 1`;
    expect(ev!.action).toBe("document_echec");
    // L'agent qui l'a demandé est prévenu de l'échec ; une note interne ne notifie jamais le demandeur.
    const echecs = await sql<{ compte_id: string }[]>`select compte_id from notification where type = 'document_echec'`;
    expect(echecs.map((x) => x.compte_id)).toEqual([id.ev!]);
    const [docs] = await sql<{ n: number }[]>`select count(*)::int as n from notification where compte_id = ${id.demandeur!} and type = 'document'`;
    expect(docs!.n).toBe(1);
    // La note interne n'existe pas pour le demandeur.
    expect((await documentsVisibles(sql, c.demandeur!, await fiche())).map((x) => x.id)).toEqual([decisionId]);
    expect((await documentsVisibles(sql, c.ev!, await fiche())).map((x) => x.id)).toEqual([noteId, decisionId]);
    // Rien ne reste en attente pour la cron.
    expect(await produireEnAttente(sql, s3, factice, "bj")).toEqual({ prets: 0, echecs: 0, restants: 0 });
  });

  it("annuler : motif exigé, une seule fois, et la vérification publique le dit", async () => {
    await expect(annulerDocument(ctx("demandeur"), decisionId, "Erreur de saisie")).rejects.toThrow(/Introuvable/);
    await expect(annulerDocument(ctx("lecteur"), decisionId, "Erreur de saisie")).rejects.toThrow(/Introuvable/);
    await expect(annulerDocument(ctx("ev"), decisionId, " ")).rejects.toThrow(/motif/);
    await expect(annulerDocument(ctx("ev"), noteId, "Erreur de saisie")).rejects.toThrow(/pas encore été produit/);
    await annulerDocument(ctx("ev"), decisionId, "Erreur de saisie du titulaire");
    await expect(annulerDocument(ctx("ev"), decisionId, "Encore")).rejects.toThrow(/déjà annulé/);
    await expect(sql`update document set annule_le = null, motif_annulation = null, annule_par = null where id = ${decisionId}`).rejects.toThrow();
    const [ligne] = await sql<{ code_verification: string }[]>`select code_verification from document where id = ${decisionId}`;
    const code = ligne!.code_verification;
    const v = await verifierDocument(sql, code);
    expect(v).toMatchObject({ numero: "DOC-2027-00001", titre: "Décision d'essai", date: "05/01/2027", etat: "annule", sha256: sha(PDF_FACTICE) });
    expect(Object.keys(v!).sort()).toEqual(["annuleLe", "date", "etat", "numero", "sha256", "titre"]);
    // Toujours visible et téléchargeable par le demandeur, marqué annulé.
    expect(await documentsVisibles(sql, c.demandeur!, await fiche())).toMatchObject([{ id: decisionId, motifAnnulation: "Erreur de saisie du titulaire" }]);
    expect(await verifierDocument(sql, "ABCD-EFGH-JKMN")).toBeNull();
  });

  it("le journal reste intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });

  (GOTENBERG ? it : it.skip)("Gotenberg produit un PDF/A", async () => {
    const r = await produireALaDemande(ctx("ev"), numero, "note_interne");
    expect(await produireDocument(sql, s3, gotenberg(GOTENBERG!), "bj", r.id)).toBe("pret");
    const [doc] = await sql<{ cle_stockage: string }[]>`select cle_stockage from document where id = ${r.id}`;
    const pdf = Buffer.from((await s3.lire(doc!.cle_stockage))!);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.toString("latin1")).toMatch(/pdfaid:part/);
  });
});
