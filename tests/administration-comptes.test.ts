import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { TOUS_LES_DROITS } from "@/lib/droits";
import { verifierJournal } from "@/lib/journal";
import type { EtatIdentite, Identites } from "@/lib/keycloak-admin";
import {
  ajouterAffectation,
  ajouterSuppleance,
  arreterSuppleance,
  basculerCompte,
  ficheCompte,
  listeComptes,
  ouvrirCompte,
  reglerIdentite,
  synchroniserIdentite,
  terminerAffectation,
} from "@/modules/administration/comptes";
import type { Auteur } from "@/modules/referentiels/saisie";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Comptes des agents : ouverture avec identité Keycloak, affectations datées,
// suppléances, désactivation. Rien ne s'efface (sauf ce qui n'a pas commencé),
// et SIRI ne perd jamais son dernier administrateur des rôles.

const JOUR = "2027-01-05";
const HIER = "2027-01-04";

/** Keycloak factice : retient les appels, répond ce qu'on lui dit. */
function faux(reponse: EtatIdentite = "creee") {
  const appels: string[] = [];
  const identites: Identites = {
    assurer: async (p) => {
      appels.push(`assurer ${p.courriel} ${p.prenom ?? ""} ${p.nom}`);
      return reponse;
    },
    basculer: async (courriel, actif) => {
      appels.push(`basculer ${courriel} ${actif}`);
      return actif ? "reactivee" : "desactivee";
    },
  };
  return { identites, appels };
}

