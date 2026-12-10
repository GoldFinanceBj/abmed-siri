import Link from "next/link";
import { Coquille } from "@/composants/coquille";
import { HistoireAutorisation } from "@/composants/homologation/histoire";
import { Icone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { typesAuDepot } from "@/modules/homologation/depot";
import { produitsDuCompte } from "@/modules/homologation/portail";
import { montantEnClair } from "@/modules/homologation/regles";
import { histoires } from "@/modules/homologation/vie";

export const metadata = { title: "Mes produits · SIRI" };

// Les AMM des titulaires que le compte représente (dans son périmètre), leur
// fin de validité, leur prix en vigueur et leur historique (délivrance,
// renouvellements, variations, prix), et le renouvellement : en cours, ou à
// ouvrir d'un clic.

const STATUTS: Record<string, { libelle: string; classe: string }> = {
  valide: { libelle: "En vigueur", classe: "t-fait" },
  expiree: { libelle: "Expirée", classe: "t-warn" },
  suspendue: { libelle: "Suspendue", classe: "t-alerte" },
  retiree: { libelle: "Retirée", classe: "t-neutre" },
  refusee: { libelle: "Refusée", classe: "t-neutre" },
};

export default async function MesProduits() {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const [titulaires, depot] = await Promise.all([produitsDuCompte(sql, compte.id), typesAuDepot(sql, jour, "portail")]);
  const vies = await histoires(sql, titulaires.flatMap((t) => t.autorisations.map((a) => a.id)), jour, false);
  // Type de renouvellement ouvert au portail (le premier, s'il y en a plusieurs).
  const renouveler = depot.types.find((t) => t.type.famille === "renouvellement" && !t.ferme)?.type.code ?? null;
  const vide = titulaires.every((t) => !t.autorisations.length && !t.demandes.length);
  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/produits" groupe="Mon espace" titre="Mes produits">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Autorisations de mise sur le marché</div>
          <h1 className="titre">Mes produits</h1>
        </div>
      </div>
      {vide ? (
        <div className="vide-c">
          <Icone n="produits" s={28} w={2} />
          <b>Aucun produit dans votre périmètre</b>
          <span className="v-help">Les AMM des titulaires que vous représentez apparaîtront ici, avec leur fin de validité.</span>
        </div>
      ) : (
        titulaires.map(({ representation: r, autorisations, demandes }) => (
          <section key={r.id} style={{ marginBottom: 22 }}>
            {titulaires.length > 1 ? (
              <div className="gt-h">
                <h2>{r.organisation}</h2>
                <span className="gt-n">{autorisations.length}</span>
              </div>
            ) : null}
            <div className="v-card tab-w">
              <table className="t">
                <thead>
                  <tr>
                    <th>Produit</th>
                    <th>AMM</th>
                    <th>Fin de validité</th>
                    <th>Statut</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {autorisations.map((a) => {
                    const s = STATUTS[a.statut] ?? { libelle: a.statut, classe: "t-neutre" };
                    return (
                      <tr key={a.id}>
                        <td>
                          <b>{a.produit ?? "—"}</b>
                          {a.forme ? <span className="v-help"> · {a.forme}</span> : null}
                          <HistoireAutorisation h={vies[a.id]} espace="usagers" />
                        </td>
                        <td className="nw" data-l="AMM">
                          {a.numero}
                          {vies[a.id]?.prix ? <small className="v-help"><br />Prix grossiste HT : {montantEnClair(vies[a.id]!.prix!.montant)}</small> : null}
                        </td>
                        <td className="nw" data-l="Fin de validité">{formatDate(a.expire_le)}</td>
                        <td data-l="Statut">
                          <span className={`v-tag ${s.classe}`}>{s.libelle}</span>
                        </td>
                        <td className="nw">
                          {a.renouvellement ? (
                            <Link className="lien" href={`/mon-espace/${a.renouvellement}`}>
                              Renouvellement en cours ({a.renouvellement})
                            </Link>
                          ) : renouveler && (a.statut === "valide" || a.statut === "expiree") ? (
                            <Link
                              className="v-btn ghost sm"
                              href={`/mon-espace/demandes/nouvelle?rep=${r.id}&type=${renouveler}&autorisation=${a.id}`}
                            >
                              Renouveler
                            </Link>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                  {demandes.map((d) => (
                    <tr key={d.numero}>
                      <td>
                        <Link className="t-lien" href={d.depose_le ? `/mon-espace/${d.numero}` : `/mon-espace/demandes/${d.numero}`}>
                          <b>{d.objet}</b>
                        </Link>
                      </td>
                      <td className="nw" data-l="AMM">
                        en cours ({d.numero})
                      </td>
                      <td className="nw" data-l="Fin de validité">—</td>
                      <td data-l="Statut">
                        <span className="v-tag t-cours">{d.depose_le ? d.etape : "En préparation"}</span>
                      </td>
                      <td />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))
      )}
    </Coquille>
  );
}
