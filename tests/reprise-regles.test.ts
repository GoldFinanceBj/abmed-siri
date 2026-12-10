import { describe, expect, it } from "vitest";
import {
  classer,
  cleOrganisation,
  coder,
  compter,
  decoder,
  lire,
  lireCsv,
  lireDate,
  lirePays,
  lignesRapport,
  modele,
  normaliserEntete,
  separateurDe,
  valeursComparees,
  type DonneesAmm,
  type DonneesEtablissement,
  type Lecture,
  type Listes,
} from "@/modules/reprise/regles";

// Reprise des données : lecture du CSV, colonnes reconnues, contrôles ligne
// par ligne, doublons, comparaison avec SIRI (sans base).

const JOUR = "2026-12-10";
const LISTES: Listes = {
  categorie_etablissement: [
    { code: "OFFICINE", libelle: "Officine", actif: true },
    { code: "GROSSISTE", libelle: "Grossiste-répartiteur", actif: true },
    { code: "DEPOT", libelle: "Dépôt pharmaceutique", actif: false },
  ],
  forme: [
    { code: "COMPRIME", libelle: "Comprimé", actif: true },
    { code: "COMPRIME_PELLICULE", libelle: "Comprimé pelliculé", actif: true },
    { code: "SIROP", libelle: "Sirop", actif: true },
  ],
  voie: [{ code: "ORALE", libelle: "Orale", actif: true }],
  unite: [
    { code: "mg", libelle: "mg", actif: true },
    { code: "ug", libelle: "µg", actif: true },
    { code: "mg_ml", libelle: "mg/ml", actif: true },
  ],
};
const octets = (t: string) => new TextEncoder().encode(t);
const lecture = (nature: "amm" | "etablissements", t: string) => {
  const r = lire(nature, octets(t), LISTES, JOUR);
  if ("erreur" in r) throw new Error(r.erreur);
  return r as Lecture;
};
const messages = (l: { anomalies: { message: string }[] }) => l.anomalies.map((a) => a.message).join(" | ");