describe.skipIf(!ESSAI_PG_URL)("comptes en base", () => {
  let sql: Sql;
  let qui: Auteur;
  let afi: string;
  let koffi: string;

  const journal = async (entite: string) => {
    const [e] = await sql<{ action: string; details: Record<string, unknown> }[]>`
      select action, details from evenement where entite = ${entite} order by id desc limit 1`;
    return e!;
  };
  const droitsDe = async (compteId: string, jour = JOUR) => {
    const c = await chargerCompte(sql, "bj", compteId, jour);
    return c ? [...c.droits].sort() : null;
  };

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_admin_comptes");
    const [admin] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('agents', 'comptes@essai.invalid', 'Administratrice', 'Une') returning id`;
    const [r] = await sql<{ id: string }[]>`
      insert into role (code, libelle, profil, espace) values ('administrateur', 'Administrateur', 'administration', 'agents') returning id`;
    for (const d of TOUS_LES_DROITS) await sql`insert into role_droit (role_id, droit) values (${r!.id}, ${d})`;
    await sql`insert into affectation (compte_id, role_id, debut) values (${admin!.id}, ${r!.id}, '2026-01-01')`;
    const [e] = await sql<{ id: string }[]>`
      insert into role (code, libelle, profil, espace) values ('evaluateur', 'Évaluateur', 'agent', 'agents') returning id`;
    await sql`insert into role_droit (role_id, droit) values (${e!.id}, 'referentiels.lire')`;
    await sql`insert into role (code, libelle, profil, espace) values ('inspecteur', 'Inspecteur', 'agent', 'agents')`;
    await sql`insert into role (code, libelle, profil, espace, actif) values ('ancien', 'Ancien rôle', 'agent', 'agents', false)`;
    await sql`insert into role (code, libelle, profil, espace) values ('deposant', 'Déposant', 'usager_pro', 'usagers')`;
    await sql`insert into direction (code, libelle) values ('dh', 'Direction de l''homologation')`;
    await sql`insert into direction (code, libelle, actif) values ('vieille', 'Direction dissoute', false)`;
    qui = { compteId: admin!.id, adresseIp: "192.0.2.30" };
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("ouvre un compte avec sa première affectation et son identité Keycloak", async () => {
    const { identites, appels } = faux("creee");
    const r = await ouvrirCompte(
      sql,
      qui,
      { courriel: "  A.Dossou@Agence.BJ ", nom: "Dossou", prenom: "Afi", role: "evaluateur", direction: "dh", debut: JOUR },
      identites,
      JOUR,
    );
    afi = r.id;
    expect(r.keycloak).toBe("creee");
    expect(appels).toEqual(["assurer a.dossou@agence.bj Afi Dossou"]);
    expect(await journal("compte")).toMatchObject({
      action: "creation",
      details: { courriel: "a.dossou@agence.bj", role: "evaluateur", direction: "dh", debut: JOUR, keycloak: "creee" },
    });
    expect(await droitsDe(afi)).toEqual(["referentiels.lire"]);
    const [l] = await listeComptes(sql, JOUR, { q: "dossou" });
    expect(l).toMatchObject({ courriel: "a.dossou@agence.bj", actif: true, rattache: false, roles: ["Évaluateur (Direction de l'homologation)"] });

    const k = await ouvrirCompte(
      sql,
      qui,
      { courriel: "k.agbo@agence.bj", nom: "Agbo", prenom: "", role: "inspecteur", direction: "", debut: JOUR },
      faux("non_configure").identites,
      JOUR,
    );
    koffi = k.id;
    expect(k.keycloak).toBe("non_configure");
    expect((await listeComptes(sql, JOUR, { q: "agbo" }))[0]).toMatchObject({ prenom: null, roles: ["Inspecteur"] });
  });

  it("refuse une adresse déjà prise, un rôle retiré ou d'usager, une direction dissoute, une date passée", async () => {
    const { identites, appels } = faux();
    const base = { courriel: "x.y@agence.bj", nom: "Y", prenom: "X", role: "evaluateur", direction: "", debut: JOUR };
    await expect(ouvrirCompte(sql, qui, { ...base, courriel: "A.DOSSOU@agence.bj" }, identites, JOUR)).rejects.toThrow(
      "Un compte existe déjà à cette adresse (Dossou) : ouvrez sa fiche.",
    );
    await expect(ouvrirCompte(sql, qui, { ...base, courriel: "pas-une-adresse" }, identites, JOUR)).rejects.toThrow("Adresse électronique invalide");
    await expect(ouvrirCompte(sql, qui, { ...base, role: "ancien" }, identites, JOUR)).rejects.toThrow("Ce rôle n'existe plus ou a été retiré");
    await expect(ouvrirCompte(sql, qui, { ...base, role: "deposant" }, identites, JOUR)).rejects.toThrow("Ce rôle n'existe plus ou a été retiré");
    await expect(ouvrirCompte(sql, qui, { ...base, direction: "vieille" }, identites, JOUR)).rejects.toThrow("Cette direction n'existe plus");
    await expect(ouvrirCompte(sql, qui, { ...base, debut: HIER }, identites, JOUR)).rejects.toThrow("avant aujourd'hui");
    expect(appels).toEqual([]);
    const [x] = await sql<{ n: number }[]>`select count(*)::int as n from compte where courriel = 'x.y@agence.bj'`;
    expect(x!.n).toBe(0);
  });

  it("ajoute, annule et termine des affectations ; les droits suivent les dates", async () => {
    await ajouterAffectation(sql, qui, afi, { role: "inspecteur", direction: "", debut: "2027-02-01", fin: "" }, JOUR);
    expect(await journal("affectation")).toMatchObject({ action: "affectation", details: { operation: "ajout", role: "inspecteur", debut: "2027-02-01" } });
    await expect(ajouterAffectation(sql, qui, afi, { role: "evaluateur", direction: "dh", debut: "2027-03-01", fin: "" }, JOUR)).rejects.toThrow(
      "Il a déjà ce rôle dans cette direction sur ces dates",
    );
    await expect(ajouterAffectation(sql, qui, afi, { role: "inspecteur", direction: "", debut: "2027-02-10", fin: "2027-02-01" }, JOUR)).rejects.toThrow(
      "La fin précède le début",
    );
    // Même rôle, autre direction : permis.
    await ajouterAffectation(sql, qui, afi, { role: "evaluateur", direction: "", debut: JOUR, fin: "2027-01-31" }, JOUR);

    let f = (await ficheCompte(sql, afi, JOUR))!;
    const future = f.affectations.find((a) => a.role === "inspecteur")!;
    expect(future.etat).toBe("a_venir");
    expect(await terminerAffectation(sql, qui, future.id, "", JOUR)).toBe("annulee");
    expect(await journal("affectation")).toMatchObject({ details: { operation: "annulation", role: "inspecteur" } });

    f = (await ficheCompte(sql, afi, JOUR))!;
    expect(f.affectations.map((a) => a.role)).toEqual(["evaluateur", "evaluateur"]);
    const dh = f.affectations.find((a) => a.direction === "dh")!;
    await expect(terminerAffectation(sql, qui, dh.id, "2027-01-02", JOUR)).rejects.toThrow("précède le début");
    await expect(terminerAffectation(sql, qui, dh.id, "2027-01-06", "2027-01-08")).rejects.toThrow("ne peut pas remonter avant hier");
    const toute = f.affectations.find((a) => a.direction === null)!;
    await expect(terminerAffectation(sql, qui, toute.id, "2027-02-15", JOUR)).rejects.toThrow("Pour prolonger une affectation");
    // Commencée aujourd'hui : son dernier jour ne peut pas précéder son début.
    await expect(terminerAffectation(sql, qui, toute.id, HIER, JOUR)).rejects.toThrow("précède le début");
    expect(await terminerAffectation(sql, qui, toute.id, JOUR, JOUR)).toBe("terminee");

    // Terminée ce soir : les droits restent aujourd'hui, plus demain.
    expect(await terminerAffectation(sql, qui, dh.id, JOUR, JOUR)).toBe("terminee");
    expect(await journal("affectation")).toMatchObject({ details: { operation: "fin", fin: JOUR } });
    expect(await droitsDe(afi, JOUR)).toEqual(["referentiels.lire"]);
    expect(await droitsDe(afi, "2027-01-06")).toEqual([]);
    await expect(terminerAffectation(sql, qui, dh.id, JOUR, "2027-01-06")).rejects.toThrow("déjà terminée");
    f = (await ficheCompte(sql, afi, "2027-01-06"))!;
    expect(f.affectations.every((a) => a.etat === "terminee")).toBe(true);
    // Une nouvelle affectation redonne le rôle.
    await expect(ajouterAffectation(sql, qui, afi, { role: "evaluateur", direction: "dh", debut: JOUR, fin: "" }, JOUR)).rejects.toThrow(
      "Il a déjà ce rôle",
    );
    await ajouterAffectation(sql, qui, afi, { role: "evaluateur", direction: "dh", debut: "2027-01-06", fin: "" }, JOUR);
    expect(await droitsDe(afi, "2027-01-06")).toEqual(["referentiels.lire"]);
  });

  it("désigne un suppléant qui exerce les rôles du titulaire pendant ces dates seulement", async () => {
    await expect(
      ajouterSuppleance(sql, qui, afi, { suppleant: afi, debut: JOUR, fin: "2027-01-10", motif: "" }, JOUR),
    ).rejects.toThrow("Un agent ne se supplée pas lui-même.");
    await expect(
      ajouterSuppleance(sql, qui, afi, { suppleant: koffi, debut: HIER, fin: "2027-01-10", motif: "" }, JOUR),
    ).rejects.toThrow("ne peut pas commencer avant aujourd'hui");
    await ajouterSuppleance(sql, qui, afi, { suppleant: koffi, debut: JOUR, fin: "2027-01-10", motif: " Congé annuel " }, JOUR);
    expect(await journal("suppleance")).toMatchObject({ action: "suppleance", details: { operation: "ajout", titulaire: afi, suppleant: koffi, motif: "Congé annuel" } });
    await expect(
      ajouterSuppleance(sql, qui, afi, { suppleant: koffi, debut: "2027-01-08", fin: "2027-01-20", motif: "" }, JOUR),
    ).rejects.toThrow("le supplée déjà sur une partie de ces dates");

    expect(await droitsDe(koffi, JOUR)).toEqual(["referentiels.lire"]);
    expect(await droitsDe(koffi, "2027-01-11")).toEqual([]);

    const f = (await ficheCompte(sql, afi, JOUR))!;
    expect(f.remplace_par).toMatchObject([{ autre_id: koffi, autre: "Agbo", debut: JOUR, fin: "2027-01-10", etat: "en_cours" }]);
    expect((await ficheCompte(sql, koffi, JOUR))!.remplace).toMatchObject([{ autre_id: afi, autre: "Afi Dossou" }]);

    // Une suppléance à venir s'annule ; une suppléance en cours s'arrête hier soir.
    await ajouterSuppleance(sql, qui, afi, { suppleant: koffi, debut: "2027-03-01", fin: "2027-03-05", motif: "" }, JOUR);
    const avenir = (await ficheCompte(sql, afi, JOUR))!.remplace_par.find((s) => s.debut === "2027-03-01")!;
    expect(await arreterSuppleance(sql, qui, avenir.id, JOUR)).toBe("annulee");
    expect(await arreterSuppleance(sql, qui, f.remplace_par[0]!.id, "2027-01-07")).toBe("arretee");
    expect(await journal("suppleance")).toMatchObject({ details: { operation: "fin_anticipee", fin: "2027-01-06" } });
    expect(await droitsDe(koffi, "2027-01-07")).toEqual([]);
    await expect(arreterSuppleance(sql, qui, f.remplace_par[0]!.id, "2027-01-07")).rejects.toThrow("déjà terminée");
  });

  it("désactive un compte (identité Keycloak comprise) et le réactive", async () => {
    const { identites, appels } = faux();
    expect(await basculerCompte(sql, qui, koffi, false, identites, JOUR)).toBe("desactivee");
    expect(appels).toEqual(["basculer k.agbo@agence.bj false"]);
    expect(await journal("compte")).toMatchObject({ action: "desactivation", details: { keycloak: "desactivee" } });
    expect(await droitsDe(koffi)).toBeNull();
    await expect(basculerCompte(sql, qui, koffi, false, identites, JOUR)).rejects.toThrow("Ce compte est déjà désactivé.");
    await expect(ajouterAffectation(sql, qui, koffi, { role: "evaluateur", direction: "", debut: JOUR, fin: "" }, JOUR)).rejects.toThrow(
      "Ce compte est désactivé",
    );
    await expect(synchroniserIdentite(sql, qui, koffi, identites)).rejects.toThrow("Réactivez d'abord le compte.");
    await expect(
      ajouterSuppleance(sql, qui, afi, { suppleant: koffi, debut: "2027-02-01", fin: "2027-02-05", motif: "" }, JOUR),
    ).rejects.toThrow("Ce suppléant n'a plus de compte actif");
    expect((await listeComptes(sql, JOUR, { etat: "desactives" })).map((c) => c.courriel)).toEqual(["k.agbo@agence.bj"]);

    expect(await basculerCompte(sql, qui, koffi, true, identites, JOUR)).toBe("creee");
    expect(appels.at(-1)).toBe("assurer k.agbo@agence.bj  Agbo");
    expect(await journal("compte")).toMatchObject({ action: "maj", details: { operation: "reactivation" } });
    expect(await droitsDe(koffi, "2027-01-07")).toEqual([]); // ses propres rôles, sans la suppléance arrêtée
    expect(await droitsDe(koffi, JOUR)).toEqual(["referentiels.lire"]); // ce jour-là, il suppléait Afi

    expect(await synchroniserIdentite(sql, qui, koffi, faux("echec").identites)).toBe("echec");
    expect(await journal("compte")).toMatchObject({ details: { operation: "identite_keycloak", keycloak: "echec" } });
  });

  it("corrige le nom, jamais l'adresse", async () => {
    await expect(reglerIdentite(sql, qui, afi, { nom: "Dossou", prenom: "Afi" })).rejects.toThrow("Rien n'a changé.");
    await reglerIdentite(sql, qui, afi, { nom: "Dossou-Hounkpè", prenom: "Afi" });
    expect(await journal("compte")).toMatchObject({ action: "maj", details: { changements: { nom: { avant: "Dossou", apres: "Dossou-Hounkpè" } } } });
    await expect(reglerIdentite(sql, qui, afi, { nom: " ", prenom: "" })).rejects.toThrow("Indiquez le nom.");
  });

  it("ne laisse jamais SIRI sans administrateur des rôles", async () => {
    const { identites } = faux();
    await expect(basculerCompte(sql, qui, qui.compteId, false, identites, JOUR)).rejects.toThrow("votre propre compte");
    const [a] = await sql<{ id: string }[]>`
      select a.id from affectation a join role r on r.id = a.role_id where a.compte_id = ${qui.compteId} and r.code = 'administrateur'`;
    await expect(terminerAffectation(sql, qui, a!.id, JOUR, JOUR)).rejects.toThrow("dernier administrateur des rôles");

    // Un second administrateur, d'abord temporaire : il ne compte pas.
    const b = await ouvrirCompte(
      sql,
      qui,
      { courriel: "second@agence.bj", nom: "Second", prenom: "", role: "administrateur", direction: "", debut: JOUR },
      identites,
      JOUR,
    );
    const autre = { compteId: b.id, adresseIp: null };
    const ab = (await ficheCompte(sql, b.id, JOUR))!.affectations[0]!;
    await terminerAffectation(sql, qui, ab.id, "2027-06-30", JOUR);
    await expect(basculerCompte(sql, autre, qui.compteId, false, identites, JOUR)).rejects.toThrow("dernier administrateur des rôles");

    await ajouterAffectation(sql, qui, b.id, { role: "administrateur", direction: "dh", debut: JOUR, fin: "" }, JOUR);
    expect(await terminerAffectation(sql, qui, a!.id, JOUR, JOUR)).toBe("terminee");
    // Désormais le second est le dernier : on ne peut ni le désactiver, ni terminer son affectation.
    await expect(basculerCompte(sql, qui, b.id, false, identites, JOUR)).rejects.toThrow("dernier administrateur des rôles");
    const ab2 = (await ficheCompte(sql, b.id, JOUR))!.affectations.find((x) => x.direction === "dh")!;
    await expect(terminerAffectation(sql, autre, ab2.id, JOUR, JOUR)).rejects.toThrow("dernier administrateur des rôles");
  });

  it("garde un journal intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
