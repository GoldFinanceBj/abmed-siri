import Link from "next/link";
import { Coquille } from "@/composants/coquille";
import { TAG_RESULTAT } from "@/composants/demarches/laboratoire";
import { Icone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { analysesRecues } from "@/modules/demarches/laboratoire";
import { LIBELLES_RESULTAT, lienAnalysePortail } from "@/modules/demarches/laboratoire-regles";

export const metadata = { title: "Analyses demandées · SIRI" };

// Le portail d'un laboratoire partenaire : les demandes d'analyse que
// l'agence lui a confiées, pour les laboratoires que le compte représente.

export default async function AnalysesDemandees() {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const jour = aujourdhui(new Date(), infos.fuseau);
  const analyses = await analysesRecues(base(pays), compte, jour);
  const aFaire = analyses.filter((a) => a.repondre).length;
  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/analyses" groupe="Mon espace" titre="Analyses demandées">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Laboratoire partenaire</div>
          <h1 className="titre">Analyses demandées</h1>
          <p className="v-help">Les échantillons que l&apos;{infos.agence} confie à votre laboratoire. Répondez à chaque demande en joignant le certificat d&apos;analyse.</p>
        </div>
      </div>
      {aFaire ? (
        <p className="frm-ok par-ok vig-att" role="status">
          {aFaire === 1 ? "Une demande attend votre réponse." : `${aFaire} demandes attendent votre réponse.`}
        </p>
      ) : null}
      {!analyses.length ? (
        <div className="vide-c">
          <Icone n="echantillons" s={28} w={2} />
          <b>Aucune demande d&apos;analyse</b>
          <span className="v-help">Les demandes que l&apos;agence confie à votre laboratoire apparaissent ici, avec la date de réponse attendue.</span>
        </div>
      ) : (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Demande</th>
                <th>Confiée le</th>
                <th>Réponse attendue</th>
                <th>État</th>
              </tr>
            </thead>
            <tbody>
              {analyses.map((a) => (
                <tr key={a.numero}>
                  <td>
                    <Link className="t-lien" href={lienAnalysePortail(a.numero)}>
                      <b>{a.designation}</b>
                    </Link>
                    <div className="v-help">
                      {a.numero}
                      {a.lot ? ` · lot ${a.lot}` : ""} · {a.echantillons} échantillon{a.echantillons > 1 ? "s" : ""} · {a.laboratoire}
                    </div>
                  </td>
                  <td className="nw" data-l="Confiée le">
                    {a.confieeLe ? formatDate(a.confieeLe) : "—"}
                  </td>
                  <td className="nw" data-l="Réponse attendue">
                    {a.reponseAttendue ? formatDate(a.reponseAttendue) : "—"}
                    {a.enRetard ? <span className="v-tag t-alerte" style={{ marginLeft: 6 }}>En retard</span> : null}
                  </td>
                  <td data-l="État">
                    {a.resultat ? (
                      <span className={`v-tag ${TAG_RESULTAT[a.resultat]}`}>{LIBELLES_RESULTAT[a.resultat]}</span>
                    ) : a.repondre ? (
                      <span className="v-tag t-warn">À répondre</span>
                    ) : (
                      <span className="v-tag t-neutre">Close</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Coquille>
  );
}
