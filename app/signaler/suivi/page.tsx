import Link from "next/link";
import { suivreSignalementAction } from "@/app/actions/signalements";
import { SuiviSignalement } from "@/composants/signalement-public";
import { paysCourant } from "@/lib/requete-pays";
import { numeroDeSaisie } from "@/modules/inspection/signalements-regles";

// Suivi public d'un signalement : avec son numéro et son code, le signalant
// lit où il en est, en clair. Rien de l'instruction (ni motif, ni
// établissement, ni résultats) ; un numéro sans son code ne montre rien. Le
// code part en POST : il n'entre ni dans l'adresse ni dans l'historique.

export const metadata = { title: "Suivre un signalement · SIRI" };

export default async function Suivi({ searchParams }: { searchParams: Promise<{ numero?: string }> }) {
  const { infos } = await paysCourant();
  const n = (await searchParams).numero;
  return (
    <main className="connexion verif sgn-pub">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · {infos.nom} · signalements
          </div>
          <h1 className="titre">Suivre un signalement</h1>
          <p className="v-help">Saisissez le numéro et le code de suivi donnés à l&apos;envoi de votre signalement.</p>
        </div>
        <SuiviSignalement action={suivreSignalementAction} numero={(n && numeroDeSaisie(n)) || ""} fuseau={infos.fuseau} />
        <p className="v-help">
          <Link href="/signaler">Faire un signalement</Link> · code perdu ? Il ne peut pas être retrouvé : faites un nouveau signalement en rappelant le
          numéro du premier.
        </p>
      </div>
    </main>
  );
}
