import Link from "next/link";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { mesDemandesImport, reglageImport } from "@/modules/inspection/importations";
import { LIBELLES_DECISION_IMPORT, LIBELLES_ETAT_IMPORT, NIVEAU_DECISION_IMPORT, NIVEAU_ETAT_IMPORT } from "@/modules/inspection/importations-regles";

// L'importateur demande le contrôle technique de ses lots avant leur
// enlèvement (IP-POS-0002) et suit chaque demande jusqu'à la décision.

export const metadata = { title: "Mes importations · SIRI" };

export default async function MesImportations() {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const [liste, reglage] = await Promise.all([mesDemandesImport(sql, compte), reglageImport(sql)]);
  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/importations" groupe="Mon espace" titre="Mes importations">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Contrôle technique à l&apos;importation</div>
          <h1 className="titre">Mes importations</h1>
        </div>
        <Link className="v-btn" href="/mon-espace/importations/nouvelle">
          <Icone n="plus" s={16} w={2.2} />
          Demander un contrôle
        </Link>
      </div>
      {liste.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Demande</th>
                <th>Arrivée prévue</th>
                <th>Contrôle</th>
                <th>État</th>
              </tr>
            </thead>
            <tbody>
              {liste.map((d) => (
                <tr key={d.numero} className="clic">
                  <td>
                    <Link href={`/mon-espace/importations/${d.slug}`} className="t-dos t-lien">
                      <b>{d.numero}</b>
                      <span>
                        {d.importateur} · {d.lots} lot{d.lots > 1 ? "s" : ""}
                      </span>
                    </Link>
                  </td>
                  <td className="nw" data-l="Arrivée prévue">
                    {formatHorodatage(d.arrivee, infos.fuseau)}
                  </td>
                  <td className="nw" data-l="Contrôle">
                    {d.controlePrevu ? formatDate(d.controlePrevu) : "à programmer"}
                  </td>
                  <td data-l="État">
                    {d.decision ? (
                      <span className={`v-tag ${NIVEAU_DECISION_IMPORT[d.decision]}`}>{LIBELLES_DECISION_IMPORT[d.decision]}</span>
                    ) : (
                      <span className={`v-tag ${NIVEAU_ETAT_IMPORT[d.etat]}`}>{LIBELLES_ETAT_IMPORT[d.etat]}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="boite" s={28} w={2} />
          <b>Aucune demande de contrôle</b>
          <span className="v-help">
            Avant l&apos;enlèvement de produits pharmaceutiques importés, demandez leur contrôle au moins {reglage.preavis_heures} heures avant l&apos;arrivée.
          </span>
        </div>
      )}
    </Coquille>
  );
}
