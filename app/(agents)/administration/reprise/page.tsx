import { notFound } from "next/navigation";
import type { CSSProperties } from "react";
import { RepriseDonnees } from "@/composants/administration/reprise";
import { Coquille } from "@/composants/coquille";
import { Icone, type NomIcone } from "@/composants/icones";
import { exigerCompte, peutReprendreDonnees } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatHorodatage, formatTaille, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { CIBLE_RECONCILIATION, NATURES } from "@/modules/reprise/regles";
import { etatReprise } from "@/modules/reprise/reprise";

export const metadata = { title: "Reprise des données · SIRI" };

const CHEMIN = "/administration/reprise";
const css = (v: Record<string, string | number>) => v as CSSProperties;
const pct = (x: number) => `${Math.round(x * 1000) / 10} %`.replace(".", ",");

// Administration → Reprise des données (droit administration.reprise ;
// REF-08, TEC-12) : le stock d'AMM et d'établissements tenu hors de SIRI
// entre par fichiers CSV, contrôlés ligne par ligne ; chaque reprise garde
// son fichier source et son rapport. Les chiffres comptent chaque numéro une
// fois, toutes tranches confondues.

export default async function Reprise() {
  const compte = await exigerCompte("agents");
  if (!peutReprendreDonnees(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const etat = await etatReprise(base(pays), compte);
  const h = (d: Date) => formatHorodatage(d, infos.fuseau);
  const { amm, etablissements } = etat.natures;
  const total = amm.total + etablissements.total;
  const enSiri = amm.enSiri + etablissements.enSiri;
  const aCorriger = amm.aCorriger + etablissements.aCorriger;
  const taux = total ? enSiri / total : null;
  const kpis: [string, string, string, NomIcone, string][] = [
    ["AMM reprises", amm.enSiri.toLocaleString("fr-FR"), amm.total ? `sur ${amm.total.toLocaleString("fr-FR")}` : "aucun fichier repris", "produits", ""],
    [
      "Établissements",
      etablissements.enSiri.toLocaleString("fr-FR"),
      etablissements.total ? `sur ${etablissements.total.toLocaleString("fr-FR")}` : "aucun fichier repris",
      "etab",
      "",
    ],
    ["Anomalies", aCorriger.toLocaleString("fr-FR"), aCorriger ? "à corriger" : "aucune ligne en attente", "alerte", aCorriger ? "warn" : ""],
    [
      "Réconciliation",
      taux === null ? "—" : pct(taux),
      `cible ${pct(CIBLE_RECONCILIATION)}`,
      "cible",
      taux === null || taux >= CIBLE_RECONCILIATION ? "" : "warn",
    ],
  ];

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Administration" titre="Reprise des données">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Administration · stock tenu hors de SIRI</div>
          <h1 className="titre">Reprise des données</h1>
        </div>
      </div>
      <p className="v-help par-i">
        Le stock d&apos;AMM et d&apos;établissements entre par un fichier CSV tiré du tableur ou de l&apos;ancienne base. Chaque ligne est contrôlée :
        reprise, déjà dans SIRI avec les mêmes valeurs, ou écartée avec la raison. Le fichier n&apos;écrit jamais par-dessus ce que SIRI tient
        déjà. Corrigez les lignes écartées dans le fichier, puis reprenez-le : ce qui est déjà repris est reconnu.
      </p>

      <div className="kpis">
        {kpis.map(([t, n, note, ic, niv], i) => (
          <div key={t} className={`v-card kpi ${niv}`} style={css({ "--i": i })}>
            <div className="kpi-h">
              <span className="kpi-ic">
                <Icone n={ic} s={16} />
              </span>
              <span className="v-kicker">{t}</span>
            </div>
            <div className="n">{n}</div>
            <div className="v-help">{note}</div>
          </div>
        ))}
      </div>

      <section className="itf-s" aria-labelledby="rp-fichier">
        <h2 className="v-h2" id="rp-fichier">
          Reprendre un fichier
        </h2>
        <div className="v-card boite">
          <RepriseDonnees />
        </div>
      </section>

      <section className="itf-s" aria-labelledby="rp-corriger">
        <div className="ent-s">
          <h2 className="v-h2" id="rp-corriger">
            À corriger
          </h2>
          {aCorriger > etat.aCorriger.length ? (
            <span className="v-help">Les {etat.aCorriger.length} plus récentes ; toutes figurent dans le rapport de chaque reprise.</span>
          ) : null}
        </div>
        {etat.aCorriger.length ? (
          <div className="v-card tab-w">
            <table className="t rp-t">
              <thead>
                <tr>
                  <th>Numéro</th>
                  <th>Nom</th>
                  <th>Contenu</th>
                  <th>Dernière lecture</th>
                  <th>À corriger</th>
                </tr>
              </thead>
              <tbody>
                {etat.aCorriger.map((x) => (
                  <tr key={`${x.nature}:${x.cle ?? x.fichier}:${x.ligne}`}>
                    <td className="nw">{x.cle ?? <span className="cir-s">sans numéro</span>}</td>
                    <td data-l="Nom">{x.libelle ?? <span className="cir-s">—</span>}</td>
                    <td data-l="Contenu">{NATURES[x.nature]}</td>
                    <td data-l="Dernière lecture">
                      {x.fichier}, ligne {x.ligne}
                      <div className="v-help">{h(x.le)}</div>
                    </td>
                    <td data-l="À corriger">
                      <ul className="rp-m">
                        {x.anomalies
                          .filter((a) => a.gravite === "bloquante")
                          .map((a, i) => (
                            <li key={i} className="bl">
                              {a.message}
                            </li>
                          ))}
                      </ul>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="v-card boite vide-c petit">
            <p className="v-help">{total ? "Aucune ligne en attente : tout ce qui a été lu est dans SIRI." : "Aucun fichier repris pour l'instant."}</p>
          </div>
        )}
      </section>

      <section className="itf-s" aria-labelledby="rp-lots">
        <h2 className="v-h2" id="rp-lots">
          Reprises effectuées
        </h2>
        {etat.lots.length ? (
          <div className="v-card tab-w">
            <table className="t rp-t">
              <thead>
                <tr>
                  <th>Quand</th>
                  <th>Fichier</th>
                  <th>Lignes</th>
                  <th>Réconciliation</th>
                  <th>Rapport</th>
                </tr>
              </thead>
              <tbody>
                {etat.lots.map((l) => (
                  <tr key={l.id}>
                    <td className="nw">
                      {h(l.cree_le)}
                      <div className="v-help">{l.par}</div>
                    </td>
                    <td data-l="Fichier">
                      <a href={`${CHEMIN}/${l.id}/source`} title={`Empreinte SHA-256 : ${l.sha256}`}>
                        {l.fichier_nom}
                      </a>
                      <div className="v-help">
                        {NATURES[l.nature]} · {formatTaille(l.taille)}
                      </div>
                    </td>
                    <td data-l="Lignes">
                      <span className="rp-n">
                        <span className="v-tag t-cours">{pluriel(l.reprises, "reprise", "reprises")}</span>
                        {l.deja ? <span className="v-tag t-neutre">{l.deja} déjà</span> : null}
                        {l.ecartees ? <span className="v-tag t-alerte">{pluriel(l.ecartees, "écartée", "écartées")}</span> : null}
                      </span>
                      <div className="v-help">
                        sur {pluriel(l.lignes, "ligne", "lignes")}
                        {l.organisations_creees ? ` · ${pluriel(l.organisations_creees, "organisation créée", "organisations créées")}` : ""}
                      </div>
                    </td>
                    <td data-l="Réconciliation" className="nw">
                      <b className={l.concordantes / l.lignes >= CIBLE_RECONCILIATION ? undefined : "rp-bas"}>{pct(l.concordantes / l.lignes)}</b>
                      <div className="v-help">{pluriel(l.concordantes, "ligne concordante", "lignes concordantes")}</div>
                    </td>
                    <td data-l="Rapport">
                      <a className="v-btn sm ghost" href={`${CHEMIN}/${l.id}/rapport`}>
                        <Icone n="telecharger" s={16} /> CSV
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="v-card boite vide-c petit">
            <p className="v-help">Aucune reprise pour l&apos;instant : partez du modèle de fichier, puis déposez le stock ci-dessus.</p>
          </div>
        )}
      </section>
    </Coquille>
  );
}
