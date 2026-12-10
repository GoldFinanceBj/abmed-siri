import Link from "next/link";
import { notFound } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { exigerCompte, peutEnregistrerSignalement, peutVoirInspection } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { listeSignalements } from "@/modules/inspection/signalements";
import { echeanceDeLigne, LIBELLES_ETAT_SIGNALEMENT, LIBELLES_ORIGINE, NIVEAU_ETAT_SIGNALEMENT } from "@/modules/inspection/signalements-regles";

// Signalements (IP-POS-0001) : le guichet unique de l'inspection, toutes
// origines — formulaire public, courrier, téléphone, accueil, autre direction.

export const metadata = { title: "Signalements · SIRI" };

const FILTRES = { a_traiter: "À traiter", tous: "Tous" } as const;
type Filtre = keyof typeof FILTRES;

export default async function Signalements({ searchParams }: { searchParams: Promise<{ f?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutVoirInspection(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const filtre: Filtre = (await searchParams).f === "tous" ? "tous" : "a_traiter";
  const tous = await listeSignalements(base(pays), compte);
  const liste = filtre === "tous" ? tous : tous.filter((x) => x.etat !== "classe" && x.etat !== "transmis");
  const aQualifier = tous.filter((x) => x.etat === "a_qualifier").length;
  const maintenant = new Date();
  return (
    <Coquille compte={compte} pays={infos} actif="/inspection/signalements" groupe="Inspection" titre="Signalements">
      <div className="ent-p">
        <div>
          <div className="v-kicker">IP-POS-0001 · guichet unique, toutes origines</div>
          <h1 className="titre">Signalements</h1>
          <p className="v-help">
            {aQualifier === 1 ? "1 signalement attend que sa recevabilité soit dite. " : aQualifier ? `${aQualifier} signalements attendent que leur recevabilité soit dite. ` : ""}
            Le public signale sans compte sur <Link href="/signaler">la page Signaler</Link> ; les autres canaux s&apos;enregistrent ici.
          </p>
        </div>
        {peutEnregistrerSignalement(compte) ? (
          <Link className="v-btn" href="/inspection/signalements/nouveau">
            <Icone n="plus" s={16} w={2} />
            Enregistrer un signalement
          </Link>
        ) : null}
      </div>
      <div className="chips ref-f">
        {(Object.keys(FILTRES) as Filtre[]).map((k) => (
          <Link key={k} className="chip" href={k === "a_traiter" ? "/inspection/signalements" : `/inspection/signalements?f=${k}`} aria-pressed={filtre === k}>
            {FILTRES[k]}
          </Link>
        ))}
      </div>
      {liste.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Signalement</th>
                <th>Origine</th>
                <th>Visé</th>
                <th>Échéance</th>
                <th>État</th>
              </tr>
            </thead>
            <tbody>
              {liste.map((x) => {
                const ech = echeanceDeLigne(x, maintenant);
                return (
                  <tr key={x.numero} className="clic">
                    <td>
                      <Link href={`/inspection/signalements/${x.slug}`} className="t-dos t-lien">
                        <b>{x.numero}</b>
                        <span>{x.objet}</span>
                      </Link>
                    </td>
                    <td data-l="Origine">
                      <div>
                        {LIBELLES_ORIGINE[x.origine]}
                        <div className="v-help">Reçu le {formatHorodatage(x.recuLe, infos.fuseau)}</div>
                      </div>
                    </td>
                    <td data-l="Visé">{x.vise}</td>
                    <td className="nw" data-l="Échéance">
                      {ech ? <span className={`v-tag ${ech.niveau}`}>{ech.texte}</span> : <span className="v-help">—</span>}
                    </td>
                    <td className="nw" data-l="État">
                      <span className={`v-tag ${NIVEAU_ETAT_SIGNALEMENT[x.etat]}`}>{LIBELLES_ETAT_SIGNALEMENT[x.etat]}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="drapeau" s={28} w={2} />
          <b>{filtre === "tous" ? "Aucun signalement" : "Aucun signalement à traiter"}</b>
          <span className="v-help">Les signalements reçus en ligne arrivent ici d&apos;eux-mêmes ; ceux reçus par un autre canal s&apos;enregistrent depuis cet écran.</span>
        </div>
      )}
    </Coquille>
  );
}
