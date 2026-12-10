import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "@/lib/base";
import type { Courriel, Expediteur } from "@/lib/courriel";
import { verifierJournal } from "@/lib/journal";
import { franchir, ouvrirDossier, publierCircuit } from "@/modules/circuits/moteur";
import {
  cheminDe,
  envoyerCourriels,
  libelleDe,
  lireNotification,
  listeNotifications,
  niveauDe,
  rendreCourriel,
  resumeNotifications,
  toutLire,
} from "@/modules/notifications/notifications";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_ESSAI } from "@/tests/donnees-essai";

// Notifications : la cloche (lecture, appartenance au seul destinataire), les
// avis du circuit au demandeur, et le courriel récapitulatif (une fois par
// notification, rien de marqué si le serveur refuse, journalisé).

const ORIGINE = "https://siri.exemple";
const P = { agence: "Agence fictive", origine: ORIGINE, fuseau: "Africa/Porto-Novo" };

describe("présentation des notifications", () => {
  it("donne un niveau, un lien et un libellé", () => {
    expect(niveauDe("depassement")).toBe("crit");
    expect(niveauDe("document_echec")).toBe("crit");
    expect(niveauDe("relance")).toBe("warn");
    expect(niveauDe("action_demandeur")).toBe("warn");
    expect(niveauDe("message")).toBe("info");
    expect(niveauDe("signalement_retard")).toBe("crit");
    expect(cheminDe("agents", "RS-2027-00001")).toBe("/dossiers/RS-2027-00001");
    expect(cheminDe("usagers", "RS-2027-00001")).toBe("/mon-espace/RS-2027-00001");
    expect(cheminDe("agents", null)).toBe("/notifications");
    // Une notification hors dossier (signalement) porte son propre lien, qui prime.
    expect(cheminDe("agents", null, "/inspection/signalements/2026-001")).toBe("/inspection/signalements/2026-001");
    expect(libelleDe("Nouvelle pièce · RS-2027-00001", "RS-2027-00001")).toBe("Nouvelle pièce");
    expect(libelleDe("Nouvelle pièce · RS-2027-00001", null)).toBe("Nouvelle pièce · RS-2027-00001");
    expect(libelleDe("Autre chose", "RS-2027-00001")).toBe("Autre chose");
  });

  it("rend un courriel sans contenu de dossier, échappé, plafonné à dix lignes", () => {
    const un = rendreCourriel({
      ...P, prenom: "Awa", nom: "Essai", espace: "usagers",
      notifications: [{ titre: "Décision rendue · RS-2027-00001", numero: "RS-2027-00001", creeLe: new Date("2027-01-05T09:30:00Z") }],
    });
    expect(un.sujet).toBe("SIRI · Décision rendue · RS-2027-00001");
    expect(un.texte).toContain("Bonjour Awa,");
    expect(un.texte).toContain(`${ORIGINE}/mon-espace/RS-2027-00001`);
    expect(un.texte).toContain("05/01/2027");
    expect(un.html).toContain(`href="${ORIGINE}/notifications"`);

    const douze = rendreCourriel({
      ...P, prenom: null, nom: "Agent <b>", espace: "agents",
      notifications: Array.from({ length: 12 }, (_, i) => ({ titre: `Titre <${i}>`, numero: null, creeLe: new Date() })),
    });
    expect(douze.sujet).toBe("SIRI · 12 nouvelles notifications");
    expect(douze.texte).toContain("Bonjour Agent <b>,");
    expect(douze.texte).toContain("et 2 autres notifications");
    expect(douze.texte).not.toContain("Titre <10>");
    expect(douze.html).toContain("Agent &lt;b&gt;");
    expect(douze.html).toContain("Titre &lt;9&gt;");
    expect(douze.html).not.toContain("<b>,");
    expect(douze.html).not.toContain("undefined");
  });
});

