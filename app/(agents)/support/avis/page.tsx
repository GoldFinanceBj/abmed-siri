import Link from "next/link";
import { Coquille } from "@/composants/coquille";
import { Questionnaire } from "@/composants/support/questionnaire";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { questionnaireEnAttente } from "@/modules/support/support";

export const metadata = { title: "Votre avis sur SIRI · SIRI" };

// Questionnaire de satisfaction des agents (OF-11, cible SUS ≥ 70), ouvert
// pendant une campagne, une réponse par agent.

export default async function AvisSus() {
  const compte = await exigerCompte("agents");
  const { pays, infos } = await paysCourant();
  const campagne = await questionnaireEnAttente(base(pays), compte, aujourdhui(new Date(), infos.fuseau));
  return (
    <Coquille compte={compte} pays={infos} actif="/support" groupe="Mon travail" titre="Votre avis sur SIRI">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/support">Aide et support</Link> · satisfaction
          </div>
          <h1 className="titre">Votre avis sur SIRI</h1>
          {campagne ? (
            <p className="v-help">
              {campagne.titre} · ouvert jusqu&apos;au {formatDate(campagne.fermee_le)}. Pour chaque affirmation, cochez ce qui correspond le mieux à votre expérience. Vos
              réponses ne sont pas gardées une à une : seuls les totaux de la campagne le sont, et ils ne s&apos;affichent qu&apos;à partir de cinq réponses.
            </p>
          ) : null}
        </div>
      </div>
      {campagne ? (
        <div className="v-card par-s">
          <Questionnaire campagne={campagne.id} />
        </div>
      ) : (
        <div className="vide-c">
          <b>Aucun questionnaire à remplir</b>
          <span className="v-help">Vous avez déjà répondu à la campagne en cours, ou aucune n&apos;est ouverte. Merci !</span>
        </div>
      )}
    </Coquille>
  );
}
