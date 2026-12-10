import Link from "next/link";
import { suivreDeclarationAction } from "@/app/actions/vigilance";
import { SuiviDeclaration } from "@/composants/vigilance/declaration-publique";
import { paysCourant } from "@/lib/requete-pays";
import { numeroDeSaisie } from "@/modules/vigilance/cas-regles";

// Suivi public d'une déclaration : avec son numéro et son code, le déclarant
// lit où elle en est, en clair. Rien de l'évaluation (ni imputabilité, ni
// codage, ni avis) ; un numéro sans son code ne montre rien.

export const metadata = { title: "Suivre une déclaration · SIRI" };

export default async function Suivi({ searchParams }: { searchParams: Promise<{ numero?: string }> }) {
  const { infos } = await paysCourant();
  const n = (await searchParams).numero;
  return (
    <main className="connexion verif sgn-pub">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · {infos.nom} · vigilance
          </div>
          <h1 className="titre">Suivre une déclaration</h1>
          <p className="v-help">Saisissez le numéro et le code de suivi donnés à l&apos;envoi de votre déclaration.</p>
        </div>
        <SuiviDeclaration action={suivreDeclarationAction} numero={(n && numeroDeSaisie(n)) || ""} fuseau={infos.fuseau} />
        <p className="v-help">
          <Link href="/declarer">Faire une déclaration</Link> · code perdu ? Il ne peut pas être retrouvé : faites une nouvelle déclaration en rappelant le
          numéro de la première.
        </p>
      </div>
    </main>
  );
}
