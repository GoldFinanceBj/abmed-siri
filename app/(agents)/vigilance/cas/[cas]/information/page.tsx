import Link from "next/link";
import { notFound } from "next/navigation";
import { ajouterInformationAction } from "@/app/actions/vigilance";
import { Coquille } from "@/composants/coquille";
import { SaisieCas } from "@/composants/vigilance/saisie-cas";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { ficheCas, medicamentsAuChoix, type FicheCas } from "@/modules/vigilance/cas";
import { slugCas } from "@/modules/vigilance/cas-regles";

export const metadata = { title: "Ajouter une information · SIRI" };

// Une information recueillie par l'agence (appel au déclarant, dossier
// médical, résultat d'analyse) : la dernière version, reprise, corrigée,
// complétée, devient la version suivante. Les précédentes ne changent pas.

export default async function AjouterInformation({ params }: { params: Promise<{ cas: string }> }) {
  const compte = await exigerCompte("agents");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  let f: FicheCas;
  try {
    f = await ficheCas(sql, compte, (await params).cas);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  if (!f.droits.saisir || f.etat === "fusionne" || f.etat === "non_retenu") notFound();
  const medicaments = await medicamentsAuChoix(sql);
  const derniere = f.versionsLues.at(-1)!;
  const retour = `/vigilance/cas/${slugCas(f.numero)}`;
  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/cas" groupe="Vigilance" titre="Ajouter une information">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/vigilance/cas">Cas de vigilance</Link> · <Link href={retour}>{f.numero}</Link>
          </div>
          <h1 className="titre">Ajouter une information</h1>
          <p className="v-help">
            {f.etat === "clos"
              ? "Ce cas est clos : une information nouvelle le rouvre, avec un nouveau délai d'évaluation."
              : f.etat === "complement"
                ? "Le cas attend cette information : il reprend son circuit dès qu'elle est enregistrée."
                : "L'évaluateur désigné est prévenu de la version nouvelle."}
          </p>
        </div>
      </div>
      <SaisieCas
        action={ajouterInformationAction}
        mode={{ t: "complement", cas: f.numero, origine: "information recueillie par l'agence" }}
        initial={derniere.contenu}
        medicaments={medicaments}
        jour={aujourdhui(new Date(), infos.fuseau)}
        bouton={`Enregistrer la version ${derniere.numero + 1}`}
      />
    </Coquille>
  );
}
