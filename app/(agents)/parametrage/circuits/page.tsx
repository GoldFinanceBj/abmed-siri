import Link from "next/link";
import { notFound } from "next/navigation";
import { creerCircuitAction } from "@/app/actions/circuits";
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
import { listeCircuits } from "@/modules/parametrage/circuits";

export const metadata = { title: "Circuits · SIRI" };

const CHEMIN = "/parametrage/circuits";

export default async function Circuits({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "parametrage.circuits")) notFound();
  const vue = prm(await searchParams, "vue");
  const { pays, infos } = await paysCourant();
  const circuits = await listeCircuits(base(pays));

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Paramétrage" titre="Circuits">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Paramétrage sans code · étapes, rôles, délais</div>
          <h1 className="titre">Circuits</h1>
        </div>
        <Link className="v-btn" href={lien(CHEMIN, { vue: "nouveau" })} scroll={false}>
          <Icone n="plus" s={18} /> Nouveau circuit
        </Link>
      </div>
      <p className="v-help par-i">
        Un circuit décrit le parcours d&apos;un dossier : étapes, qui agit, délais, relances et escalades. On le modifie dans un
        brouillon ; publié, il s&apos;applique aux nouveaux dossiers, et ceux en cours gardent leur version.
      </p>
      {circuits.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Circuit</th>
                <th>Fonction</th>
                <th>En vigueur</th>
                <th>Brouillon</th>
                <th>Dossiers en cours</th>
              </tr>
            </thead>
            <tbody>
              {circuits.map((c) => (
                <tr key={c.code} className="clic">
                  <td>
                    <Link href={`${CHEMIN}/${encodeURIComponent(c.code)}`} className="t-dos t-lien">
                      <b>{c.libelle}</b>
                      <small>{c.code}</small>
                    </Link>
                  </td>
                  <td data-l="Fonction">{LIBELLES_FONCTIONS[c.fonction]}</td>
                  <td className="nw" data-l="En vigueur">
                    {c.en_vigueur ? (
                      <>
                        Version {c.en_vigueur}
                        {c.publiee_le ? <small className="cir-s"> depuis le {formatHorodatage(c.publiee_le, infos.fuseau).slice(0, 10)}</small> : null}
                      </>
                    ) : (
                      <span className="v-tag t-warn">Aucune</span>
                    )}
                  </td>
                  <td className="nw" data-l="Brouillon">
                    {c.brouillon ? <span className="v-tag t-cours">Version {c.brouillon} en préparation</span> : "—"}
                  </td>
                  <td className="nw" data-l="Dossiers en cours">
                    {c.en_cours ? pluriel(c.en_cours, "dossier") : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="flux" s={28} w={2} />
          <b>Aucun circuit</b>
          <span className="v-help">Créez le premier avec « Nouveau circuit ».</span>
        </div>
      )}
      {vue === "nouveau" ? (
        <Tiroir fermer={CHEMIN} kicker="Circuits" titre="Nouveau circuit">
          <EnteteSaisie
            titre="Nouveau circuit"
            aide="Il naît en brouillon, avec une étape d'instruction et une clôture à compléter ; il ne sert qu'une fois publié."
          />
          <Formulaire
            action={creerCircuitAction}
            envoyer="Créer le brouillon"
            annuler={CHEMIN}
            champs={[
              { nom: "libelle", libelle: "Nom", requis: true, max: 200, large: true, exemple: "Autorisation d'ouverture d'une officine" },
              { nom: "fonction", libelle: "Fonction GBT", type: "choix", options: options(LIBELLES_FONCTIONS), requis: true },
              {
                nom: "code",
                libelle: "Code",
                requis: true,
                max: 61,
                exemple: "li-ouverture-officine",
                aide: "Court et stable : il identifie le circuit dans les échanges et les statistiques.",
              },
            ]}
          />
        </Tiroir>
      ) : null}
    </Coquille>
  );
}
