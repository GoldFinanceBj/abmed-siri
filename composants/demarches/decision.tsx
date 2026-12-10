import Link from "next/link";
import { ajouterLigneAction, deciderDemarcheAction, retirerLigneAction } from "@/app/actions/demarches";
import { BoutonAction, Formulaire, type Champ, type Option } from "@/composants/formulaire";
import { formatDate } from "@/lib/format";
import { LIBELLES_FONCTIONS } from "@/modules/circuits/definition";
import { DIFFUSIONS_TEXTE, DOMAINES_TEXTE, NATURES_TEXTE, PHASES_ESSAI } from "@/modules/demarches/decision-regles";
import type { EtatDecision, LigneImport } from "@/modules/demarches/decisions";
import type { EffetApplique } from "@/modules/demarches/regles";
import { validiteEnClair } from "@/modules/homologation/actes-regles";

// Décision d'une démarche dont l'effet s'applique par SIRI (lot 6) :
// produits à importer (déclarés avant le dépôt, rapprochés des AMM), puis le
// formulaire « Délivrer » pour l'agent qui tient l'étape, ou la décision
// inscrite (autorisation délivrée, établissement inscrit ou modifié ; essai
// inscrit au registre, modifié ou archivé ; certificat de libération ;
// texte publié au répertoire).

const OPTIONS_PHASES: Option[] = PHASES_ESSAI.map((p) => ({ code: p, libelle: `Phase ${p}` }));
const OPTIONS_NATURES: Option[] = Object.entries(NATURES_TEXTE).map(([code, libelle]) => ({ code, libelle }));
const OPTIONS_DIFFUSIONS: Option[] = Object.entries(DIFFUSIONS_TEXTE).map(([code, libelle]) => ({ code, libelle }));
const OPTIONS_DOMAINES: Option[] = DOMAINES_TEXTE.map((f) => ({ code: f, libelle: LIBELLES_FONCTIONS[f] }));

const TAG_AMM: Record<LigneImport["etat"], string> = {
  valide: "t-fait",
  suspendue: "t-alerte",
  retiree: "t-alerte",
  expiree: "t-alerte",
  refusee: "t-alerte",
  inconnue: "t-warn",
  sans_amm: "t-warn",
};

