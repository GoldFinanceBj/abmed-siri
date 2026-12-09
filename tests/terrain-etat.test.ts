import { describe, expect, it } from "vitest";
import { appliquerBilan, chargeSynchro, cleConstat, cleJalon, complet, enAttente, etatInitial, fusionnerPaquet, prete, saisir, trancher, type EtatLocal } from "@/composants/terrain/etat";
import { schemaSynchronisation } from "@/modules/inspection/releve-regles";
import type { ConstatServeur, EtablissementPaquet, Paquet } from "@/modules/inspection/releve";

// L'état de la tablette, sans navigateur : ce qui part, ce qui revient, les
// conflits à trancher, et le moment où la mission peut quitter la tablette.

const E = "11111111-1111-4111-8111-111111111111";
const T0 = "2027-01-12T09:00:00.000Z";
const T1 = "2027-01-12T09:05:00.000Z";
const T2 = "2027-01-12T09:10:00.000Z";

const serveur = (revision: number, statut: ConstatServeur["statut"] = "conforme", par = "Awa Fictive"): ConstatServeur => ({
  revision,
  statut,
  gravite: statut === "ecart" ? "majeur" : null,
  commentaire: "",
  saisi_le: T0,
  saisi_par: par,
});

function paquet(releve: Partial<EtablissementPaquet["releve"]> = {}): Paquet {
  return {
    format: 1,
    genere_le: T0,
    jour: "2027-01-12",
    mission: { id: "m", reference: "MIS 2027-T1-01", slug: "mis-2027-t1-01", type: "routine", format: "presentiel", debut: "2027-01-12", fin: "2027-01-13", equipe: [], parametre: 1 },
    photosMax: 4,
    produits: [],
    etablissements: [
      {
        id: E,
        nom: "Pharmacie Fictive",
        categorie: "OFFICINE",
        categorieLibelle: "Officine",
        adresse: null,
        commune: null,
        departement: null,
        responsable: { nom: null, qualite: null },
        niveauRisque: null,
        autorisations: [],
        historique: [],
        grille: null,
        releve: { constats: {}, jalons: {}, photos: {}, signatures: 0, ...releve },
      },
    ],
  };
}

const P = cleConstat(E, "stockage");

