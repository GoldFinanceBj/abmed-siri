import Link from "next/link";
import { notFound } from "next/navigation";
import { redigerAlerteAction } from "@/app/actions/vigilance-alertes";
import { Coquille } from "@/composants/coquille";
import { Formulaire } from "@/composants/formulaire";
import { champsAlerte } from "@/composants/vigilance/champs-alerte";
import { exigerCompte, peutRedigerAlerte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { paysCourant } from "@/lib/requete-pays";
import { mesuresAuChoix, signalPourAlerte } from "@/modules/vigilance/alertes";
import { produitsAuChoix } from "@/modules/vigilance/signaux";

// Émettre une alerte (VIG-06) : le brouillon naît ici ; rien ne sort avant
// la diffusion, décidée sur la fiche par qui en tient le droit. Depuis un
// signal, son numéro et son produit sont repris.

export const metadata = { title: "Émettre une alerte · SIRI" };

export default async function EmettreUneAlerte({ searchParams }: { searchParams: Promise<{ signal?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutRedigerAlerte(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const [mesures, produits] = await Promise.all([mesuresAuChoix(sql), produitsAuChoix(sql)]);
  const q = await searchParams;
  const s = q.signal ? await signalPourAlerte(sql, compte, q.signal) : null;
  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/alertes" groupe="Vigilance" titre="Émettre une alerte">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/vigilance/alertes">Alertes qualité</Link>
          </div>
          <h1 className="titre">Émettre une alerte</h1>
          <p className="v-help">L&apos;alerte naît en brouillon : relisez-la sur sa fiche, puis diffusez-la (ou faites-la diffuser).</p>
        </div>
      </div>
      <section className="v-card boite">
        <Formulaire
          action={redigerAlerteAction}
          champs={champsAlerte(mesures, produits)}
          valeurs={s ? { origine: "signal", signal: s.numero, produit: s.produitId } : undefined}
          envoyer="Enregistrer le brouillon"
          annuler="/vigilance/alertes"
        />
      </section>
    </Coquille>
  );
}
