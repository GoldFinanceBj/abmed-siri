import Link from "next/link";
import { notFound } from "next/navigation";
import { redigerAlerteAction } from "@/app/actions/vigilance-alertes";
import { Coquille } from "@/composants/coquille";
import { Formulaire } from "@/composants/formulaire";
import { champsAlerte } from "@/composants/vigilance/champs-alerte";
import { exigerCompte, peutRedigerAlerte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { paysCourant } from "@/lib/requete-pays";
import { prelevementPourAlerte } from "@/modules/demarches/laboratoire";
import { mesuresAuChoix, signalPourAlerte } from "@/modules/vigilance/alertes";
import { produitsAuChoix } from "@/modules/vigilance/signaux";

// Émettre une alerte (VIG-06) : le brouillon naît ici ; rien ne sort avant
// la diffusion, décidée sur la fiche par qui en tient le droit. Depuis un
// signal, son numéro et son produit sont repris ; depuis un prélèvement non
// conforme d'une campagne (retrait de lot), son produit, son lot et le
// constat du laboratoire.

export const metadata = { title: "Émettre une alerte · SIRI" };

export default async function EmettreUneAlerte({ searchParams }: { searchParams: Promise<{ signal?: string; campagne?: string; prelevement?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutRedigerAlerte(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const [mesures, produits] = await Promise.all([mesuresAuChoix(sql), produitsAuChoix(sql)]);
  const q = await searchParams;
  const s = q.signal ? await signalPourAlerte(sql, compte, q.signal) : null;
  const p = !s && q.campagne && q.prelevement ? await prelevementPourAlerte(sql, compte, q.campagne, q.prelevement) : null;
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
          valeurs={
            s
              ? { origine: "signal", signal: s.numero, produit: s.produitId }
              : p
                ? {
                    origine: "surveillance",
                    nature: "qualite_inferieure",
                    titre: `${p.designation} : lot ${p.lot} non conforme`.slice(0, 200),
                    designation: p.designation,
                    produit: p.produitId ?? undefined,
                    lots: p.lot,
                    description: p.description,
                    precision: p.precision,
                  }
                : undefined
          }
          envoyer="Enregistrer le brouillon"
          annuler="/vigilance/alertes"
        />
      </section>
    </Coquille>
  );
}