describe.skipIf(!ESSAI_PG_URL)("notifications en base", () => {
  let sql: Sql;
  const id: Record<string, string> = {};
  const JOUR = "2027-01-05";

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_notifications");
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'ev@essai.invalid', 'Évaluateur', 'Un'),
        ('usagers', 'demandeur@essai.invalid', 'Demandeur', 'Awa'),
        ('usagers', 'autre@essai.invalid', 'Autre', 'Usager'),
        ('usagers', 'parti@essai.invalid', 'Parti', 'Compte')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    const [org] = await sql<{ id: string }[]>`
      insert into organisation (types, raison_sociale, sigle, pays, ville) values (array['titulaire'], 'Laboratoire fictif', 'LF', 'BJ', 'Cotonou')
      returning id`;
    await publierCircuit(sql, { code: "essai", fonction: "rs", libelle: "Circuit d'essai", definition: CIRCUIT_ESSAI, compteId: null });
    const o = await ouvrirDossier(sql, {
      circuitCode: "essai", objet: "Produit fictif", demandeurId: id.demandeur!, organisationId: org!.id, dateDepot: "2027-01-04", compteId: id.ev!,
    });
    id.dossier = o.id;
    id.numero = o.numero;
  });

  afterAll(async () => {
    await sql?.end();
  });

  const franchit = (etapeLue: string, action: string, compteId: string, motif?: string) =>
    franchir(sql, { dossierId: id.dossier!, etapeLue, action, motif, compteId, jour: JOUR, autoriser: () => true });

  it("le demandeur est prévenu quand on attend de lui, et à la décision, sans l'issue", async () => {
    await franchit("recevabilite", "demander", id.ev!, "Pièce manquante");
    let r = await resumeNotifications(sql, id.demandeur!);
    expect(r.nonLues).toBe(1);
    expect(r.dernieres[0]).toMatchObject({ type: "action_demandeur", niveau: "warn", numero: id.numero, libelle: "Action attendue de votre part" });

    // Son propre geste ne le notifie pas ; l'étape suivante est chez l'agence.
    await franchit("complements", "repondre", id.demandeur!);
    await franchit("recevabilite", "recevable", id.ev!);
    expect((await resumeNotifications(sql, id.demandeur!)).nonLues).toBe(1);

    await franchit("decision", "rejeter", id.ev!, "Motif interne");
    r = await resumeNotifications(sql, id.demandeur!);
    expect(r.nonLues).toBe(2);
    expect(r.dernieres[0]).toMatchObject({ type: "decision", titre: `Décision rendue · ${id.numero}` });
    expect(JSON.stringify(r)).not.toMatch(/Rejet|Motif/);
  });

  it("une notification n'est lue que par son destinataire", async () => {
    const [n] = await listeNotifications(sql, id.demandeur!);
    expect(await lireNotification(sql, id.autre!, n!.id)).toBeNull();
    expect(await lireNotification(sql, id.demandeur!, "pas-un-identifiant")).toBeNull();
    expect((await resumeNotifications(sql, id.demandeur!)).nonLues).toBe(2);

    expect(await lireNotification(sql, id.demandeur!, n!.id)).toEqual({ numero: id.numero, lien: null });
    const [lue] = await sql<{ lue_le: Date }[]>`select lue_le from notification where id = ${n!.id}`;
    // Relire ne change pas l'heure de lecture.
    await lireNotification(sql, id.demandeur!, n!.id);
    const [relue] = await sql<{ lue_le: Date }[]>`select lue_le from notification where id = ${n!.id}`;
    expect(relue!.lue_le).toEqual(lue!.lue_le);

    expect(await listeNotifications(sql, id.demandeur!, { nonLuesSeules: true })).toHaveLength(1);
    expect(await toutLire(sql, id.demandeur!)).toBe(1);
    expect((await resumeNotifications(sql, id.demandeur!)).nonLues).toBe(0);
    expect(await listeNotifications(sql, id.demandeur!)).toHaveLength(2);
  });

  it("le courriel récapitule les non lues, une seule fois, et se journalise", async () => {
    const titre = (t: string) => `${t} · ${id.numero}`;
    await sql`
      insert into notification (compte_id, dossier_id, type, titre, cree_le) values
        (${id.demandeur!}, ${id.dossier!}, 'piece', ${titre("Nouvelle pièce")}, now()),
        (${id.demandeur!}, ${id.dossier!}, 'message', ${titre("Nouveau message")}, now()),
        (${id.ev!}, ${id.dossier!}, 'depassement', ${titre("Délai dépassé")}, now()),
        (${id.ev!}, ${id.dossier!}, 'relance', ${titre("Ancienne")}, now() - interval '8 days'),
        (${id.parti!}, ${id.dossier!}, 'message', ${titre("Compte fermé")}, now())`;
    await sql`update compte set actif = false where id = ${id.parti!}`;

    const partis: Courriel[] = [];
    const envoyer: Expediteur = async (c) => {
      partis.push(c);
    };
    const bilan = await envoyerCourriels(sql, envoyer, P);
    expect(bilan).toMatchObject({ comptes: 2, notifications: 3, echecs: 0, nonConfigure: false, interrompu: false });
    const a = Object.fromEntries(partis.map((c) => [c.a, c]));
    expect(Object.keys(a).sort()).toEqual(["demandeur@essai.invalid", "ev@essai.invalid"]);
    expect(a["demandeur@essai.invalid"]!.sujet).toBe("SIRI · 2 nouvelles notifications");
    expect(a["ev@essai.invalid"]!.sujet).toBe(`SIRI · Délai dépassé · ${id.numero}`);
    expect(a["ev@essai.invalid"]!.texte).toContain(`${ORIGINE}/dossiers/${id.numero}`);
    expect(a["ev@essai.invalid"]!.texte).not.toContain("Ancienne");

    // Rejouable : rien ne repart.
    expect(await envoyerCourriels(sql, envoyer, P)).toMatchObject({ comptes: 0, notifications: 0 });
    expect(partis).toHaveLength(2);

    // Envoyé ne veut pas dire lu : la cloche les montre toujours.
    expect((await resumeNotifications(sql, id.demandeur!)).nonLues).toBe(2);

    const j = await sql<{ details: { nombre: number; types: string[] } }[]>`
      select details from evenement where action = 'notification_courriel' order by id`;
    expect(j.map((x) => x.details.nombre).sort()).toEqual([1, 2]);
    expect(j.flatMap((x) => x.details.types).sort()).toEqual(["depassement", "message", "piece"]);
  });

  it("un refus du serveur ne marque rien, et trois de suite arrêtent le passage", async () => {
    await sql`update compte set actif = true where id = ${id.parti!}`;
    await sql`
      insert into notification (compte_id, dossier_id, type, titre) values
        (${id.demandeur!}, ${id.dossier!}, 'message', 'Encore un message'),
        (${id.autre!}, null, 'message', 'Pour un autre'),
        (${id.ev!}, ${id.dossier!}, 'attribution', 'Dossier attribué')`;
    let essais = 0;
    const refus: Expediteur = async () => {
      essais++;
      throw new Error("550 boîte inconnue");
    };
    const bilan = await envoyerCourriels(sql, refus, P);
    expect(bilan).toMatchObject({ comptes: 0, notifications: 0, echecs: 3, interrompu: true });
    expect(essais).toBe(3);
    const [attente] = await sql<{ n: number }[]>`
      select count(*)::int as n from notification where courriel_envoye_le is null and lue_le is null and cree_le > now() - interval '7 days'`;
    expect(attente!.n).toBe(4);

    expect(await envoyerCourriels(sql, null, P)).toMatchObject({ nonConfigure: true, comptes: 0 });
    const ok = await envoyerCourriels(sql, async () => {}, P);
    expect(ok).toMatchObject({ comptes: 4, notifications: 4, echecs: 0 });
  });

  it("laisse le journal intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
