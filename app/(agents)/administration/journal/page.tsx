import { notFound } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { exigerCompte, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatHorodatage } from "@/lib/format";
import { LIBELLES_ACTION, verifierJournal } from "@/lib/journal";
import { paysCourant } from "@/lib/requete-pays";

export const metadata = { title: "Journal d'audit · SIRI" };

export default async function Journal() {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "journal.lire")) notFound();
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const [anomalies, tete, derniers] = await Promise.all([
    verifierJournal(sql),
    sql<{ evenement_id: string; empreinte: string }[]>`select * from tete_journal()`,
    sql<{ id: string; survenu_le: Date; action: string; entite: string | null; nom: string | null; prenom: string | null; courriel: string | null }[]>`
      select e.id, e.survenu_le, e.action, e.entite, c.nom, c.prenom, c.courriel
      from evenement e left join compte c on c.id = e.compte_id
      order by e.id desc limit 50`,
  ]);
  return (
    <Coquille compte={compte} pays={infos} actif="/administration/journal" groupe="Administration" titre="Journal d'audit">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Ajout seul, chaîné par empreinte</div>
          <h1 className="titre">Journal d&apos;audit</h1>
        </div>
      </div>
      <div className="alertes">
        <div className={`alerte-c ${anomalies.length ? "crit" : "ok"}`}>
          <div className="al-h">
            <span>Chaîne</span>
          </div>
          <div className="al-n">
            <span className="cpt">{anomalies.length ? anomalies.length : "Intacte"}</span>
          </div>
          <div className="al-s">
            {anomalies.length ? `Premier maillon en défaut : n° ${anomalies[0]!.evenementId} (${anomalies[0]!.anomalie})` : `Vérifiée à l'instant, ${tete[0]?.evenement_id ?? 0} événements`}
          </div>
        </div>
        <div className="alerte-c calme">
          <div className="al-h">
            <span>Tête de chaîne</span>
          </div>
          <div className="al-s" style={{ whiteSpace: "normal", wordBreak: "break-all", fontFamily: "monospace" }}>
            {tete[0]?.empreinte ?? "—"}
          </div>
        </div>
      </div>
      <div className="v-card tab-w">
        <table className="t">
          <thead>
            <tr>
              <th>N°</th>
              <th>Quand</th>
              <th>Qui</th>
              <th>Action</th>
              <th>Objet</th>
            </tr>
          </thead>
          <tbody>
            {derniers.map((e) => (
              <tr key={e.id}>
                <td className="nw">{e.id}</td>
                <td className="nw" data-l="Quand">{formatHorodatage(e.survenu_le, infos.fuseau)}</td>
                <td data-l="Qui">{e.nom ? [e.prenom, e.nom].filter(Boolean).join(" ") : "SIRI"}</td>
                <td data-l="Action">{LIBELLES_ACTION[e.action] ?? e.action}</td>
                <td data-l="Objet">{e.entite ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Coquille>
  );
}
