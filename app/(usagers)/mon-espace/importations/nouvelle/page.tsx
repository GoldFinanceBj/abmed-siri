import { notFound } from "next/navigation";
import { deposerDemandeImportAction } from "@/app/actions/importations";
import { Coquille } from "@/composants/coquille";
import { FormulaireImport } from "@/composants/importation-formulaire";
import { exigerCompte, peutDemanderControleImport } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { importateursAuChoix, produitsAuChoix, reglageImport } from "@/modules/inspection/importations";

// L'importateur demande le contrôle de ses lots (IP-POS-0002, C3.1) : le
// préavis et la marge de péremption de chaque lot se lisent à la saisie.

export const metadata = { title: "Demander un contrôle à l'importation · SIRI" };

export default async function DemanderControleImport() {
  const compte = await exigerCompte("usagers");
  if (!peutDemanderControleImport(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const [importateurs, produits, reglage] = await Promise.all([importateursAuChoix(sql), produitsAuChoix(sql), reglageImport(sql)]);
  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/importations" groupe="Mon espace" titre="Mes importations">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Contrôle technique à l&apos;importation</div>
          <h1 className="titre">Demander un contrôle</h1>
          <p className="v-help">
            Au moins {reglage.preavis_heures} heures avant l&apos;arrivée des produits. Un inspecteur contrôle les lots au lieu indiqué ; la décision
            vous est notifiée ici, avec le code que la douane vérifie.
          </p>
        </div>
      </div>
      <div className="v-card boite">
        <FormulaireImport
          action={deposerDemandeImportAction}
          importateurs={importateurs}
          produits={produits}
          reglage={reglage}
          fuseau={infos.fuseau}
          jour={aujourdhui(new Date(), infos.fuseau)}
          annuler="/mon-espace/importations"
        />
      </div>
    </Coquille>
  );
}
