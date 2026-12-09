import { notFound } from "next/navigation";
import { enregistrerDemandeImportAction } from "@/app/actions/importations";
import { Coquille } from "@/composants/coquille";
import { FormulaireImport } from "@/composants/importation-formulaire";
import { exigerCompte, peutEnregistrerImport } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { importateursAuChoix, produitsAuChoix, reglageImport } from "@/modules/inspection/importations";

// Une demande de contrôle reçue par courriel, par courrier ou déposée à
// l'agence : un agent de l'inspection l'enregistre pour l'importateur (C3.2).

export const metadata = { title: "Enregistrer une demande de contrôle · SIRI" };

export default async function NouvelleDemandeImport() {
  const compte = await exigerCompte("agents");
  if (!peutEnregistrerImport(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const [importateurs, produits, reglage] = await Promise.all([importateursAuChoix(sql), produitsAuChoix(sql), reglageImport(sql)]);
  return (
    <Coquille compte={compte} pays={infos} actif="/inspection/importations" groupe="Inspection" titre="Importations">
      <div className="ent-p">
        <div>
          <div className="v-kicker">IP-POS-0002 · demande reçue hors ligne</div>
          <h1 className="titre">Enregistrer une demande de contrôle</h1>
        </div>
      </div>
      <div className="v-card boite">
        <FormulaireImport
          action={enregistrerDemandeImportAction}
          interne
          importateurs={importateurs}
          produits={produits}
          reglage={reglage}
          fuseau={infos.fuseau}
          jour={aujourdhui(new Date(), infos.fuseau)}
          annuler="/inspection/importations"
        />
      </div>
    </Coquille>
  );
}
