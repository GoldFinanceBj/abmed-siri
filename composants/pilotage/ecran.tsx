import { Coquille } from "@/composants/coquille";
import { TableauPilotage } from "@/composants/pilotage/tableau";
import { prm, type Params } from "@/composants/referentiels/commun";
import type { Compte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { paysCourant } from "@/lib/requete-pays";
import { donneesPilotage } from "@/modules/pilotage/pilotage";
import { lireFiltres } from "@/modules/pilotage/regles";
import { construireVue } from "@/modules/pilotage/vue";

// Pilotage et tableaux de la tutelle : même écran, mêmes chiffres ; la
// tutelle ne voit ni l'objet des dossiers ni le nom des agents. Les droits
// sont vérifiés par la page avant (peutPiloter, peutVoirTutelle).

export async function EcranPilotage({ compte, tutelle, params }: { compte: Compte; tutelle: boolean; params: Params }) {
  const { pays, infos } = await paysCourant();
  const { trajets, catalogue, contexte } = await donneesPilotage(base(pays), infos.fuseau);
  const v = construireVue(trajets, catalogue, lireFiltres(params, tutelle), contexte, { tutelle, agence: infos.agence });
  const d = prm(params, "d") ?? "";
  const chemin = tutelle ? "/pilotage/tutelle" : "/pilotage";
  return (
    <Coquille compte={compte} pays={infos} actif={chemin} groupe="Pilotage" titre={tutelle ? "Tableaux de la tutelle" : "Pilotage"}>
      <TableauPilotage v={v} c={contexte} base={chemin} vue={prm(params, "vue") ?? ""} d={d} trajet={d ? (trajets.find((t) => t.id === d) ?? null) : null} />
    </Coquille>
  );
}