describe("état local du relevé", () => {
  it("une saisie part sur la révision connue, puis n'attend plus", () => {
    let e = etatInitial(paquet({ constats: { stockage: serveur(2) } }));
    expect(e.constats[P]).toMatchObject({ base: 2, aEnvoyer: false });
    e = saisir(e, P, { statut: "ecart", gravite: "mineur", commentaire: "Thermomètre absent" }, "Koffi Fictif", T1);
    expect(enAttente(e)).toMatchObject({ constats: 1, total: 1 });
    const charge = chargeSynchro(e);
    expect(charge.constats).toEqual([
      { etablissement: E, point: "stockage", base: 2, statut: "ecart", gravite: "mineur", commentaire: "Thermomètre absent", saisi_le: T1, resolution: null },
    ]);
    e = appliquerBilan(e, charge, { constats: [{ etablissement: E, point: "stockage", resultat: "enregistre", revision: 3 }], conflits: 0, jalons: 0, signatures: 0, alertes: 0, mesures: 0 }, T2);
    expect(e.constats[P]).toMatchObject({ base: 3, aEnvoyer: false, statut: "ecart" });
    expect(e.derniereSynchro).toBe(T2);
    expect(enAttente(e).total).toBe(0);
  });

  it("un conflit attend d'être tranché, puis repart sur la révision du serveur", () => {
    let e = etatInitial(paquet({ constats: { stockage: serveur(1) } }));
    e = saisir(e, P, { statut: "conforme", gravite: null, commentaire: "Vu" }, "Koffi Fictif", T1);
    const charge = chargeSynchro(e);
    const autre = serveur(2, "ecart");
    e = appliquerBilan(e, charge, { constats: [{ etablissement: E, point: "stockage", resultat: "conflit", revision: 2, serveur: autre }], conflits: 1, jalons: 0, signatures: 0, alertes: 0, mesures: 0 }, T2);
    expect(e.conflits[P]).toEqual(autre);
    // Non tranché : rien ne repart, et la mission ne quitte pas la tablette.
    expect(chargeSynchro(e).constats).toEqual([]);
    expect(enAttente(e)).toMatchObject({ constats: 0, conflits: 1, total: 0 });
    expect(prete(e, [E])).toBe(false);

    const mienne = trancher(e, P, "mienne");
    expect(mienne.conflits).toEqual({});
    expect(chargeSynchro(mienne).constats[0]).toMatchObject({ base: 2, resolution: "mienne", statut: "conforme" });

    const sienne = trancher(e, P, "serveur");
    const c2 = chargeSynchro(sienne);
    expect(c2.constats[0]).toMatchObject({ base: 2, resolution: "serveur" });
    const apres = appliquerBilan(sienne, c2, { constats: [{ etablissement: E, point: "stockage", resultat: "ecarte", revision: 2, serveur: autre }], conflits: 0, jalons: 0, signatures: 0, alertes: 0, mesures: 0 }, T2);
    expect(apres.constats[P]).toMatchObject({ base: 2, statut: "ecart", aEnvoyer: false, par: "Awa Fictive" });
  });

  it("une saisie refaite pendant l'envoi n'est pas perdue", () => {
    let e = etatInitial(paquet());
    e = saisir(e, P, { statut: "conforme", gravite: null, commentaire: "" }, "Koffi Fictif", T1);
    const charge = chargeSynchro(e);
    // Pendant la requête, l'inspecteur se ravise.
    e = saisir(e, P, { statut: "ecart", gravite: "critique", commentaire: "Produits périmés en rayon" }, "Koffi Fictif", T2);
    e = appliquerBilan(e, charge, { constats: [{ etablissement: E, point: "stockage", resultat: "enregistre", revision: 1 }], conflits: 0, jalons: 0, signatures: 0, alertes: 0, mesures: 0 }, T2);
    expect(e.constats[P]).toMatchObject({ base: 1, aEnvoyer: true, statut: "ecart", gravite: "critique" });
    expect(chargeSynchro(e).constats[0]).toMatchObject({ base: 1, statut: "ecart" });
  });

  it("un nouveau paquet ne remplace pas une saisie en attente", () => {
    let e = etatInitial(paquet());
    e = saisir(e, P, { statut: "sans_objet", gravite: null, commentaire: "" }, "Koffi Fictif", T1);
    e = fusionnerPaquet(e, paquet({ constats: { stockage: serveur(4) }, jalons: { ouverture: { fait_le: T0, par: "Awa Fictive" } } }));
    expect(e.constats[P]).toMatchObject({ base: 0, statut: "sans_objet", aEnvoyer: true });
    expect(e.jalons[cleJalon(E, "ouverture")]).toMatchObject({ envoye: true, par: "Awa Fictive" });
  });

  it("une signature attend que son image soit reçue ; la mission quitte la tablette une fois close et tout envoyé", () => {
    let e: EtatLocal = etatInitial(paquet());
    e = {
      ...e,
      jalons: { [cleJalon(E, "cloture")]: { fait_le: T1, par: "Koffi Fictif", position: null, position_refusee: false, envoye: false } },
      fichiers: [{ id: "f1", nature: "signature", etablissement: E, point: null, pris_le: T1, sha256: "0".repeat(64), envoye: false }],
      signatures: [{ id: "s1", etablissement: E, objet: "cloture", mesure: null, role: null, nom: "Dr Fictif", qualite: "Pharmacien titulaire", refus: false, motif_refus: null, fichier: "f1", signee_le: T1, envoyee: false }],
    };
    expect(chargeSynchro(e).signatures).toEqual([]);
    expect(prete(e, [E])).toBe(false);
    e = { ...e, fichiers: e.fichiers.map((f) => ({ ...f, envoye: true })) };
    const charge = chargeSynchro(e);
    expect(charge.signatures.map((s) => s.id)).toEqual(["s1"]);
    expect(charge.jalons.map((j) => j.jalon)).toEqual(["cloture"]);
    e = appliquerBilan(e, charge, { constats: [], conflits: 0, jalons: 1, signatures: 1, alertes: 0, mesures: 0 }, T2);
    expect(enAttente(e).total).toBe(0);
    expect(prete(e, [E])).toBe(true);
    expect(prete(e, [E, "22222222-2222-4222-8222-222222222222"])).toBe(false);
  });

  it("une mesure conservatoire part avec tout son procès-verbal, une fois les images des signatures reçues", () => {
    const M = "33333333-3333-4333-8333-333333333333";
    const A = "44444444-4444-4444-8444-444444444444";
    const F2 = "77777777-7777-4777-8777-777777777777";
    let e: EtatLocal = etatInitial(paquet());
    e = {
      ...e,
      alertes: [{ id: A, etablissement: E, type: "produit_falsifie", description: "Boîtes sans numéro de lot", donnee_le: T1, envoyee: false }],
      mesures: [{ id: M, etablissement: E, type: "quarantaine", objet: "Chambre froide n° 2, 14 cartons", scelles: null, opj: false, prise_le: T1, envoyee: false }],
      fichiers: [{ id: F2, nature: "signature", etablissement: E, point: null, pris_le: T1, sha256: "0".repeat(64), envoye: false }],
      signatures: [
        { id: "55555555-5555-4555-8555-555555555555", etablissement: E, objet: "mesure", mesure: M, role: "inspecteur", nom: "Koffi Fictif", qualite: "Inspecteur", refus: false, motif_refus: null, fichier: F2, signee_le: T1, envoyee: false },
        { id: "66666666-6666-4666-8666-666666666666", etablissement: E, objet: "mesure", mesure: M, role: "etablissement", nom: "Dr Fictif", qualite: "Pharmacien titulaire", refus: true, motif_refus: "Conteste la mesure", fichier: null, signee_le: T1, envoyee: false },
      ],
    };
    // Les signatures du procès-verbal comptent avec leur mesure.
    expect(enAttente(e)).toMatchObject({ alertes: 1, mesures: 1, signatures: 0, total: 2 });
    // L'image de la signature de l'inspecteur n'est pas encore partie : la mesure attend, l'alerte part.
    let charge = chargeSynchro(e);
    expect(charge.alertes.map((a) => a.id)).toEqual([A]);
    expect(charge.mesures).toEqual([]);
    expect(charge.signatures).toEqual([]);
    e = { ...e, fichiers: e.fichiers.map((f) => ({ ...f, envoye: true })) };
    charge = chargeSynchro(e);
    expect(charge.mesures.map((m) => m.id)).toEqual([M]);
    expect(charge.signatures.map((g) => g.role)).toEqual(["inspecteur", "etablissement"]);
    // Ce qui part est conforme au contrat du serveur.
    expect(schemaSynchronisation.safeParse(charge).error?.issues ?? []).toEqual([]);
    e = appliquerBilan(e, charge, { constats: [], conflits: 0, jalons: 0, signatures: 2, alertes: 1, mesures: 1 }, T2);
    expect(enAttente(e).total).toBe(0);
    expect(chargeSynchro(e)).toMatchObject({ alertes: [], mesures: [], signatures: [] });
  });

  it("un état gardé par une version antérieure de la tablette est complété", () => {
    const ancien = { ...etatInitial(paquet()), alertes: undefined, mesures: undefined } as unknown as EtatLocal;
    const e = complet(ancien);
    expect(e).toMatchObject({ alertes: [], mesures: [] });
    expect(enAttente(e).total).toBe(0);
  });
});
