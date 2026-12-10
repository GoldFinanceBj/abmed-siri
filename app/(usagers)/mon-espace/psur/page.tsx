import Link from "next/link";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { psurDuCompte } from "@/modules/vigilance/psur";
import { LIBELLES_DECISION_PSUR, LIBELLES_ETAT_PSUR_PORTAIL, lienPsurPortail, TAG_ETAT_PSUR } from "@/modules/vigilance/psur-regles";

export const metadata = { title: "Rapports périodiques · SIRI" };

// Les rapports périodiques de sécurité (PSUR) des AMM que le compte
// représente : ceux déposés au portail, ceux que l'agence a reçus autrement,
// et ceux qu'elle a demandés pour un renouvellement (VIG-09).

export default async function MesRapportsPeriodiques() {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const { amm, rapports } = await psurDuCompte(base(pays), compte);
  const attendus = rapports.filter((r) => r.etat === "complements").length;
  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/psur" groupe="Mon espace" titre="Rapports périodiques">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Pharmacovigilance</div>
          <h1 className="titre">Rapports périodiques de sécurité</h1>
          <p className="v-help">Les PSUR de vos produits autorisés, transmis à l&apos;{infos.agence}, et la conclusion de son évaluation.</p>
        </div>
        {amm.length ? (
          <Link className="v-btn primary" href="/mon-espace/psur/nouveau">
            <Icone n="plus" s={16} w={2} />
            Déposer un rapport
          </Link>
        ) : null}
      </div>
      {attendus ? (
        <p className="frm-ok par-ok vig-att" role="status">
          L&apos;agence attend des compléments de votre part sur {attendus === 1 ? "un rapport" : `${attendus} rapports`}.
        </p>
      ) : null}
      {!amm.length ? (
        <div className="vide-c">
          <Icone n="produits" s={28} w={2} />
          <b>Aucune AMM à votre nom</b>
          <span className="v-help">Les rapports périodiques se déposent pour un produit autorisé du titulaire que vous représentez.</span>
        </div>
      ) : !rapports.length ? (
        <div className="vide-c">
          <Icone n="fichier" s={28} w={2} />
          <b>Aucun rapport pour l&apos;instant</b>
          <span className="v-help">Les rapports que vous déposez ici apparaissent dans cette liste, avec la conclusion de l&apos;agence.</span>
        </div>
      ) : (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Rapport</th>
                <th>Période</th>
                <th>Reçu le</th>
                <th>État</th>
              </tr>
            </thead>
            <tbody>
              {rapports.map((r) => (
                <tr key={r.numero}>
                  <td>
                    <Link className="t-lien" href={lienPsurPortail(r.numero)}>
                      <b>{r.produit}</b>
                    </Link>
                    <div className="v-help">
                      {r.numero} · AMM {r.amm}
                      {r.dossier ? ` · demandé au renouvellement ${r.dossier}` : ""}
                    </div>
                  </td>
                  <td className="nw" data-l="Période">
                    {formatDate(r.periodeDebut)} → {formatDate(r.periodeFin)}
                  </td>
                  <td className="nw" data-l="Reçu le">
                    {formatDate(r.recuLe)}
                  </td>
                  <td data-l="État">
                    <span className={`v-tag ${TAG_ETAT_PSUR[r.etat]}`}>{LIBELLES_ETAT_PSUR_PORTAIL[r.etat]}</span>
                    {r.decision ? <div className="v-help">{LIBELLES_DECISION_PSUR[r.decision]}</div> : null}
                    {r.etat === "complements" && r.complementAvant ? <div className="v-help">réponse avant le {formatDate(r.complementAvant)}</div> : null}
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