describe("lecture du fichier", () => {
  it("décode l'UTF-8 (BOM retiré), sinon le Windows-1252 d'Excel ; refuse ce qui n'est pas du texte", () => {
    expect(decoder(octets("﻿Numéro;Nom"))).toEqual({ texte: "Numéro;Nom", encodage: "utf-8" });
    const ansi = new Uint8Array([0x4e, 0x75, 0x6d, 0xe9, 0x72, 0x6f]); // « Numéro » en Windows-1252
    expect(decoder(ansi)).toEqual({ texte: "Numéro", encodage: "windows-1252" });
    expect(decoder(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]))).toBeNull();
  });

  it("devine le séparateur de l'en-tête et lit les guichets entre guillemets", () => {
    expect(separateurDe("a;b;c\n1,2;3")).toBe(";");
    expect(separateurDe("a,b,\"c;d\"\n")).toBe(",");
    expect(separateurDe("a\tb\tc")).toBe("\t");
    expect(lireCsv('a;"b ""c"";\nd";e\r\n1;2;3', ";")).toEqual([
      ["a", 'b "c";\nd', "e"],
      ["1", "2", "3"],
    ]);
  });

  it("reconnaît les en-têtes usuels, quel que soit leur libellé", () => {
    expect(normaliserEntete("N° d'AMM")).toBe("n_amm");
    expect(normaliserEntete("Date d’expiration")).toBe("date_expiration");
    expect(normaliserEntete("  Dénomination commerciale ")).toBe("denomination_commerciale");
    const l = lecture("amm", "N° AMM;Spécialité;Principe actif;Labo;Colonne libre\nX-1;Produit;Paracétamol;Labo Fictif;z");
    expect(l.colonnes.reconnues.map((c) => c.champ)).toEqual(["numero", "nom", "dci", "titulaire"]);
    expect(l.colonnes.ignorees).toEqual(["Colonne libre"]);
  });

  it("refuse un fichier sans colonne requise, sans ligne ou illisible, en disant quoi faire", () => {
    expect(lire("amm", octets("Nom;DCI\nA;B"), LISTES, JOUR)).toEqual({ erreur: "Colonne manquante : Numéro d'AMM. Partez du modèle de fichier." });
    expect(lire("amm", octets("Numéro AMM;Nom\n;;\n"), LISTES, JOUR)).toEqual({ erreur: "Le fichier n'a aucune ligne sous l'en-tête." });
    expect(lire("amm", octets("x;y\n1;2"), LISTES, JOUR)).toMatchObject({ erreur: expect.stringContaining("Aucune colonne reconnue") });
    expect(lire("etablissements", new Uint8Array([0, 1, 2]), LISTES, JOUR)).toMatchObject({ erreur: expect.stringContaining("CSV") });
  });

  it("lit les dates JJ/MM/AAAA, AAAA-MM-JJ et les numéros de jour d'Excel ; signale les autres", () => {
    expect(lireDate("15/03/2019")).toBe("2019-03-15");
    expect(lireDate("5.3.2019")).toBe("2019-03-05");
    expect(lireDate("2019-03-15")).toBe("2019-03-15");
    expect(lireDate("2019-03-15 00:00:00")).toBe("2019-03-15");
    expect(lireDate("45000")).toBe("2023-03-15");
    expect(lireDate("")).toBeNull();
    expect(lireDate("31/02/2020")).toBeUndefined();
    expect(lireDate("mars 2019")).toBeUndefined();
  });

  it("rapproche les codes des listes par code ou libellé, et les pays par code ou nom", () => {
    expect(coder(LISTES.forme, "comprimé pelliculé")?.code).toBe("COMPRIME_PELLICULE");
    expect(coder(LISTES.forme, "SIROP")?.code).toBe("SIROP");
    expect(coder(LISTES.forme, "Comp")).toBeNull(); // deux libellés commencent ainsi
    expect(coder(LISTES.unite, "µg")?.code).toBe("ug");
    expect(lirePays("fr")).toBe("FR");
    expect(lirePays("Côte d'Ivoire")).toBe("CI");
    expect(lirePays("Inde")).toBe("IN");
    expect(lirePays("Atlantide")).toBeNull();
    expect(cleOrganisation("Laboratoires Fictifs S.A.")).toBe(cleOrganisation("LABORATOIRES FICTIFS SA"));
  });
});

