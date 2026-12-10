import Link from "next/link";
import { notFound } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { exigerCompte, peutEnregistrerImport, peutVoirInspection } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { listeImports, reglageImport } from "@/modules/inspection/importations";
import {
  LIBELLES_DECISION_IMPORT,
  LIBELLES_ETAT_IMPORT,
  LIBELLES_RISQUE_IMPORT,
  NIVEAU_DECISION_IMPORT,
  NIVEAU_ETAT_IMPORT,
  NIVEAU_RISQUE_IMPORT,
} from "@/modules/inspection/importations-regles";

// Contrôle technique à l'importation (IP-POS-0002) : les demandes, rangées par
// la priorité puis l'arrivée la plus proche — et non par l'ordre de dépôt.

export const metadata = { title: "Contrôle à l'importation · SIRI" };

export default async function Importations({ searchParams }: { searchParams: Promise<{ f?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutVoirInspection(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const toutes = (await searchParams).f === "toutes";
  const sql = base(pays);
  const [liste, reglage] = await Promise.all([listeImports(sql, compte, toutes), reglageImport(sql)]);
  const aProgrammer = liste.filter((x) => x.etat === "a_programmer").length;
  const aDecider = liste.filter((x) => x.etat === "a_decider").length;
  return (
    <Coquille compte={compte} pays={infos} actif="/inspection/importations" groupe="Inspection" titre="Importations">
      <div className="ent-p">
        <div>
          <div className="v-kicker">IP-POS-0002 · préavis {reglage.preavis_heures} h, contrôle sur site</div>
          <h1 className="titre">Contrôle à l&apos;importation</h1>
          <p className="v-help">
            {[aProgrammer ? `${aProgrammer} à programmer` : "", aDecider ? `${aDecider} à décider` : ""].filter(Boolean).join(", ").replace(/^./, (x) => x.toUpperCase()) || "Rien en attente"}. Les
            importateurs déposent leur demande depuis leur espace ; celles reçues par courriel, courrier ou à l&apos;agence s&apos;enregistrent ici.
          </p>
        </div>
        {peutEnregistrerImport(compte) ? (
          <Link className="v-btn" href="/inspection/importations/nouvelle">
            <Icone n="plus" s={16} w={2} />
            Enregistrer une demande
          </Link>
        ) : null}
      </div>
      <div className="chips ref-f">
        <Link className="chip" href="/inspection/importations" aria-pressed={!toutes}>
          À traiter
        </Link>
        <Link className="chip" href="/inspection/importations?f=toutes" aria-pressed={toutes}>
          Toutes
        </Link>
      </div>
      {liste.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Demande</th>
                <th>Arrivée</th>
                <th>Préavis</th>
                <th>Inspecteur</th>
                <th>Priorité</th>
                <th>État</th>
              </tr>
            </thead>
            <tbody>
              {liste.map((x) => (
                <tr key={x.numero} className="clic">
                  <td>
                    <Link href={`/inspection/importations/${x.slug}`} className="t-dos t-lien">
                      <b>{x.numero}</b>
                      <span>
                        {x.importateur} · {x.lots} lot{x.lots > 1 ? "s" : ""}
                        {x.horsMarge ? `, ${x.horsMarge} sous la marge` : ""}
                      </span>
                    </Link>
                  </td>
                  <td className="nw" data-l="Arrivée">
                    {formatHorodatage(x.arrivee, infos.fuseau)}
                  </td>
                  <td className="nw" data-l="Préavis">
                    <span className={`v-tag ${x.preavis >= x.preavisExige ? "t-fait" : "t-alerte"}`}>{Math.max(x.preavis, 0)} h</span>
                  </td>
                  <td data-l="Inspecteur">
                    {x.inspecteurs.length ? (
                      <div>
                        {x.inspecteurs.join(", ")}
                        {x.controlePrevu ? <div className="v-help">le {formatDate(x.controlePrevu)}</div> : null}
                      </div>
                    ) : (
                      <span className="v-help">à désigner</span>
                    )}
                  </td>
                  <td className="nw" data-l="Priorité">
                    <span className={`v-tag ${NIVEAU_RISQUE_IMPORT[x.priorite]}`}>
                      {LIBELLES_RISQUE_IMPORT[x.priorite]}
                      {x.prioriteConfirmee ? "" : " (proposée)"}
                    </span>
                  </td>
                  <td className="nw" data-l="État">
                    {x.decision ? (
                      <span className={`v-tag ${NIVEAU_DECISION_IMPORT[x.decision]}`}>{LIBELLES_DECISION_IMPORT[x.decision]}</span>
                    ) : (
                      <span className={`v-tag ${NIVEAU_ETAT_IMPORT[x.etat]}`}>{LIBELLES_ETAT_IMPORT[x.etat]}</span>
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
          <b>{toutes ? "Aucune demande de contrôle" : "Aucune demande à traiter"}</b>
          <span className="v-help">Les demandes déposées par les importateurs arrivent ici d&apos;elles-mêmes, avec leur préavis et leurs marges de péremption.</span>
        </div>
      )}
    </Coquille>
  );
}
