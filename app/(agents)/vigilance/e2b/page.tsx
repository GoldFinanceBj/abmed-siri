import Link from "next/link";
import { notFound } from "next/navigation";
import { preparerEnvoiAction } from "@/app/actions/vigilance-e2b";
import { Coquille } from "@/composants/coquille";
import { Icone, type NomIcone } from "@/composants/icones";
import { EnvoiE2B } from "@/composants/vigilance/envoi-e2b";
import { ImportE2B } from "@/composants/vigilance/import-e2b";
import { exigerCompte, peutEchangerE2B, peutVoirVigilance } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatHorodatage, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { lienCas } from "@/modules/vigilance/cas";
import { casATransmettre, lienMessage, listeMessages } from "@/modules/vigilance/e2b";
import { etatMessage, LIBELLES_ACCUSE_LOT } from "@/modules/vigilance/e2b-regles";

// Échanges E2B(R3) avec VigiFlow (VIG-08, TEC-06) : les cas évalués à
// transmettre (lot écrit au format ICH, téléchargé puis déposé dans
// VigiFlow), l'import d'un fichier reçu (lot d'un titulaire ou d'un autre
// centre, accusé de VigiFlow), et chaque message avec son accusé.

export const metadata = { title: "Échanges E2B · SIRI" };

const i = (k: number) => ({ "--i": k }) as React.CSSProperties;

export default async function EchangesE2B() {
  const compte = await exigerCompte("agents");
  if (!peutVoirVigilance(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const echange = peutEchangerE2B(compte);
  const [messages, aTransmettre] = await Promise.all([listeMessages(sql, compte), echange ? casATransmettre(sql, compte) : Promise.resolve(null)]);
  const quand = (d: Date) => formatHorodatage(d, infos.fuseau);
  const prets = aTransmettre?.filter((x) => !x.blocages.length).length ?? 0;
  const attendus = messages.filter((m) => m.sens === "envoi" && !m.accuse).length;
  const refusACorriger = aTransmettre?.filter((x) => x.dernierEnvoi?.accuse === "CR").length ?? 0;
  const recus = messages.filter((m) => m.sens === "reception");
  const kpis: [string, string | number, string, string, NomIcone][] = [
    ["À transmettre", aTransmettre ? prets : "—", aTransmettre ? `${pluriel(aTransmettre.length, "cas évalué", "cas évalués")} non transmis` : "réservé aux échanges", prets ? "warn" : "", "envoi"],
    ["Accusés attendus", attendus, attendus ? "lots déposés dans VigiFlow" : "aucun lot en attente", attendus ? "warn" : "", "horloge"],
    ["Refus à corriger", aTransmettre ? refusACorriger : "—", refusACorriger ? "rapports refusés par VigiFlow" : "aucun refus en cours", refusACorriger ? "crit" : "", "alerte"],
    ["Lots reçus", recus.length, `${pluriel(recus.reduce((n, m) => n + m.rapports, 0), "rapport importé", "rapports importés")}`, "", "depot"],
  ];
  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/e2b" groupe="Vigilance" titre="Échanges E2B">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Vigilance · VIG-08 · TEC-06</div>
          <h1 className="titre">Échanges E2B(R3) avec VigiFlow</h1>
          <p className="v-help">
            Les cas évalués partent vers la base nationale VigiFlow au format ICH E2B(R3), sans seconde saisie : préparez le lot, téléchargez-le,
            déposez-le dans VigiFlow, puis importez l&apos;accusé qu&apos;il rend. Un lot reçu d&apos;un titulaire ou d&apos;un autre centre s&apos;importe ici ;
            chaque rapport crée ou complète un cas.
          </p>
        </div>
      </div>
      <div className="kpis">
        {kpis.map(([t, x, note, niv, ic], k) => (
          <div key={t} className={`v-card kpi ${niv}`} style={i(k)}>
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

      {echange ? (
        <div className="mis-g">
          <section className="v-card par-s">
            <h2 className="cal-h">À transmettre</h2>
            {aTransmettre?.length ? (
              <EnvoiE2B
                action={preparerEnvoiAction}
                lignes={aTransmettre.map((x) => ({
                  numero: x.numero,
                  lien: lienCas(x.numero),
                  produit: x.produit,
                  effet: x.effet,
                  version: x.version,
                  evalue: x.evalueLe ? quand(x.evalueLe) : null,
                  precedent: x.dernierEnvoi
                    ? x.dernierEnvoi.accuse === "CR"
                      ? `Version ${x.dernierEnvoi.version} refusée par VigiFlow (${x.dernierEnvoi.message})`
                      : `Version ${x.dernierEnvoi.version} déjà transmise (${x.dernierEnvoi.message})`
                    : null,
                  blocages: x.blocages,
                }))}
              />
            ) : (
              <p className="v-help">Aucun cas à transmettre : un cas s&apos;ajoute ici dès que sa dernière version est évaluée.</p>
            )}
          </section>
          <section className="v-card par-s">
            <h2 className="cal-h">Importer un fichier E2B</h2>
            <ImportE2B />
            <p className="v-help">
              Un lot reçu crée un cas par rapport (à trier), ou complète le cas qui porte le même numéro mondial ; SIRI rend l&apos;accusé à renvoyer à
              l&apos;expéditeur. L&apos;accusé de VigiFlow se rattache au lot envoyé.
            </p>
          </section>
        </div>
      ) : null}

      <h2 className="cal-h">Messages</h2>
      {messages.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Message</th>
                <th>Sens</th>
                <th>Quand</th>
                <th>Accusé</th>
                <th>État</th>
              </tr>
            </thead>
            <tbody>
              {messages.map((m, k) => {
                const e = etatMessage(m);
                return (
                  <tr key={m.numero} className="clic" style={i(k)}>
                    <td>
                      <Link href={lienMessage(m.numero)} className="t-dos t-lien">
                        <b>
                          {m.sens === "envoi"
                            ? m.cas.length === 1
                              ? m.cas[0]
                              : `Lot de ${m.rapports} cas`
                            : `${m.expediteur ?? "Expéditeur inconnu"}, ${pluriel(m.rapports, "rapport", "rapports")}`}
                        </b>
                        <span>
                          {m.numero} · {m.lot}
                        </span>
                      </Link>
                    </td>
                    <td className="nw" data-l="Sens">
                      {m.sens === "envoi" ? `Envoi vers ${m.destinataire ?? "VigiFlow"}` : "Réception"}
                    </td>
                    <td className="nw" data-l="Quand">
                      {quand(m.creeLe)}
                      <div className="v-help">{m.par}</div>
                    </td>
                    <td className="nw" data-l="Accusé">
                      {m.accuse ? (
                        <>
                          {m.accuse} · {LIBELLES_ACCUSE_LOT[m.accuse].toLowerCase()}
                          {m.sens === "reception" ? <div className="v-help">émis par SIRI, à renvoyer</div> : null}
                        </>
                      ) : (
                        <span className="v-help">—</span>
                      )}
                    </td>
                    <td className="nw" data-l="État">
                      <span className={`v-tag ${e.tag}`}>{e.libelle}</span>
                      {m.refuses ? <div className="v-help vig-retard">{pluriel(m.refuses, "rapport refusé", "rapports refusés")}</div> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="flux" s={28} w={2} />
          <b>Aucun échange encore</b>
          <span className="v-help">Les lots envoyés à VigiFlow et les fichiers importés s&apos;inscrivent ici, avec leur accusé de réception.</span>
        </div>
      )}
    </Coquille>
  );
}