describe("contrôles ligne par ligne", () => {
  const ENTETE = "Numéro AMM;Nom;DCI;Dosage;Forme;Voie;Code ATC;Titulaire;Pays titulaire;Date de délivrance;Date d'expiration;Statut";

  it("reprend une AMM complète : substances, dosages, unités, listes", () => {
    const l = lecture("amm", `${ENTETE}\nbj-amm 2019-0042;Amoxi Fictif;Amoxicilline + Acide clavulanique;500 mg + 62,5 mg;Comprimé pelliculé;orale;J01CR02;Labo Fictif SA;France;15/03/2019;14/03/2029;En vigueur`);
    const x = l.lignes[0]!;
    expect(x.anomalies).toEqual([]);
    expect(x.cle).toBe("BJ-AMM 2019-0042");
    expect(x.donnees).toMatchObject({
      numero: "BJ-AMM 2019-0042",
      forme: "COMPRIME_PELLICULE",
      voie: "ORALE",
      code_atc: "J01CR02",
      titulaire_pays: "FR",
      delivree_le: "2019-03-15",
      expire_le: "2029-03-14",
      statut: "valide",
      substances: [
        { dci: "Amoxicilline", dosage: "500", unite: "mg" },
        { dci: "Acide clavulanique", dosage: "62.5", unite: "mg" },
      ],
    });
  });

  it("écarte les lignes sans numéro, aux dates impossibles ou au statut inconnu", () => {
    const l = lecture(
      "amm",
      [
        ENTETE,
        ";Sans numéro;;;;;;;;;;",
        "A-1;Futur;;;;;;;;01/01/2027;;",
        "A-2;Inversé;;;;;;;;01/01/2020;01/01/2019;",
        "A-3;Illisible;;;;;;;;32/13/2020;;",
        "A-4;Statut;;;;;;;;01/01/2020;01/01/2025;Provisoire",
      ].join("\n"),
    );
    const c = classer("amm", l.lignes, new Map(), new Set());
    expect(c.map((x) => x.sort)).toEqual(["ecartee", "ecartee", "ecartee", "ecartee", "ecartee"]);
    expect(messages(c[0]!)).toContain("Numéro d'AMM manquant");
    expect(messages(c[1]!)).toContain("Date de délivrance dans le futur (01/01/2027)");
    expect(messages(c[2]!)).toContain("La date d'expiration (01/01/2019) précède la délivrance (01/01/2020)");
    expect(messages(c[3]!)).toContain("Date de délivrance illisible (« 32/13/2020 »)");
    expect(messages(c[4]!)).toContain("Statut « Provisoire » inconnu");
  });

  it("garde la ligne avec un avertissement : dates manquantes, forme hors liste, ATC mal écrit, dosages incomplets", () => {
    const l = lecture("amm", `${ENTETE}\nA-5;Produit;Paracétamol + Codéine;500 mg;Ovule;Orale;J1;;Atlantide;;;`);
    const c = classer("amm", l.lignes, new Map(), new Set());
    expect(c[0]!.sort).toBe("reprise");
    expect(c[0]!.anomalies.every((a) => a.gravite === "avertissement")).toBe(true);
    const m = messages(c[0]!);
    for (const attendu of [
      "Date de délivrance manquante",
      "Date d'expiration manquante",
      "Forme « Ovule » absente de la liste",
      "Code ATC « J1 » mal écrit",
      "2 DCI pour 1 dosage",
      "Titulaire manquant",
    ]) expect(m).toContain(attendu);
    expect((c[0]!.donnees as DonneesAmm).forme).toBe("Ovule");
    expect((c[0]!.donnees as DonneesAmm).code_atc).toBeNull();
  });

  it("doublons du fichier : identiques, le second est « déjà » ; différents, tous sont écartés", () => {
    const l = lecture(
      "amm",
      [ENTETE, "D-1;Même;X;;;;;Labo;;01/01/2020;01/01/2025;", "D-1;Même;X;;;;;Labo;;01/01/2020;01/01/2025;", "D-2;Un;X;;;;;Labo;;;;", "D-2;Autre;X;;;;;Labo;;;;"].join("\n"),
    );
    const c = classer("amm", l.lignes, new Map(), new Set([cleOrganisation("Labo")]));
    expect(c.map((x) => x.sort)).toEqual(["reprise", "deja", "ecartee", "ecartee"]);
    expect(messages(c[1]!)).toContain("Doublon exact de la ligne 2");
    expect(messages(c[2]!)).toContain("Même numéro que la ligne 5, avec d'autres valeurs");
    expect(compter(c)).toEqual({ lignes: 4, reprise: 1, deja: 1, ecartee: 2, avertissements: 1 });
  });

  it("face à SIRI : mêmes valeurs → déjà ; valeurs différentes → écartée, avec les deux valeurs ; jamais d'écrasement", () => {
    const l = lecture("amm", [ENTETE, "S-1;Produit Un;Paracétamol;;;;J1;Labo Fictif;;01/01/2020;01/01/2025;", "S-2;Produit Deux;;;;;;;;01/01/2020;;"].join("\n"));
    const siri = new Map([
      ["S-1", { nom: "PRODUIT UN", titulaire: "LABO FICTIF S.A.", dci: "paracetamol", delivree_le: "2020-01-01", expire_le: "2025-01-01", statut: "valide" }],
      ["S-2", { nom: "Produit Deux", titulaire: null, dci: null, delivree_le: "2021-06-30", expire_le: null, statut: "valide" }],
    ]);
    const c = classer("amm", l.lignes, siri, new Set());
    expect(c.map((x) => x.sort)).toEqual(["deja", "ecartee"]);
    // Rien n'est écrit pour la ligne déjà dans SIRI : ses avertissements de lecture (dosage absent…) tombent.
    expect(l.lignes[0]!.anomalies.length).toBeGreaterThan(0);
    expect(c[0]!.anomalies).toEqual([]);
    expect(messages(c[1]!)).toContain("date de délivrance (SIRI : 30/06/2021 ; fichier : 01/01/2020)");
  });

  it("annonce une seule fois le titulaire absent de SIRI, avec son pays s'il manque", () => {
    const l = lecture("amm", [ENTETE, "T-1;Un;;;;;;Nouveau Labo;;01/01/2020;01/01/2025;", "T-2;Deux;;;;;;NOUVEAU LABO SARL;;01/01/2020;01/01/2025;"].join("\n"));
    const c = classer("amm", l.lignes, new Map(), new Set());
    expect(messages(c[0]!)).toContain("Titulaire « Nouveau Labo » absent de SIRI : créé à la reprise, pays non renseigné");
    expect(messages(c[1]!)).not.toContain("absent de SIRI");
  });

  it("établissements : catégorie de la liste (sinon écartée), statut et type d'autorisation", () => {
    const l = lecture(
      "etablissements",
      [
        "N° licence;Type d'autorisation;Nom;Catégorie;Commune;Latitude;Date de délivrance;Statut",
        "LIC-1;Licence;Pharmacie Fictive;officine;Cotonou;6,3654;02/06/2021;Fermé",
        "AGR-1;Agrément;Grossiste Fictif;Grossiste-répartiteur;Porto-Novo;;;",
        "LIC-2;;Dépôt Fictif;Dépôt pharmaceutique;Parakou;;;",
        "LIC-3;;Clinique;Clinique vétérinaire;Parakou;;;",
        "LIC-4;Permis;P;Officine;;;;",
      ].join("\n"),
    );
    const c = classer("etablissements", l.lignes, new Map(), new Set());
    expect(c.map((x) => x.sort)).toEqual(["reprise", "reprise", "ecartee", "ecartee", "ecartee"]);
    expect(c[0]!.donnees).toMatchObject({ type: "licence", categorie: "OFFICINE", statut_etablissement: "ferme", statut: "retiree", latitude: "6.3654" });
    expect(c[1]!.donnees).toMatchObject({ type: "agrement", categorie: "GROSSISTE", statut_etablissement: "actif", statut: "valide" });
    expect(messages(c[2]!)).toContain("retirée de la liste du paramétrage");
    expect(messages(c[3]!)).toContain("l'ajouter au paramétrage (catégories d'établissements) ou corriger le fichier");
    expect(messages(c[4]!)).toContain("Type d'autorisation « Permis » inconnu");
    expect(messages(c[4]!)).toContain("trop court");
    expect(valeursComparees("etablissements", c[0]!.donnees as DonneesEtablissement)).toMatchObject({ nom: "Pharmacie Fictive", commune: "Cotonou", type: "licence" });
  });
});

describe("fichiers rendus", () => {
  it("le modèle reprend les en-têtes reconnus, et le fichier qui en sort se relit sans anomalie", () => {
    for (const nature of ["amm", "etablissements"] as const) {
      const m = modele(nature);
      const l = lecture(nature, `${m.entete.join(";")}\n${m.exemple.join(";")}`);
      expect(l.colonnes.ignorees).toEqual([]);
      expect(l.colonnes.reconnues).toHaveLength(m.entete.length);
      expect(classer(nature, l.lignes, new Map(), new Set(["laboratoires fictifs", "usine fictive"]))[0]!.sort).toBe("reprise");
    }
  });

  it("le rapport sépare les anomalies bloquantes des avertissements", () => {
    expect(
      lignesRapport([
        { ligne: 3, cle: "A-1", nom: "Produit", sort: "ecartee", anomalies: [{ gravite: "bloquante", message: "x" }, { gravite: "avertissement", message: "y" }, { gravite: "bloquante", message: "z" }] },
      ]),
    ).toEqual([["3", "A-1", "Produit", "Écartée", "x | z", "y"]]);
  });
});
