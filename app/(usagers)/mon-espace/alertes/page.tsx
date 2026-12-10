import Link from "next/link";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { alertesPortail } from "@/modules/vigilance/alertes";
import { LIBELLES_NATURE_ALERTE, lienAlertePortail } from "@/modules/vigilance/alertes-regles";

export const metadata = { title: "Alertes qualité · SIRI" };

// Les alertes qualité adressées aux établissements que le compte représente
// (SUR-02) : chaque établissement accuse réception et dit s'il détient les
// lots visés.

export default async function MesAlertes() {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const alertes = await alertesPortail(base(pays), compte);
  const aFaire = alertes.filter((a) => a.etat === "diffusee").reduce((n, a) => n + a.etablissements.filter((e) => !e.accuseLe).length, 0);
  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/alertes" groupe="Mon espace" titre="Alertes qualité">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Alertes de l&apos;{infos.agence}</div>
          <h1 className="titre">Alertes qualité</h1>
          <p className="v-help">Produits de qualité inférieure, falsifiés ou non autorisés signalés à vos établissements. Accusez réception et dites si vous détenez les lots.</p>
        </div>
      </div>
      {aFaire ? (
        <p className="frm-ok par-ok vig-att" role="status">
          {aFaire === 1 ? "Un accusé de réception est attendu" : `${aFaire} accusés de réception sont attendus`} : ouvrez l&apos;alerte et répondez pour chaque établissement.
        </p>
      ) : null}
      {!alertes.length ? (
        <div className="vide-c">
          <Icone n="alerte" s={28} w={2} />
          <b>Aucune alerte pour vos établissements</b>
          <span className="v-help">Les alertes de l&apos;agence qui visent vos établissements apparaissent ici.</span>
        </div>
      ) : (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Alerte</th>
                <th>Lots</th>
                <th>Diffusée le</th>
                <th>Votre accusé</th>
              </tr>
            </thead>
            <tbody>
              {alertes.map((a) => {
                const attente = a.etablissements.filter((e) => !e.accuseLe).length;
                return (
                  <tr key={a.numero}>
                    <td>
                      <Link className="t-lien" href={lienAlertePortail(a.numero)}>
                        <b>{a.titre}</b>
                      </Link>
                      <div className="v-help">
                        {a.numero} · {LIBELLES_NATURE_ALERTE[a.nature]} · {a.designation}
                      </div>
                    </td>
                    <td data-l="Lots">{a.lots.length ? a.lots.join(", ") : <span className="v-help">non précisés</span>}</td>
                    <td className="nw" data-l="Diffusée le">
                      {formatHorodatage(a.diffuseeLe, infos.fuseau)}
                    </td>
                    <td data-l="Accusé">
                      {a.etat === "levee" ? (
                        <span className="v-tag t-fait">Alerte levée</span>
                      ) : attente ? (
                        <>
                          <span className="v-tag t-alerte">À faire</span>
                          <div className="v-help">
                            {a.etablissements.length > 1 ? `${attente} sur ${a.etablissements.length} établissements · ` : ""}avant le {formatDate(a.accusesAvant)}
                          </div>
                        </>
                      ) : (
                        <span className="v-tag t-fait">Reçu</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Coquille>
  );
}
