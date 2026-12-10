import Link from "next/link";
import { notFound } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { AvancementMission, periode } from "@/composants/inspection/commun";
import { exigerCompte, peut, peutVoirInspection } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { listeMissions } from "@/modules/inspection/missions";
import { slugMission } from "@/modules/inspection/programmation";

export const metadata = { title: "Missions d'inspection · SIRI" };

const FILTRES = { a_venir: "À venir et en cours", a_valider: "À valider ou à revoir", toutes: "Toutes" } as const;
type Filtre = keyof typeof FILTRES;

export default async function Missions({ searchParams }: { searchParams: Promise<{ f?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutVoirInspection(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const f = (await searchParams).f;
  const filtre: Filtre = f === "a_valider" || f === "toutes" ? f : "a_venir";
  const jour = aujourdhui(new Date(), infos.fuseau);
  const toutes = await listeMissions(base(pays));
  const liste = toutes.filter((m) =>
    filtre === "toutes" ? true : filtre === "a_valider" ? m.statut === "a_valider" || m.statut === "a_revoir" : m.statut !== "annulee" && (m.fin >= jour || m.dossier?.statut === "en_cours"),
  );
  const aValider = toutes.filter((m) => m.statut === "a_valider").length;
  return (
    <Coquille compte={compte} pays={infos} actif="/inspection/missions" groupe="Inspection" titre="Missions">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Inspection · une mission, un rapport par établissement</div>
          <h1 className="titre">Missions</h1>
          {aValider && peut(compte, "inspection.valider") ? (
            <p className="v-help">{pluriel(aValider, "mission attend", "missions attendent")} votre validation.</p>
          ) : null}
        </div>
        {peut(compte, "inspection.programmer") ? (
          <Link className="v-btn" href="/inspection/missions/programmer">
            <Icone n="plus" s={16} w={2} />
            Programmer une mission
          </Link>
        ) : null}
      </div>
      <div className="chips ref-f">
        {(Object.keys(FILTRES) as Filtre[]).map((k) => (
          <Link key={k} className="chip" href={k === "a_venir" ? "/inspection/missions" : `/inspection/missions?f=${k}`} aria-pressed={filtre === k}>
            {FILTRES[k]}
          </Link>
        ))}
      </div>
      {liste.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Mission</th>
                <th>Établissements</th>
                <th>Équipe</th>
                <th>Dates</th>
                <th>Avancement</th>
              </tr>
            </thead>
            <tbody>
              {liste.map((m) => (
                <tr key={m.id} className="clic">
                  <td>
                    <Link href={`/inspection/missions/${slugMission(m.reference)}`} className="t-dos t-lien">
                      <b>{m.reference}</b>
                      <span>{m.type_libelle}</span>
                    </Link>
                  </td>
                  <td data-l="Établissements">{m.etablissements.map((e) => e.nom).join(", ")}</td>
                  <td data-l="Équipe">{m.equipe.map((x) => x.nom).join(", ")}</td>
                  <td className="nw" data-l="Dates">{periode(m.debut, m.fin)}</td>
                  <td className="nw" data-l="Avancement">
                    <AvancementMission m={m} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="camion" s={28} w={2} />
          <b>{filtre === "a_valider" ? "Aucune mission à valider" : "Aucune mission"}</b>
          <span className="v-help">Les missions se programment depuis cet écran ou depuis le programme annuel.</span>
        </div>
      )}
    </Coquille>
  );
}
