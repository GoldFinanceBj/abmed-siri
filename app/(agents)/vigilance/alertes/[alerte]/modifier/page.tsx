import Link from "next/link";
import { notFound } from "next/navigation";
import { modifierAlerteAction } from "@/app/actions/vigilance-alertes";
import { Coquille } from "@/composants/coquille";
import { Formulaire } from "@/composants/formulaire";
import { champsAlerte } from "@/composants/vigilance/champs-alerte";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { paysCourant } from "@/lib/requete-pays";
import { ficheAlerte, mesuresAuChoix, type FicheAlerte } from "@/modules/vigilance/alertes";
import { lienAlerte } from "@/modules/vigilance/alertes-regles";
import { produitsAuChoix } from "@/modules/vigilance/signaux";

// Reprendre le brouillon d'une alerte : tant qu'elle n'est pas diffusée.

export const metadata = { title: "Modifier une alerte · SIRI" };

export default async function ModifierUneAlerte({ params }: { params: Promise<{ alerte: string }> }) {
  const compte = await exigerCompte("agents");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  let f: FicheAlerte;
  try {
    f = await ficheAlerte(sql, compte, (await params).alerte);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  if (!f.permis.modifier) notFound();
  const [mesures, produits] = await Promise.all([mesuresAuChoix(sql), produitsAuChoix(sql)]);
  // La mesure du brouillon reste proposée même si les réglages l'ont retirée depuis.
  const choix = mesures.some((m) => m.code === f.mesureCode) ? mesures : [...mesures, { code: f.mesureCode, libelle: `${f.mesure} (retirée des réglages)` }];
  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/alertes" groupe="Vigilance" titre={f.numero}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/vigilance/alertes">Alertes qualité</Link> · <Link href={lienAlerte(f.numero)}>{f.numero}</Link>
          </div>
          <h1 className="titre">Modifier le brouillon</h1>
        </div>
      </div>
      <section className="v-card boite">
        <Formulaire
          action={modifierAlerteAction}
          cache={{ alerte: f.numero }}
          champs={champsAlerte(choix, produits)}
          valeurs={{
            nature: f.nature,
            titre: f.titre,
            designation: f.designation,
            produit: f.produitId ?? "",
            lots: f.lots.join(", "),
            fabricant: f.fabricant ?? "",
            description: f.description,
            conseil: f.conseil,
            mesure: f.mesureCode,
            origine: f.origine,
            signal: f.signal ?? "",
            cas: f.cas ?? "",
            precision: f.precision ?? "",
            note_interne: f.noteInterne ?? "",
          }}
          envoyer="Enregistrer le brouillon"
          annuler={lienAlerte(f.numero)}
        />
      </section>
    </Coquille>
  );
}
