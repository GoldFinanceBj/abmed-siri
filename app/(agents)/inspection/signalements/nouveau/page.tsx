import Link from "next/link";
import { notFound } from "next/navigation";
import { enregistrerSignalementAction } from "@/app/actions/signalements";
import { Coquille } from "@/composants/coquille";
import { Formulaire, type Champ } from "@/composants/formulaire";
import { exigerCompte, peutEnregistrerSignalement } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { etablissementsAuChoix } from "@/modules/inspection/signalements";
import { CANAUX_INTERNES, LIBELLES_CANAL_SIGNALEMENT, LIBELLES_ORIGINE, ORIGINES } from "@/modules/inspection/signalements-regles";

// Un signalement reçu par courrier, courriel, téléphone, à l'accueil ou d'une
// autre direction : un agent de l'inspection l'enregistre pour le compte du
// signalant. Il entre au même guichet que ceux du formulaire public.

export const metadata = { title: "Enregistrer un signalement · SIRI" };

export default async function NouveauSignalement() {
  const compte = await exigerCompte("agents");
  if (!peutEnregistrerSignalement(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const etablissements = await etablissementsAuChoix(base(pays));
  const jour = aujourdhui(new Date(), infos.fuseau);
  const champs: Champ[] = [
    { titre: "Réception", aide: "D'où vient le signalement et comment il est arrivé à l'agence." },
    { nom: "origine", libelle: "Origine", type: "choix", requis: true, options: ORIGINES.map((o) => ({ code: o, libelle: LIBELLES_ORIGINE[o] })) },
    { nom: "canal", libelle: "Reçu par", type: "choix", requis: true, options: CANAUX_INTERNES.map((c) => ({ code: c, libelle: LIBELLES_CANAL_SIGNALEMENT[c] })) },
    { titre: "Ce qui est signalé" },
    { nom: "objet", libelle: "Objet", requis: true, large: true, max: 200, exemple: "Vente de médicaments sans autorisation" },
    { nom: "lieu", libelle: "Lieu", requis: true, max: 300, exemple: "Marché Dantokpa, allée des tissus" },
    { nom: "commune", libelle: "Commune", max: 100, exemple: "Cotonou" },
    {
      nom: "etablissement",
      libelle: "Établissement visé, s'il est au référentiel",
      type: "choix",
      vide: "Aucun, ou pas encore identifié",
      options: etablissements,
      large: true,
      aide: "Il pourra aussi être rattaché pendant l'instruction.",
    },
    { nom: "produit", libelle: "Produit en cause", max: 300, exemple: "Nom, lot, présentation" },
    { nom: "faits_le", libelle: "Date des faits", type: "date", aide: `Au plus tard le ${formatDate(jour)}.` },
    { nom: "description", libelle: "Description", type: "zone", requis: true, max: 4000, exemple: "Ce qui a été vu ou vécu, quand, par qui." },
    { titre: "Signalant", aide: "Facultatif. Ces coordonnées ne sont lues que par qui instruit les signalements ; elles n'entrent ni au journal ni dans les notifications." },
    { nom: "signalant_nom", libelle: "Nom", max: 200 },
    { nom: "signalant_contact", libelle: "Téléphone ou courriel", max: 200 },
  ];
  return (
    <Coquille compte={compte} pays={infos} actif="/inspection/signalements" groupe="Inspection" titre="Enregistrer un signalement">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/inspection/signalements">Signalements</Link> · saisie pour le compte du signalant
          </div>
          <h1 className="titre">Enregistrer un signalement</h1>
          <p className="v-help">Il reçoit son numéro et entre dans le délai de recevabilité ; le directeur de l&apos;inspection et les instructeurs sont prévenus.</p>
        </div>
      </div>
      <div className="v-card par-s">
        <Formulaire action={enregistrerSignalementAction} champs={champs} envoyer="Enregistrer le signalement" annuler="/inspection/signalements" />
      </div>
    </Coquille>
  );
}
