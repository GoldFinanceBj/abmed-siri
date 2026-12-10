import Link from "next/link";
import { notFound } from "next/navigation";
import { rendreInvestigationAction } from "@/app/actions/vigilance";
import { Coquille } from "@/composants/coquille";
import { FormulaireInvestigation } from "@/composants/vigilance/formulaire-investigation";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { ficheCas, type FicheCas } from "@/modules/vigilance/cas";
import { slugCas } from "@/modules/vigilance/cas-regles";
import { comiteDuCas } from "@/modules/vigilance/comites";

export const metadata = { title: "Rapport d'investigation · SIRI" };

// Le rapport de l'investigation en cours d'une MAPI, rédigé par l'enquêteur
// désigné (ou l'évaluateur du cas). Les vaccins suspects de la dernière
// version, leurs lots, la date et le lieu sont repris pour être vérifiés.

export default async function Investigation({ params }: { params: Promise<{ cas: string }> }) {
  const compte = await exigerCompte("agents");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  let f: FicheCas;
  try {
    f = await ficheCas(sql, compte, (await params).cas);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const k = await comiteDuCas(sql, compte, f, jour);
  const inv = k.etat.investigation;
  if (!k.droits.rendre || !inv) notFound();
  const contenu = f.versionsLues.at(-1)!.contenu;
  const suspects = contenu.produits.filter((p) => p.role !== "concomitant");
  const retour = `/vigilance/cas/${slugCas(f.numero)}`;
  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/cas" groupe="Vigilance" titre="Rapport d'investigation">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/vigilance/cas">Cas de vigilance</Link> · <Link href={retour}>{f.numero}</Link> · MAPI
          </div>
          <h1 className="titre">Rapport d&apos;investigation</h1>
          <p className="v-help">
            {f.produit} · {f.effet} · à rendre avant le {formatDate(inv.rendreAvant)}
            {inv.enqueteurId === compte.id ? "" : ` (enquêteur : ${inv.enqueteur})`}
          </p>
          {inv.consignes ? <p className="vig-motif">{inv.consignes}</p> : null}
        </div>
      </div>
      <FormulaireInvestigation
        action={rendreInvestigationAction}
        cas={f.numero}
        jour={jour}
        initial={{
          vaccins: suspects.map((p) => ({ nom: p.nom, lot: p.lot ?? "", fabricant: "", peremption: "", diluant_lot: "" })),
          date: suspects.find((p) => p.debut)?.debut ?? "",
          lieu: contenu.lieu ?? "",
        }}
      />
    </Coquille>
  );
}
