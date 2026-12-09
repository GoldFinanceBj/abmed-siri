import { describe, expect, it } from "vitest";
import { appliquerBilan, chargeSynchro, cleConstat, cleJalon, enAttente, etatInitial, fusionnerPaquet, prete, saisir, trancher, type EtatLocal } from "@/composants/terrain/etat";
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
    e = appliquerBilan(e, charge, { constats: [{ etablissement: E, point: "stockage", resultat: "enregistre", revision: 3 }], conflits: 0, jalons: 0, signatures: 0 }, T2);
    expect(e.constats[P]).toMatchObject({ base: 3, aEnvoyer: false, statut: "ecart" });
    expect(e.derniereSynchro).toBe(T2);
    expect(enAttente(e).total).toBe(0);
  });

  it("un conflit attend d'être tranché, puis repart sur la révision du serveur", () => {
    let e = etatInitial(paquet({ constats: { stockage: serveur(1) } }));
    e = saisir(e, P, { statut: "conforme", gravite: null, commentaire: "Vu" }, "Koffi Fictif", T1);
    const charge = chargeSynchro(e);
    const autre = serveur(2, "ecart");
    e = appliquerBilan(e, charge, { constats: [{ etablissement: E, point: "stockage", resultat: "conflit", revision: 2, serveur: autre }], conflits: 1, jalons: 0, signatures: 0 }, T2);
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
    const apres = appliquerBilan(sienne, c2, { constats: [{ etablissement: E, point: "stockage", resultat: "ecarte", revision: 2, serveur: autre }], conflits: 0, jalons: 0, signatures: 0 }, T2);
    expect(apres.constats[P]).toMatchObject({ base: 2, statut: "ecart", aEnvoyer: false, par: "Awa Fictive" });
  });

  it("une saisie refaite pendant l'envoi n'est pas perdue", () => {
    let e = etatInitial(paquet());
    e = saisir(e, P, { statut: "conforme", gravite: null, commentaire: "" }, "Koffi Fictif", T1);
    const charge = chargeSynchro(e);
    // Pendant la requête, l'inspecteur se ravise.
    e = saisir(e, P, { statut: "ecart", gravite: "critique", commentaire: "Produits périmés en rayon" }, "Koffi Fictif", T2);
    e = appliquerBilan(e, charge, { constats: [{ etablissement: E, point: "stockage", resultat: "enregistre", revision: 1 }], conflits: 0, jalons: 0, signatures: 0 }, T2);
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
      signatures: [{ id: "s1", etablissement: E, objet: "cloture", nom: "Dr Fictif", qualite: "Pharmacien titulaire", refus: false, motif_refus: null, fichier: "f1", signee_le: T1, envoyee: false }],
    };
    expect(chargeSynchro(e).signatures).toEqual([]);
    expect(prete(e, [E])).toBe(false);
    e = { ...e, fichiers: e.fichiers.map((f) => ({ ...f, envoye: true })) };
    const charge = chargeSynchro(e);
    expect(charge.signatures.map((s) => s.id)).toEqual(["s1"]);
    expect(charge.jalons.map((j) => j.jalon)).toEqual(["cloture"]);
    e = appliquerBilan(e, charge, { constats: [], conflits: 0, jalons: 1, signatures: 1 }, T2);
    expect(enAttente(e).total).toBe(0);
    expect(prete(e, [E])).toBe(true);
    expect(prete(e, [E, "22222222-2222-4222-8222-222222222222"])).toBe(false);
  });
});
