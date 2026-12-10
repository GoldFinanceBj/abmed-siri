import Link from "next/link";
import { notFound } from "next/navigation";
import { enregistrerCasAction } from "@/app/actions/vigilance";
import { Coquille } from "@/composants/coquille";
import { SaisieCas } from "@/composants/vigilance/saisie-cas";
import { exigerCompte, peutSaisirCas } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { medicamentsAuChoix } from "@/modules/vigilance/cas";

// Un cas reçu par courrier, courriel, téléphone, à l'accueil ou sur une fiche
// papier : un agent de la vigilance l'enregistre pour le compte du déclarant.
// Il entre au même tri que les déclarations en ligne.

export const metadata = { title: "Enregistrer un cas · SIRI" };

export default async function NouveauCas() {
  const compte = await exigerCompte("agents");
  if (!peutSaisirCas(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const medicaments = await medicamentsAuChoix(base(pays));
  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/cas" groupe="Vigilance" titre="Enregistrer un cas">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/vigilance/cas">Cas de vigilance</Link> · nouveau
          </div>
          <h1 className="titre">Enregistrer un cas</h1>
          <p className="v-help">
            Pour une déclaration reçue hors ligne. Saisissez ce que dit le déclarant ; le tri dira si le cas est complet. Un produit choisi dans la liste est
            rattaché à son AMM.
          </p>
        </div>
      </div>
      <SaisieCas action={enregistrerCasAction} mode={{ t: "agent" }} medicaments={medicaments} jour={aujourdhui(new Date(), infos.fuseau)} bouton="Enregistrer le cas" />
    </Coquille>
  );
}
