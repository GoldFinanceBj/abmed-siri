import Link from "next/link";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { dossiersDuDemandeur } from "@/modules/circuits/corbeille";

export const metadata = { title: "Mes dossiers · SIRI" };

export default async function MonEspace() {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const dossiers = await dossiersDuDemandeur(base(pays), compte);
  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace" groupe="Mon espace" titre="Mes dossiers">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            {dossiers.length} dossier{dossiers.length > 1 ? "s" : ""}
          </div>
          <h1 className="titre">Mes dossiers</h1>
        </div>
      </div>
      {dossiers.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Dossier</th>
                <th>Étape</th>
                <th>Déposé le</th>
              </tr>
            </thead>
            <tbody>
              {dossiers.map((d) => (
                <tr key={d.id} className="clic">
                  <td>
                    <Link href={`/mon-espace/${d.numero}`} className="t-dos t-lien">
                      <b>{d.numero}</b>
                      <span>{d.objet}</span>
                    </Link>
                  </td>
                  <td data-l="Étape">
                    <span className={`v-tag t-${d.statut !== "en_cours" ? "fait" : d.chezMoi ? "warn" : "cours"}`}>
                      {d.statut !== "en_cours" ? "Terminé" : d.chezMoi ? `À vous : ${d.etapeLibelle}` : d.etapeLibelle}
                    </span>
                  </td>
                  <td className="nw" data-l="Déposé le">{formatDate(d.dateDepot)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="dossiers" s={28} w={2} />
          <b>Aucun dossier pour l&apos;instant</b>
          <span className="v-help">Vos demandes à l&apos;agence apparaîtront ici, avec l&apos;étape où elles se trouvent.</span>
        </div>
      )}
    </Coquille>
  );
}
