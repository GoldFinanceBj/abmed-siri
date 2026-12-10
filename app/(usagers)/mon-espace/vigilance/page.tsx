import Link from "next/link";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { casDuPortail, organisationsDuDeclarant } from "@/modules/vigilance/cas";
import { LIBELLES_NATURE_CAS, slugCas, type EtatCas } from "@/modules/vigilance/cas-regles";

export const metadata = { title: "Déclarations de vigilance · SIRI" };

// Les cas que le titulaire a déclarés depuis son portail : leur état dit
// comme au déclarant (rien de l'évaluation), et ceux où l'agence attend une
// information.

const ETATS: Record<EtatCas, { libelle: string; classe: string }> = {
  a_trier: { libelle: "Reçue", classe: "t-cours" },
  complement: { libelle: "Information demandée", classe: "t-warn" },
  evaluation: { libelle: "En évaluation", classe: "t-cours" },
  clos: { libelle: "Examinée", classe: "t-fait" },
  non_retenu: { libelle: "Examinée", classe: "t-neutre" },
  fusionne: { libelle: "Rattachée à un cas", classe: "t-neutre" },
};

export default async function MesDeclarations() {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const [cas, organisations] = await Promise.all([casDuPortail(sql, compte), organisationsDuDeclarant(sql, compte)]);
  const attendus = cas.filter((c) => c.etat === "complement").length;
  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/vigilance" groupe="Mon espace" titre="Déclarations de vigilance">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Pharmacovigilance</div>
          <h1 className="titre">Déclarations de vigilance</h1>
          <p className="v-help">
            Effets indésirables, manifestations après vaccination et erreurs médicamenteuses portés à votre connaissance, déclarés à l&apos;{infos.agence}.
          </p>
        </div>
        {organisations.length ? (
          <Link className="v-btn primary" href="/mon-espace/vigilance/nouvelle">
            <Icone n="plus" s={16} w={2} />
            Déclarer un cas
          </Link>
        ) : null}
      </div>
      {attendus ? (
        <p className="frm-ok par-ok vig-att" role="status">
          L&apos;agence attend une information de votre part sur {attendus === 1 ? "une déclaration" : `${attendus} déclarations`}.
        </p>
      ) : null}
      {!organisations.length ? (
        <div className="vide-c">
          <Icone n="utilisateur" s={28} w={2} />
          <b>Vous n&apos;agissez pour aucun titulaire</b>
          <span className="v-help">
            Pour déclarer au nom d&apos;un laboratoire, son responsable vous invite depuis « Utilisateurs et mandats ». Un patient ou un professionnel déclare sans compte, sur{" "}
            <Link href="/declarer">la page publique</Link>.
          </span>
        </div>
      ) : !cas.length ? (
        <div className="vide-c">
          <Icone n="activite" s={28} w={2} />
          <b>Aucune déclaration pour l&apos;instant</b>
          <span className="v-help">Les cas que vous déclarez ici apparaissent dans cette liste, avec leur état.</span>
        </div>
      ) : (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Déclaration</th>
                <th>Médicament</th>
                <th>Effet</th>
                <th>Reçue le</th>
                <th>État</th>
              </tr>
            </thead>
            <tbody>
              {cas.map((c) => {
                const e = ETATS[c.etat];
                return (
                  <tr key={c.numero}>
                    <td className="nw">
                      <Link className="t-lien" href={`/mon-espace/vigilance/${slugCas(c.numero)}`}>
                        <b>{c.numero}</b>
                      </Link>
                      <div className="v-help">
                        {LIBELLES_NATURE_CAS[c.nature]}
                        {organisations.length > 1 ? ` · ${c.organisation}` : ""}
                      </div>
                    </td>
                    <td data-l="Médicament">{c.produit}</td>
                    <td className="vig-ef" data-l="Effet">
                      {c.effet}
                    </td>
                    <td className="nw" data-l="Reçue le">
                      {formatDate(aujourdhui(c.recuLe, infos.fuseau))}
                    </td>
                    <td data-l="État">
                      <span className={`v-tag ${e.classe}`}>{e.libelle}</span>
                      {c.etat === "complement" && c.complementAvant ? <div className="v-help">avant le {formatDate(c.complementAvant)}</div> : null}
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
