import Link from "next/link";
import { Coquille } from "@/composants/coquille";
import { TableDossiers } from "@/composants/dossier/table-dossiers";
import { Icone } from "@/composants/icones";
import { exigerCompte, peutOuvrirDemandeHorsPlateforme } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { feriesDuPays } from "@/modules/circuits/corbeille";
import { dossiersVisibles, type FiltreDossiers } from "@/modules/dossiers/liste";

export const metadata = { title: "Dossiers · SIRI" };

export default async function Dossiers({ searchParams }: { searchParams: Promise<{ f?: string }> }) {
  const compte = await exigerCompte("agents");
  const { pays, infos } = await paysCourant();
  const filtre: FiltreDossiers = (await searchParams).f === "termines" ? "termines" : "en_cours";
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const [liste, feries] = await Promise.all([dossiersVisibles(sql, compte, filtre), feriesDuPays(sql)]);
  return (
    <Coquille compte={compte} pays={infos} actif="/dossiers" groupe="Mon travail" titre="Dossiers">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Dossiers que vous pouvez ouvrir</div>
          <h1 className="titre">Dossiers</h1>
        </div>
        <div className="ref-g">
          {peutOuvrirDemandeHorsPlateforme(compte) ? (
            <Link className="v-btn" href="/dossiers/nouvelle">
              <Icone n="plus" s={18} /> Demande reçue hors plateforme
            </Link>
          ) : null}
        </div>
      </div>
      <div className="chips ref-f">
        <Link className="chip" href="/dossiers" aria-pressed={filtre === "en_cours"}>
          En cours
        </Link>
        <Link className="chip" href="/dossiers?f=termines" aria-pressed={filtre === "termines"}>
          Terminés
        </Link>
      </div>
      {liste.length ? (
        <TableDossiers liste={liste} roles={compte.roles} jour={jour} feries={feries} />
      ) : (
        <div className="vide-c">
          <Icone n="dossiers" s={28} w={2} />
          <b>{filtre === "en_cours" ? "Aucun dossier en cours" : "Aucun dossier terminé"}</b>
          <span className="v-help">Vous voyez les dossiers des procédures où vous intervenez.</span>
        </div>
      )}
    </Coquille>
  );
}
