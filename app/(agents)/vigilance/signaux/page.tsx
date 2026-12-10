import Link from "next/link";
import { notFound } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { Icone, type NomIcone } from "@/composants/icones";
import { exigerCompte, peutEnregistrerPsur, peutOuvrirSignal, peutVoirVigilance } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, formatHorodatage, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { listePsur } from "@/modules/vigilance/psur";
import { LIBELLES_DECISION_PSUR, LIBELLES_ETAT_PSUR, lienPsur, TAG_ETAT_PSUR } from "@/modules/vigilance/psur-regles";
import { listeSignaux } from "@/modules/vigilance/signaux";
import { LIBELLES_CONCLUSION_SIGNAL, LIBELLES_ETAT_SIGNAL, LIBELLES_ORIGINE_SIGNAL, lienSignal, TAG_ETAT_SIGNAL } from "@/modules/vigilance/signaux-regles";

// Signaux et mesures (VIG-07, SUR-02) : les signaux ouverts sur les produits
// du référentiel, leur état, les cas qui les fondent et la mesure décidée ;
// puis les rapports périodiques des titulaires (PSUR, VIG-09) à évaluer.

export const metadata = { title: "Signaux et mesures · SIRI" };

const FILTRES = { en_cours: "En cours", miens: "Mes signaux", clos: "Clos", tous: "Tous" } as const;
type Filtre = keyof typeof FILTRES;

