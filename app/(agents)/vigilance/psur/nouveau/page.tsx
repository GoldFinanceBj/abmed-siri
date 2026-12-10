import Link from "next/link";
import { notFound } from "next/navigation";
import { enregistrerPsurAction } from "@/app/actions/vigilance-psur";
import { Coquille } from "@/composants/coquille";
import { Formulaire, type Champ } from "@/composants/formulaire";
import { exigerCompte, peutEnregistrerPsur } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { ammAuChoix } from "@/modules/vigilance/psur";
import { CANAUX_PSUR, LIBELLES_CANAL_PSUR } from "@/modules/vigilance/psur-regles";

// Rapport périodique reçu hors plateforme (VIG-09) : l'AMM, la période, la
// date et le canal de réception ; le fichier se dépose ensuite sur la fiche.

export const metadata = { title: "Enregistrer un rapport périodique · SIRI" };

export default async function EnregistrerUnPsur() {
  const compte = await exigerCompte("agents");
  if (!peutEnregistrerPsur(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const amm = await ammAuChoix(base(pays));
  const champs: Champ[] = [
    { titre: "Le rapport" },
    {
      nom: "autorisation",
      libelle: "AMM visée",
      type: "choix",
      requis: true,
      vide: "Choisir au référentiel…",
      options: amm.map((a) => ({ code: a.id, libelle: a.libelle })),
      large: true,
      aide: "Le produit et le titulaire sont ceux de l'AMM.",
    },
    { nom: "periode_debut", libelle: "Début de la période couverte", type: "date", requis: true, span: 4 },
    { nom: "periode_fin", libelle: "Fin de la période couverte", type: "date", requis: true, span: 4 },
    { nom: "pages", libelle: "Nombre de pages (facultatif)", max: 6, exemple: "112", span: 4 },
    { titre: "Réception", aide: "Le rapport est arrivé hors de la plateforme : dites quand et comment." },
    { nom: "recu_le", libelle: "Reçu le", type: "date", requis: true },
    { nom: "canal", libelle: "Canal", type: "choix", requis: true, vide: "Choisir…", options: CANAUX_PSUR.map((c) => ({ code: c, libelle: LIBELLES_CANAL_PSUR[c] })) },
    { titre: "Ce que dit le titulaire (facultatif)", aide: "Le résumé du rapport, repris de sa synthèse." },
    { nom: "exposition", libelle: "Exposition", type: "zone", large: true, max: 4000, exemple: "Environ 95 000 traitements dispensés au Bénin." },
    { nom: "securite", libelle: "Sécurité", type: "zone", large: true, max: 4000, exemple: "Nouveaux signaux, effets graves, changements du profil de sécurité." },
    { nom: "conclusion", libelle: "Conclusion du titulaire", type: "zone", large: true, max: 4000, exemple: "Rapport bénéfice/risque inchangé selon le titulaire." },
  ];
  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/signaux" groupe="Vigilance" titre="Enregistrer un rapport périodique">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/vigilance/signaux" className="lien">
              Signaux et mesures
            </Link>
          </div>
          <h1 className="titre">Enregistrer un rapport périodique reçu</h1>
          <p className="v-help">Le fichier du rapport se dépose sur sa fiche, juste après.</p>
        </div>
      </div>
      <section className="v-card boite">
        <Formulaire
          action={enregistrerPsurAction}
          champs={champs}
          valeurs={{ recu_le: aujourdhui(new Date(), infos.fuseau) }}
          envoyer="Enregistrer le rapport"
          annuler="/vigilance/signaux"
        />
      </section>
    </Coquille>
  );
}
