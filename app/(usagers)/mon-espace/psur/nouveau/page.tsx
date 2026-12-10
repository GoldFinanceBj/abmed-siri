import Link from "next/link";
import { notFound } from "next/navigation";
import { deposerPsurAction } from "@/app/actions/vigilance-psur";
import { Coquille } from "@/composants/coquille";
import { Formulaire, type Champ } from "@/composants/formulaire";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { paysCourant } from "@/lib/requete-pays";
import { psurDuCompte } from "@/modules/vigilance/psur";

// Dépôt d'un rapport périodique par le titulaire (VIG-09) : l'AMM, la
// période, le résumé ; le fichier du rapport se dépose ensuite sur sa fiche.

export const metadata = { title: "Déposer un rapport périodique · SIRI" };

export default async function DeposerUnPsur() {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const { amm } = await psurDuCompte(base(pays), compte);
  if (!amm.length) notFound();
  const champs: Champ[] = [
    { titre: "Le rapport" },
    {
      nom: "autorisation",
      libelle: "Produit et AMM",
      type: "choix",
      requis: true,
      vide: "Choisir…",
      options: amm.map((a) => ({ code: a.id, libelle: a.libelle })),
      large: true,
    },
    { nom: "periode_debut", libelle: "Début de la période couverte", type: "date", requis: true, span: 4 },
    { nom: "periode_fin", libelle: "Fin de la période couverte", type: "date", requis: true, span: 4 },
    { nom: "pages", libelle: "Nombre de pages (facultatif)", max: 6, exemple: "112", span: 4 },
    { titre: "Résumé", aide: "Repris de la synthèse du rapport : l'agence le lit avant le rapport complet." },
    { nom: "exposition", libelle: "Exposition", type: "zone", requis: true, large: true, max: 4000, exemple: "Nombre de patients ou de traitements exposés pendant la période, au pays et dans le monde." },
    { nom: "securite", libelle: "Sécurité", type: "zone", requis: true, large: true, max: 4000, exemple: "Nouveaux signaux, effets graves, changements du profil de sécurité." },
    { nom: "conclusion", libelle: "Votre conclusion", type: "zone", requis: true, large: true, max: 4000, exemple: "Rapport bénéfice/risque inchangé ; aucune modification du RCP proposée." },
  ];
  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/psur" groupe="Mon espace" titre="Déposer un rapport périodique">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/mon-espace/psur">Rapports périodiques</Link>
          </div>
          <h1 className="titre">Déposer un rapport périodique de sécurité</h1>
          <p className="v-help">Le fichier du rapport (PDF) se dépose sur sa fiche, juste après ; l&apos;agence ne conclut qu&apos;une fois le fichier reçu.</p>
        </div>
      </div>
      <section className="v-card boite">
        <Formulaire action={deposerPsurAction} champs={champs} envoyer="Déposer le rapport" annuler="/mon-espace/psur" />
      </section>
    </Coquille>
  );
}