export default async function SignauxEtMesures({ searchParams }: { searchParams: Promise<{ f?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutVoirVigilance(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const f = (await searchParams).f;
  const filtre: Filtre = f && Object.hasOwn(FILTRES, f) ? (f as Filtre) : "en_cours";
  const [tous, psur] = await Promise.all([listeSignaux(base(pays), compte), listePsur(base(pays), compte)]);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const moi = [compte.id, ...compte.supplee];
  const liste =
    filtre === "tous" ? tous
    : filtre === "clos" ? tous.filter((x) => x.etat === "clos")
    : filtre === "miens" ? tous.filter((x) => x.etat !== "clos" && moi.includes(x.piloteId))
    : tous.filter((x) => x.etat !== "clos");
  const ouverts = tous.filter((x) => x.etat !== "clos");
  const aEvaluer = psur.filter((x) => x.etat === "a_evaluer").length;
  const kpis: [string, number, string, string, NomIcone][] = [
    ["Signaux ouverts", ouverts.length, "tous produits", "", "cible"],
    ["À valider", ouverts.filter((x) => x.etat === "validation").length, "est-ce bien un signal ?", ouverts.some((x) => x.etat === "validation") ? "warn" : "", "horloge"],
    ["Devant une instance", ouverts.filter((x) => x.saisine).length, "avis attendu", "", "instance"],
    ["Mesures à mettre en œuvre", ouverts.reduce((n, x) => n + x.mesuresOuvertes, 0), "à constater", ouverts.some((x) => x.mesuresOuvertes) ? "crit" : "", "alerte"],
  ];
  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/signaux" groupe="Vigilance" titre="Signaux et mesures">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Pharmacovigilance · VIG-07</div>
          <h1 className="titre">Signaux et mesures</h1>
          <p className="v-help">
            Un signal relie un produit du référentiel à un effet. Son pilote le valide, y rattache les cas, le soumet au besoin à une instance, décide des
            mesures et en constate la mise en œuvre.
          </p>
        </div>
        {peutOuvrirSignal(compte) ? (
          <Link className="v-btn" href="/vigilance/signaux/nouveau">
            <Icone n="plus" s={16} w={2} />
            Ouvrir un signal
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
          <Link key={k} className="chip" href={k === "en_cours" ? "/vigilance/signaux" : `/vigilance/signaux?f=${k}`} aria-pressed={filtre === k}>
            {FILTRES[k]}
          </Link>
        ))}
      </div>
      {liste.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Signal</th>
                <th>Origine</th>
                <th>Cas liés</th>
                <th>État</th>
                <th>Mesure</th>
                <th>Pilote</th>
              </tr>
            </thead>
            <tbody>
              {liste.map((x, i) => (
                <tr key={x.numero} className="clic" style={{ "--i": i } as React.CSSProperties}>
                  <td>
                    <Link href={lienSignal(x.numero)} className="t-dos t-lien">
                      <b>{x.numero}</b>
                      <span>
                        {x.titre} · ouvert le {formatHorodatage(x.ouvertLe, infos.fuseau)}
                      </span>
                    </Link>
                  </td>
                  <td data-l="Origine">{LIBELLES_ORIGINE_SIGNAL[x.origine]}</td>
                  <td className="nw" data-l="Cas liés">
                    {x.nbCas || <span className="v-help">aucun</span>}
                  </td>
                  <td className="nw" data-l="État">
                    <span className={`v-tag ${TAG_ETAT_SIGNAL[x.etat]}`}>{LIBELLES_ETAT_SIGNAL[x.etat]}</span>
                    {x.saisine ? <span className="v-tag t-cours vig-at">{x.saisine === "inscrit" ? "Inscrit à une séance" : "Saisine en attente"}</span> : null}
                    {x.etat === "surveillance" && x.revoirLe ? (
                      <div className={`v-help${x.revoirLe <= jour ? " vig-retard" : ""}`}>Prochain point le {formatDate(x.revoirLe)}</div>
                    ) : null}
                    {x.conclusion ? <div className="v-help">{LIBELLES_CONCLUSION_SIGNAL[x.conclusion]}</div> : null}
                  </td>
                  <td data-l="Mesure">
                    {x.derniereMesure ?? <span className="v-help">—</span>}
                    {x.mesuresOuvertes ? <div className="v-help">{x.mesuresOuvertes} à mettre en œuvre</div> : null}
                  </td>
                  <td data-l="Pilote">{x.pilote}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="cible" s={28} w={2} />
          <b>{filtre === "clos" ? "Aucun signal clos" : filtre === "miens" ? "Vous ne pilotez aucun signal en cours" : filtre === "tous" ? "Aucun signal" : "Aucun signal en cours"}</b>
          <span className="v-help">Un signal s&apos;ouvre depuis cet écran, ou depuis la fiche d&apos;un cas qui le fait naître.</span>
        </div>
      )}
      <section className="sec vig-psur">
        <div className="sec-h">
          <div>
            <h2>
              <Icone n="fichier" s={18} /> Rapports périodiques des titulaires (PSUR)
            </h2>
            <div className="v-help">{aEvaluer ? pluriel(aEvaluer, "rapport à évaluer", "rapports à évaluer") : "À jour"}</div>
          </div>
          {peutEnregistrerPsur(compte) ? (
            <Link className="v-btn ghost" href="/vigilance/psur/nouveau">
              <Icone n="plus" s={16} w={2} />
              Enregistrer un rapport reçu
            </Link>
          ) : null}
        </div>
        {psur.length ? (
          <div className="v-card tab-w">
            <table className="t">
              <thead>
                <tr>
                  <th>Rapport</th>
                  <th>Période</th>
                  <th>Reçu le</th>
                  <th>À évaluer avant</th>
                  <th>État</th>
                </tr>
              </thead>
              <tbody>
                {psur.map((x, i) => (
                  <tr key={x.numero} className="clic" style={{ "--i": i } as React.CSSProperties}>
                    <td>
                      <Link href={lienPsur(x.numero)} className="t-dos t-lien">
                        <b>{x.produit}</b>
                        <span>
                          {x.numero} · {x.titulaire}
                          {x.dossier ? ` · demandé par l'homologation (${x.dossier})` : ""}
                        </span>
                      </Link>
                    </td>
                    <td className="nw" data-l="Période">
                      {formatDate(x.periodeDebut)} → {formatDate(x.periodeFin)}
                    </td>
                    <td className="nw" data-l="Reçu le">
                      {formatDate(x.recuLe)}
                    </td>
                    <td className="nw" data-l="À évaluer avant">
                      {x.etat === "evalue" ? (
                        <span className="v-help">—</span>
                      ) : (
                        <span className={x.etat === "a_evaluer" && x.evaluerAvant < jour ? "vig-retard" : undefined}>{formatDate(x.evaluerAvant)}</span>
                      )}
                    </td>
                    <td className="nw" data-l="État">
                      <span className={`v-tag ${TAG_ETAT_PSUR[x.etat]}`}>{LIBELLES_ETAT_PSUR[x.etat]}</span>
                      {x.decision ? <div className="v-help">{LIBELLES_DECISION_PSUR[x.decision]}</div> : null}
                      {x.etat === "complements" && x.complementAvant ? <div className="v-help">Réponse attendue le {formatDate(x.complementAvant)}</div> : null}
                      {x.etat !== "evalue" && x.evaluateur ? <div className="v-help">{x.evaluateur}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="vide-c">
            <Icone n="fichier" s={28} w={2} />
            <b>Aucun rapport périodique</b>
            <span className="v-help">Les titulaires déposent leurs rapports au portail ; un rapport reçu autrement s&apos;enregistre ici.</span>
          </div>
        )}
      </section>
    </Coquille>
  );
}
