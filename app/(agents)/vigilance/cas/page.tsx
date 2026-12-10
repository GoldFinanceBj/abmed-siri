import Link from "next/link";
import { notFound } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { exigerCompte, peutSaisirCas, peutVoirVigilance } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { compteursCas, listeCas } from "@/modules/vigilance/cas";
import { LIBELLES_ATTENTE } from "@/modules/vigilance/comites-regles";
import { echeanceCas, LIBELLES_CANAL_CAS, LIBELLES_DECLARANT, LIBELLES_ETAT_CAS, LIBELLES_NATURE_CAS, NIVEAU_ETAT_CAS, slugCas } from "@/modules/vigilance/cas-regles";

// Cas de vigilance (VIG-01 à VIG-05) : toutes les déclarations reçues —
// formulaire public, portail des titulaires, saisies des agents — avec
// l'échéance qui court (tri, évaluation, réponse du déclarant).

export const metadata = { title: "Cas de vigilance · SIRI" };

const FILTRES = { a_traiter: "À traiter", miens: "Mes cas", graves: "Graves", tous: "Tous" } as const;
type Filtre = keyof typeof FILTRES;
const OUVERTS = new Set(["a_trier", "complement", "evaluation"]);

export default async function CasDeVigilance({ searchParams }: { searchParams: Promise<{ f?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutVoirVigilance(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const f = (await searchParams).f;
  const filtre: Filtre = f && Object.hasOwn(FILTRES, f) ? (f as Filtre) : "a_traiter";
  const sql = base(pays);
  const [tous, n] = await Promise.all([listeCas(sql, compte), compteursCas(sql)]);
  const liste =
    filtre === "tous" ? tous
    : filtre === "miens" ? tous.filter((x) => x.evaluateurId === compte.id && OUVERTS.has(x.etat))
    : filtre === "graves" ? tous.filter((x) => (x.grave ?? x.graveDeclare) && OUVERTS.has(x.etat))
    : tous.filter((x) => OUVERTS.has(x.etat));
  const maintenant = new Date();
  const jour = aujourdhui(maintenant, infos.fuseau);
  const kpis: [string, number, string, string, "alerte" | "horloge" | "message" | "activite"][] = [
    ["Reçus ce mois", n.ceMois, "toutes origines", "", "activite"],
    ["À trier", n.aTrier, "sous 48 h", n.aTrier ? "warn" : "", "horloge"],
    ["Graves à évaluer", n.gravesAEvaluer, "délai court", n.gravesAEvaluer ? "crit" : "", "alerte"],
    ["MAPI ouvertes", n.mapi, "manifestations post-vaccinales", "", "message"],
  ];
  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/cas" groupe="Vigilance" titre="Cas de vigilance">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Pharmacovigilance · matériovigilance · MAPI</div>
          <h1 className="titre">Cas de vigilance</h1>
          <p className="v-help">
            Le public déclare sans compte sur <Link href="/declarer">la page Déclarer</Link>, les titulaires depuis leur espace ; les déclarations reçues
            autrement s&apos;enregistrent ici.
          </p>
        </div>
        {peutSaisirCas(compte) ? (
          <Link className="v-btn" href="/vigilance/cas/nouveau">
            <Icone n="plus" s={16} w={2} />
            Enregistrer un cas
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
          <Link key={k} className="chip" href={k === "a_traiter" ? "/vigilance/cas" : `/vigilance/cas?f=${k}`} aria-pressed={filtre === k}>
            {FILTRES[k]}
          </Link>
        ))}
      </div>
      {liste.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Cas</th>
                <th>Produit</th>
                <th>Effet</th>
                <th>Gravité</th>
                <th>Imputabilité</th>
                <th>Échéance</th>
                <th>État</th>
              </tr>
            </thead>
            <tbody>
              {liste.map((x, i) => {
                const ech = echeanceCas(x, maintenant, jour);
                const grave = x.grave ?? x.graveDeclare;
                return (
                  <tr key={x.numero} className="clic" style={{ "--i": i } as React.CSSProperties}>
                    <td>
                      <Link href={`/vigilance/cas/${slugCas(x.numero)}`} className="t-dos t-lien">
                        <b>{x.numero}</b>
                        <span>
                          {LIBELLES_DECLARANT[x.declarant]} · {LIBELLES_CANAL_CAS[x.canal].toLowerCase()} · reçu le {formatHorodatage(x.recuLe, infos.fuseau)}
                        </span>
                      </Link>
                    </td>
                    <td data-l="Produit">
                      <div>
                        {x.produit}
                        {x.nature !== "effet_indesirable" ? <div className="v-help">{LIBELLES_NATURE_CAS[x.nature]}</div> : null}
                      </div>
                    </td>
                    <td data-l="Effet" className="vig-ef">
                      {x.effet}
                    </td>
                    <td className="nw" data-l="Gravité">
                      <span className={`v-tag ${grave ? "t-alerte" : "t-neutre"}`}>
                        {grave ? (x.grave === null ? "Grave (déclaré)" : "Grave") : x.grave === null ? "Non grave (déclaré)" : "Non grave"}
                      </span>
                    </td>
                    <td data-l="Imputabilité">
                      {x.imputabilite ?? (x.avisComite ? null : <span className="v-help">—</span>)}
                      {x.avisComite ? <div className="v-help">Avis du comité : {x.avisComite}</div> : null}
                    </td>
                    <td className="nw" data-l="Échéance">
                      {ech ? <span className={`v-tag ${ech.niveau}`}>{ech.texte}</span> : <span className="v-help">—</span>}
                    </td>
                    <td className="nw" data-l="État">
                      <span className={`v-tag ${NIVEAU_ETAT_CAS[x.etat]}`}>{LIBELLES_ETAT_CAS[x.etat]}</span>
                      {x.attente ? <span className="v-tag t-cours vig-at">{LIBELLES_ATTENTE[x.attente]}</span> : null}
                      {x.evaluateur ? <div className="v-help">{x.evaluateur}</div> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="activite" s={28} w={2} />
          <b>{filtre === "tous" ? "Aucun cas" : filtre === "miens" ? "Aucun cas ne vous est confié" : "Aucun cas à traiter"}</b>
          <span className="v-help">Les déclarations faites en ligne arrivent ici d&apos;elles-mêmes ; celles reçues par un autre canal s&apos;enregistrent depuis cet écran.</span>
        </div>
      )}
    </Coquille>
  );
}
