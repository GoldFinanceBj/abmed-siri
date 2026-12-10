import Link from "next/link";
import { deposerDeclarationAction } from "@/app/actions/vigilance";
import { FormulaireDeclaration } from "@/composants/vigilance/declaration-publique";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";

// Page publique « Déclarer un effet indésirable » (VIG-01) : sans compte.
// Patients, proches et professionnels de santé déclarent un effet après un
// médicament ou un vaccin, ou une erreur de médicament. La déclaration arrive
// à la vigilance de l'agence, qui la trie.

export const metadata = { title: "Déclarer un effet indésirable · SIRI" };

export default async function Declarer() {
  const { infos } = await paysCourant();
  return (
    <main className="connexion verif sgn-pub">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · {infos.nom} · vigilance
          </div>
          <h1 className="titre">Déclarer un effet indésirable</h1>
          <p className="v-help">
            Un malaise, une réaction de la peau, un effet inattendu après un médicament ou un vaccin, une erreur de dose : dites-le à l&apos;{infos.agence}, même
            si vous n&apos;êtes pas sûr que le médicament en soit la cause. Pas besoin de compte. Quatre étapes, deux minutes.
          </p>
        </div>
        <FormulaireDeclaration action={deposerDeclarationAction} agence={infos.agence} jour={aujourdhui(new Date(), infos.fuseau)} />
        <p className="v-help">
          Déjà déclaré ? <Link href="/declarer/suivi">Suivre une déclaration</Link> avec son numéro et son code. En cas d&apos;urgence, appelez un médecin ou
          le service des urgences.
        </p>
      </div>
    </main>
  );
}
