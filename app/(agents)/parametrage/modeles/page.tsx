import Link from "next/link";
import { notFound } from "next/navigation";
import { creerModeleAction } from "@/app/actions/modeles";
import { Coquille } from "@/composants/coquille";
import { Formulaire } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { EnteteSaisie, lien, options, prm, type Params } from "@/composants/referentiels/commun";
import { Tiroir } from "@/composants/tiroir";
import { exigerCompte, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatHorodatage, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { LIBELLES_FONCTIONS } from "@/modules/circuits/definition";
import { listeModeles, VISIBILITES } from "@/modules/parametrage/modeles";

export const metadata = { title: "Modèles de documents · SIRI" };

const CHEMIN = "/parametrage/modeles";

export default async function Modeles({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "parametrage.modeles")) notFound();
  const vue = prm(await searchParams, "vue");
  const { pays, infos } = await paysCourant();
  const modeles = await listeModeles(base(pays));

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Paramétrage" titre="Modèles de documents">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Paramétrage sans code · AMM, lettres, rapports, attestations</div>
          <h1 className="titre">Modèles de documents</h1>
        </div>
        <Link className="v-btn" href={lien(CHEMIN, { vue: "nouveau" })} scroll={false}>
          <Icone n="plus" s={18} /> Nouveau modèle
        </Link>
      </div>
      <p className="v-help par-i">
        Un modèle est le texte d&apos;un document que SIRI produit, avec des champs repris du dossier. Chaque enregistrement crée
        une version ; les documents déjà produits gardent la leur, et se reproduisent à l&apos;identique.
      </p>
      {modeles.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Modèle</th>
                <th>Fonction</th>
                <th>Remis à</th>
                <th>Version</th>
                <th>Produit par</th>
                <th>Documents produits</th>
              </tr>
            </thead>
            <tbody>
              {modeles.map((m) => {
                const circuits = [...new Set(m.usages.filter((u) => u.statut === "publiee").map((u) => u.circuit_libelle))];
                return (
                  <tr key={m.code} className={`clic${m.actif ? "" : " retire"}`}>
                    <td>
                      <Link href={`${CHEMIN}/${encodeURIComponent(m.code)}`} className="t-dos t-lien">
                        <b>{m.libelle}</b>
                        <small>
                          {m.code}
                          {m.actif ? "" : " · retiré"}
                        </small>
                      </Link>
                    </td>
                    <td data-l="Fonction">{LIBELLES_FONCTIONS[m.fonction]}</td>
                    <td data-l="Remis à">
                      {m.visibilite === "dossier" ? <span className="v-tag t-cours">Demandeur</span> : <span className="v-tag t-neutre">Interne</span>}
                    </td>
                    <td className="nw" data-l="Version">
                      {m.version ? (
                        <>
                          Version {m.version}
                          {m.version_le ? <small className="cir-s"> du {formatHorodatage(m.version_le, infos.fuseau).slice(0, 10)}</small> : null}
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td data-l="Produit par">
                      {circuits.length ? circuits.join(", ") : <span className="cir-s">À la demande seulement</span>}
                    </td>
                    <td className="nw" data-l="Documents produits">
                      {m.documents ? pluriel(m.documents, "document") : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="fichier" s={28} w={2} />
          <b>Aucun modèle</b>
          <span className="v-help">Créez le premier avec « Nouveau modèle ».</span>
        </div>
      )}
      {vue === "nouveau" ? (
        <Tiroir fermer={CHEMIN} kicker="Modèles de documents" titre="Nouveau modèle">
          <EnteteSaisie
            titre="Nouveau modèle"
            aide="Il naît en version 1, que vous complétez ensuite dans l'éditeur, avec l'aperçu rempli."
          />
          <Formulaire
            action={creerModeleAction}
            envoyer="Créer le modèle"
            annuler={CHEMIN}
            champs={[
              { nom: "libelle", libelle: "Nom", requis: true, max: 200, large: true, exemple: "Lettre de refus d'AMM", aide: "C'est aussi le titre des documents produits." },
              { nom: "fonction", libelle: "Fonction GBT", type: "choix", options: options(LIBELLES_FONCTIONS), requis: true },
              { nom: "visibilite", libelle: "Remis à", type: "choix", options: options(VISIBILITES), requis: true },
              {
                nom: "depuis",
                libelle: "Partir de",
                type: "choix",
                vide: "Une page presque vierge",
                options: modeles.map((m) => ({ code: m.code, libelle: `Copie de « ${m.libelle} »` })),
              },
              {
                nom: "code",
                libelle: "Code",
                max: 41,
                exemple: "Tiré du nom",
                aide: "Il relie le modèle aux étapes des circuits ; il ne change plus.",
              },
            ]}
          />
        </Tiroir>
      ) : null}
    </Coquille>
  );
}