export function ProduitsImport({ numero, lignes, modifiable }: { numero: string; lignes: LigneImport[]; modifiable: boolean }) {
  const decidee = lignes.some((l) => l.retenue !== null);
  return (
    <div className="enc-d-s">
      <div className="v-kicker">Produits à importer</div>
      {lignes.length ? (
        <div className="tab-w">
          <table className="t">
            <thead>
              <tr>
                <th scope="col">Produit</th>
                <th scope="col">AMM</th>
                <th scope="col">Quantité</th>
                {decidee ? <th scope="col">Décision</th> : null}
                {modifiable ? <th scope="col"><span className="sr">Retirer</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {lignes.map((l) => (
                <tr key={l.id}>
                  <td>
                    <b>{l.designation}</b>
                    {l.amm?.produit ? <small style={{ display: "block" }}>{[l.amm.produit, l.amm.titulaire].filter(Boolean).join(" · ")}</small> : null}
                  </td>
                  <td>
                    {l.ammNumero ? <span className="nw">{l.ammNumero} </span> : null}
                    <span className={`v-tag ${TAG_AMM[l.etat]}`}>{l.libelle}</span>
                  </td>
                  <td>{l.quantite}</td>
                  {decidee ? (
                    <td>
                      {l.retenue ? <span className="v-tag t-fait">Retenue</span> : <span className="v-tag t-alerte">Écartée</span>}
                      {l.motifEcart ? <small style={{ display: "block" }}>{l.motifEcart}</small> : null}
                    </td>
                  ) : null}
                  {modifiable ? (
                    <td>
                      <BoutonAction action={retirerLigneAction} cache={{ numero, ligne: l.id }} libelle="Retirer" titre={`Retirer ${l.designation}`} />
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="v-help" style={{ margin: "6px 0" }}>
          Aucun produit déclaré.
        </p>
      )}
      {modifiable ? (
        <details className="ref-d" open={!lignes.length}>
          <summary>Ajouter un produit</summary>
          <Formulaire
            action={ajouterLigneAction}
            champs={[
              { nom: "designation", libelle: "Produit", requis: true, exemple: "Amoxicilline 500 mg, gélules, boîte de 12", span: 12, max: 300 },
              { nom: "amm", libelle: "Numéro d'AMM", aide: "Laissé vide : produit sans AMM, à motiver.", max: 60 },
              { nom: "quantite", libelle: "Quantité", requis: true, exemple: "2 000 boîtes", max: 120 },
            ]}
            cache={{ numero }}
            envoyer="Ajouter le produit"
            compact
          />
        </details>
      ) : null}
    </div>
  );
}

function champsDecision(effet: EffetApplique, d: EtatDecision, categories: Option[]): Champ[] {
  const le: Champ = { nom: "le", libelle: "Date d'effet", type: "date", requis: true };
  const conditions: Champ = { nom: "conditions", libelle: "Conditions", type: "zone", aide: "Reprises sur l'autorisation ; facultatives.", max: 2000 };
  switch (effet) {
    case "ouverture_etablissement":
      return [
        le,
        { nom: "nom", libelle: "Nom de l'établissement", requis: true, max: 300 },
        { nom: "categorie", libelle: "Catégorie", type: "choix", options: categories, vide: "Choisir", requis: true },
        { nom: "adresse", libelle: "Adresse", type: "zone", requis: true, max: 300 },
        { nom: "commune", libelle: "Commune", requis: true, max: 100 },
        { nom: "departement", libelle: "Département", max: 100 },
        { nom: "responsable", libelle: "Pharmacien responsable", max: 200 },
        conditions,
      ];
    case "transfert_etablissement":
      return [
        le,
        { nom: "adresse", libelle: "Nouvelle adresse", type: "zone", requis: true, max: 300 },
        { nom: "commune", libelle: "Commune", requis: true, max: 100 },
        { nom: "departement", libelle: "Département", aide: "Laissé vide : inchangé.", max: 100 },
        conditions,
      ];
    case "fermeture_etablissement":
      return [le, { nom: "motif", libelle: "Motif", type: "zone", aide: "Repris dans l'histoire des autorisations retirées.", max: 2000 }];
    case "licence_responsable":
      return [
        le,
        { nom: "responsable", libelle: "Pharmacien responsable", requis: true, max: 200 },
        { nom: "qualite", libelle: "Qualité", exemple: "Pharmacien, inscrit à l'Ordre sous le n° …", max: 200 },
        conditions,
      ];
    case "autorisation_importation":
      return [
        le,
        {
          nom: "retenues",
          libelle: "Produits retenus",
          type: "cases",
          options: (d.lignes ?? []).map((l) => ({ code: l.id, libelle: `${l.rang}. ${l.designation} — ${l.libelle}` })),
          aide: "Seuls les produits dont l'AMM est en vigueur sont cochés d'office.",
        },
        { nom: "motif_ecart", libelle: "Motif des produits écartés", type: "zone", max: 1000 },
        conditions,
      ];
    case "autorisation_essai":
    case "essai_urgence":
      return [
        le,
        { nom: "titre", libelle: "Titre de l'essai", type: "zone", requis: true, max: 500, large: true },
        { nom: "titre_public", libelle: "Titre en langage courant", aide: "Publié au registre ; à défaut, le titre.", max: 300, large: true },
        { nom: "phase", libelle: "Phase", type: "choix", options: OPTIONS_PHASES, vide: "Choisir", requis: true },
        { nom: "participants", libelle: "Participants prévus", requis: true, max: 7 },
        { nom: "produit", libelle: "Produit expérimental", requis: true, max: 300 },
        { nom: "pathologie", libelle: effet === "essai_urgence" ? "Urgence de santé publique visée" : "Pathologie ou indication", max: 300 },
        { nom: "sites", libelle: "Sites de l'essai", type: "zone", requis: true, max: 2000, large: true },
        { nom: "investigateur", libelle: "Investigateur principal", aide: "Non publié.", max: 200 },
        {
          nom: "fin_prevue",
          libelle: effet === "essai_urgence" ? "Terme de l'autorisation" : "Fin prévue",
          type: "date",
          requis: effet === "essai_urgence",
        },
        { ...conditions, aide: "Inscrites au registre, non publiées ; facultatives." },
      ];
    case "modification_essai":
      return [
        le,
        { nom: "essai", libelle: "Essai modifié", type: "choix", options: d.choix.essais, vide: "Choisir l'essai", requis: true, large: true },
        { nom: "objet", libelle: "Modification autorisée", type: "zone", requis: true, max: 2000, large: true },
        { titre: "Ce qui change au registre", aide: "Laisser vide ce qui ne change pas." },
        { nom: "sites", libelle: "Sites de l'essai", type: "zone", max: 2000, large: true },
        { nom: "participants", libelle: "Participants prévus", max: 7 },
        { nom: "fin_prevue", libelle: "Fin prévue", type: "date" },
      ];
    case "rapport_final_essai":
      return [
        le,
        { nom: "essai", libelle: "Essai terminé", type: "choix", options: d.choix.essais, vide: "Choisir l'essai", requis: true, large: true },
        { nom: "termine_le", libelle: "Fin de l'essai", type: "date", requis: true },
        { nom: "resultats", libelle: "Résumé des résultats", type: "zone", requis: true, aide: "Publié au registre des essais.", max: 4000, large: true },
      ];
    case "liberation_lot":
      return [
        le,
        { nom: "lot", libelle: "Numéro de lot", requis: true, max: 60 },
        { nom: "doses", libelle: "Nombre de doses", max: 9 },
        { nom: "fabrique_le", libelle: "Date de fabrication", type: "date" },
        { nom: "perime_le", libelle: "Date de péremption", type: "date", requis: true },
        { ...conditions, aide: "Reprises sur le certificat ; facultatives." },
      ];
    case "texte_reglementaire":
      return [
        { ...le, libelle: "Publié le" },
        { nom: "signe_le", libelle: "Signé le", type: "date", requis: true },
        { nom: "nature", libelle: "Nature", type: "choix", options: OPTIONS_NATURES, vide: "Choisir", requis: true },
        { nom: "reference", libelle: "Référence", requis: true, exemple: "N° 2026-114/ABMed/DG", max: 120 },
        { nom: "titre", libelle: "Intitulé", type: "zone", requis: true, max: 500, large: true },
        { nom: "resume", libelle: "Résumé", type: "zone", max: 4000, large: true },
        { nom: "diffusion", libelle: "Diffusion", type: "choix", options: OPTIONS_DIFFUSIONS, requis: true },
        { nom: "domaine", libelle: "Fonction visée", type: "choix", options: OPTIONS_DOMAINES, vide: "Toutes" },
        { nom: "abroge", libelle: "Texte abrogé", type: "choix", options: d.choix.textes, vide: "Aucun", large: true },
      ];
  }
}

function resumePrise(d: EtatDecision): string {
  const p = d.prise!;
  const det = p.details as { retirees?: string[]; remplacees?: string[]; avant?: { adresse?: string | null } };
  switch (p.effet) {
    case "fermeture_etablissement":
      return det.retirees?.length ? `Établissement fermé ; autorisations retirées : ${det.retirees.join(", ")}.` : "Établissement fermé.";
    case "transfert_etablissement":
      return det.remplacees?.length ? `Nouvelle adresse inscrite ; licence remplacée : ${det.remplacees.join(", ")}.` : "Nouvelle adresse inscrite.";
    case "licence_responsable":
      return det.remplacees?.length ? `Pharmacien responsable inscrit ; agrément remplacé : ${det.remplacees.join(", ")}.` : "Pharmacien responsable inscrit.";
    case "ouverture_etablissement":
      return "Établissement inscrit au référentiel.";
    case "autorisation_importation":
      return "Produits retenus et écartés ci-dessus.";
    case "autorisation_essai":
    case "essai_urgence":
      return `Essai ${String(p.details.essai)} inscrit au registre${p.details.urgence ? " (autorisation en urgence)" : ""}.`;
    case "modification_essai":
      return `Modification inscrite dans l'histoire de l'essai ${String(p.details.essai)} : ${String(p.details.objet)}`;
    case "rapport_final_essai":
      return `Essai ${String(p.details.essai)} terminé le ${formatDate(String(p.details.termine_le))} et archivé.`;
    case "liberation_lot":
      return `Lot ${String(p.details.lot)} libéré : certificat ${String(p.details.certificat)}${p.details.apres_analyse ? ", après analyse au laboratoire" : ", sur revue du protocole résumé"}.`;
    case "texte_reglementaire":
      return `Texte ${String(p.details.reference)} publié au répertoire (${p.details.diffusion === "interne" ? "diffusion interne" : "diffusion publique"})${p.details.abroge ? ` ; il abroge ${String(p.details.abroge)}` : ""}.`;
  }
}

export function EncartDecision({
  numero,
  d,
  agent,
  categories,
}: {
  numero: string;
  d: EtatDecision;
  agent: boolean;
  categories: Option[];
}) {
  if (d.prise) {
    const p = d.prise;
    return (
      <div className="enc-d-s">
        <div className="v-kicker">Décision</div>
        <p style={{ margin: "4px 0" }}>
          {p.autorisation ? (
            <>
              <b>
                {p.autorisation.libelle} <span className="nw">{p.autorisation.numero}</span>
              </b>{" "}
              délivrée le {formatDate(p.le)}
              {p.autorisation.expireLe ? `, valable jusqu'au ${formatDate(p.autorisation.expireLe)}` : ", sans terme"}.
            </>
          ) : (
            <>Décision du {formatDate(p.le)}.</>
          )}{" "}
          {resumePrise(d)}
        </p>
        <small className="v-help">
          {agent ? `Inscrite par ${p.par}. ` : null}
          {agent && p.etablissement ? <Link href={`/referentiels/etablissements?id=${p.etablissement.id}`}>Fiche de l&apos;établissement</Link> : null}
        </small>
      </div>
    );
  }
  if (!d.possible) return null;
  const acte = d.acte;
  return (
    <details className="ref-d enc-d-s" open>
      <summary>{d.possible.libelle}</summary>
      <p className="v-help" style={{ margin: "6px 0 10px" }}>
        {acte
          ? `Délivre : ${acte.libelle} (numéro ${acte.sigle}-AAAA-NNNN), ${acte.validite_mois ? `valable ${validiteEnClair(acte.validite_mois)}` : "sans terme"}. `
          : null}
        Les valeurs proposées viennent du formulaire du demandeur : corrigez-les au besoin. La décision ne se modifie plus ensuite.
      </p>
      <Formulaire
        action={deciderDemarcheAction}
        champs={champsDecision(d.effet, d, categories)}
        valeurs={d.possible.valeurs}
        cache={{ numero, etape: d.possible.etape }}
        envoyer={d.possible.libelle}
        compact
      />
    </details>
  );
}
