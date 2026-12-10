import Link from "next/link";
import { deposerSignalementAction } from "@/app/actions/signalements";
import { FormulaireSignalement } from "@/composants/signalement-public";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";

// Page publique « Signaler » : sans compte. Pharmacie illicite, médicament
// suspect, pratique dangereuse… le signalement arrive au guichet unique de
// l'inspection (IP-POS-0001), qui dit sa recevabilité sous 24 h.

export const metadata = { title: "Signaler · SIRI" };

export default async function Signaler() {
  const { infos } = await paysCourant();
  return (
    <main className="connexion verif sgn-pub">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · {infos.nom} · inspection pharmaceutique
          </div>
          <h1 className="titre">Signaler un problème</h1>
          <p className="v-help">
            Vente de médicaments hors d&apos;une pharmacie, produit suspect ou falsifié, établissement qui exerce sans autorisation, pratique dangereuse :
            dites-le à l&apos;{infos.agence}. Pas besoin de compte. Pour un effet indésirable d&apos;un médicament ou d&apos;un vaccin, <Link href="/declarer">déclarez-le à la vigilance</Link>.
          </p>
        </div>
        <FormulaireSignalement action={deposerSignalementAction} agence={infos.agence} jour={aujourdhui(new Date(), infos.fuseau)} />
        <p className="v-help">
          Déjà signalé ? <Link href="/signaler/suivi">Suivre un signalement</Link> avec son numéro et son code. Les produits déjà signalés par l&apos;agence
          sont dans les <Link href="/alertes">alertes produits</Link>.
        </p>
      </div>
    </main>
  );
}
