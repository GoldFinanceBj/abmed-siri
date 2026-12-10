import Link from "next/link";
import { declarerDepuisPortailAction } from "@/app/actions/vigilance";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { SaisieCas } from "@/composants/vigilance/saisie-cas";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { medicamentsAuChoix, organisationsDuDeclarant } from "@/modules/vigilance/cas";

export const metadata = { title: "Déclarer un cas · SIRI" };

// Le titulaire déclare un cas dont il a connaissance (ICH E2D), au nom d'une
// organisation qu'il représente : patient, médicaments, effets, récit. Les
// médicaments proposés sont ceux de ses AMM ; un autre se saisit en clair.

export default async function DeclarerUnCas() {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const organisations = await organisationsDuDeclarant(sql, compte);
  const medicaments = organisations.length ? await medicamentsAuChoix(sql, organisations.map((o) => o.id)) : [];
  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/vigilance" groupe="Mon espace" titre="Déclarer un cas">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/mon-espace/vigilance">Déclarations de vigilance</Link>
          </div>
          <h1 className="titre">Déclarer un cas</h1>
          <p className="v-help">
            Les quatre éléments minimaux d&apos;un cas : un patient identifiable (initiales, âge ou sexe), un déclarant (vous), un médicament suspect et un effet.
            Le reste aide l&apos;évaluation ; vous pourrez compléter ensuite.
          </p>
        </div>
      </div>
      {organisations.length ? (
        <SaisieCas
          action={declarerDepuisPortailAction}
          mode={{ t: "portail", organisations }}
          medicaments={medicaments}
          jour={aujourdhui(new Date(), infos.fuseau)}
          bouton="Déclarer"
        />
      ) : (
        <div className="vide-c">
          <Icone n="utilisateur" s={28} w={2} />
          <b>Vous n&apos;agissez pour aucun titulaire</b>
          <span className="v-help">
            Un patient ou un professionnel de santé déclare sans compte, sur <Link href="/declarer">la page publique</Link>.
          </span>
        </div>
      )}
    </Coquille>
  );
}
