import Link from "next/link";
import { notFound } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { Icone, type NomIcone } from "@/composants/icones";
import { exigerCompte, peutRedigerAlerte, peutVoirAlertes } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { listeAlertes } from "@/modules/vigilance/alertes";
import { LIBELLES_ETAT_ALERTE, LIBELLES_NATURE_ALERTE, lienAlerte, TAG_ETAT_ALERTE } from "@/modules/vigilance/alertes-regles";

// Alertes qualité (VIG-06, SUR-02) : les alertes sur les produits de
// qualité inférieure, non autorisés ou falsifiés — brouillons à diffuser,
// alertes en cours avec leurs accusés de réception, alertes levées.

export const metadata = { title: "Alertes qualité · SIRI" };

const FILTRES = { en_cours: "En cours", levees: "Levées", toutes: "Toutes" } as const;
type Filtre = keyof typeof FILTRES;

export default async function AlertesQualite({ searchParams }: { searchParams: Promise<{ f?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutVoirAlertes(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const f = (await searchParams).f;
  const filtre: Filtre = f && Object.hasOwn(FILTRES, f) ? (f as Filtre) : "en_cours";
  const tous = await listeAlertes(base(pays), compte);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const liste =
    filtre === "toutes" ? tous
    : filtre === "levees" ? tous.filter((x) => x.etat === "levee" || x.etat === "abandonnee")
    : tous.filter((x) => x.etat === "brouillon" || x.etat === "diffusee");
  const diffusees = tous.filter((x) => x.etat === "diffusee");
  const destinataires = diffusees.reduce((n, x) => n + x.destinataires, 0);
  const accuses = diffusees.reduce((n, x) => n + x.accuses, 0);
  const retard = diffusees.filter((x) => x.accusesAvant && x.accusesAvant < jour && x.accuses < x.destinataires).length;
  const kpis: [string, string | number, string, string, NomIcone][] = [
    ["Alertes en cours", diffusees.length, `dont ${diffusees.filter((x) => x.publique).length} publiques`, diffusees.length ? "crit" : "", "alerte"],
    ["Brouillons", tous.filter((x) => x.etat === "brouillon").length, "à diffuser", tous.some((x) => x.etat === "brouillon") ? "warn" : "", "fichier"],
    ["Accusés reçus", destinataires ? `${Math.round((accuses / destinataires) * 100)} %` : "—", destinataires ? `${accuses} sur ${destinataires} destinataires` : "aucun destinataire", "", "check"],
    ["Accusés en retard", retard, retard ? "alertes à relancer" : "à jour", retard ? "warn" : "", "horloge"],
  ];
  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/alertes" groupe="Vigilance" titre="Alertes qualité">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Vigilance · VIG-06 · SUR-02</div>
          <h1 className="titre">Alertes qualité</h1>
          <p className="v-help">
            Une alerte signale un produit falsifié, de qualité inférieure ou non autorisé. Rédigée en brouillon, elle se diffuse au public et aux
            établissements visés ; chacun accuse réception et dit s&apos;il détient les lots.
          </p>
        </div>
        {peutRedigerAlerte(compte) ? (
          <Link className="v-btn crit" href="/vigilance/alertes/nouvelle">
            <Icone n="plus" s={16} w={2} />
            Émettre une alerte
          </Link>
        ) : null}
      </div>
      <div className="kpis">
        {kpis.map(([t, x, note, niv, ic], i) => (
          <div key={t} className={`v-card kpi ${niv}`} style={{ "--i": i } as React.CSSProperties}>
            <div className="kpi-h">
              <span className="kpi-ic">
                <Icone n={ic} s={16} />
              </span>
              <span className="v-kicker">{t}</span>
            </div>
            <div className="n">{x}</div>
            <div className="v-help">{note}</div>
          </div>
        ))}
      </div>
      <div className="chips ref-f">
        {(Object.keys(FILTRES) as Filtre[]).map((k) => (
          <Link key={k} className="chip" href={k === "en_cours" ? "/vigilance/alertes" : `/vigilance/alertes?f=${k}`} aria-pressed={filtre === k}>
            {FILTRES[k]}
          </Link>
        ))}
      </div>
      {liste.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Alerte</th>
                <th>Mesure</th>
                <th>Diffusée le</th>
                <th>Accusés</th>
                <th>État</th>
              </tr>
            </thead>
            <tbody>
              {liste.map((x, i) => (
                <tr key={x.numero} className="clic" style={{ "--i": i } as React.CSSProperties}>
                  <td>
                    <Link href={lienAlerte(x.numero)} className="t-dos t-lien">
                      <b>{x.titre}</b>
                      <span>
                        {x.numero} · {LIBELLES_NATURE_ALERTE[x.nature]}
                        {x.lots.length ? ` · ${x.lots.length === 1 ? "lot" : "lots"} ${x.lots.slice(0, 3).join(", ")}${x.lots.length > 3 ? "…" : ""}` : ""}
                      </span>
                    </Link>
                  </td>
                  <td data-l="Mesure">{x.mesure}</td>
                  <td className="nw" data-l="Diffusée le">
                    {x.diffuseeLe ? formatHorodatage(x.diffuseeLe, infos.fuseau) : <span className="v-help">rédigée le {formatHorodatage(x.redigeeLe, infos.fuseau)}</span>}
                  </td>
                  <td className="nw" data-l="Accusés">
                    {x.destinataires ? (
                      <>
                        {x.accuses} / {x.destinataires}
                        {x.etat === "diffusee" && x.accusesAvant && x.accuses < x.destinataires ? (
                          <div className={`v-help${x.accusesAvant < jour ? " vig-retard" : ""}`}>attendus avant le {formatDate(x.accusesAvant)}</div>
                        ) : null}
                      </>
                    ) : (
                      <span className="v-help">—</span>
                    )}
                  </td>
                  <td className="nw" data-l="État">
                    <span className={`v-tag ${TAG_ETAT_ALERTE[x.etat]}`}>{LIBELLES_ETAT_ALERTE[x.etat]}</span>
                    {x.publique !== null ? <div className="v-help">{x.publique ? "publiée au répertoire" : "interne (non publiée)"}</div> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="alerte" s={28} w={2} />
          <b>{filtre === "levees" ? "Aucune alerte levée" : filtre === "toutes" ? "Aucune alerte" : "Aucune alerte en cours"}</b>
          <span className="v-help">Une alerte s&apos;émet depuis cet écran, ou depuis la fiche du signal qui la fait naître.</span>
        </div>
      )}
    </Coquille>
  );
}
