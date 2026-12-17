import Link from "next/link";
import { notFound } from "next/navigation";
import { jetonValide } from "@/lib/lien-connexion";
import { configPays } from "@/lib/pays";
import { paysCourant } from "@/lib/requete-pays";

// Page ouverte par le lien du courriel. Elle ne connecte pas : c'est le bouton
// qui utilise le lien (un filtre de messagerie qui ouvre les liens ne consomme
// rien).
export default async function ConfirmerLien({ searchParams }: { searchParams: Promise<{ j?: string }> }) {
  const { pays, infos } = await paysCourant();
  if (configPays(pays).oidc) notFound();
  const { j } = await searchParams;
  const valide = jetonValide(j);
  return (
    <main className="connexion">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · instance {infos.nom}
          </div>
          <h1 className="titre">Connexion à SIRI</h1>
        </div>
        {valide ? (
          <form method="post" action="/api/auth/lien/confirmer" className="cnx-confirmer">
            <input type="hidden" name="j" value={j} />
            <p className="v-help">Vous avez demandé un lien de connexion. Confirmez pour ouvrir votre session sur cet appareil.</p>
            <button type="submit" className="v-btn">
              Confirmer ma connexion
            </button>
          </form>
        ) : (
          <p className="erreur" role="alert">
            Ce lien est incomplet : ouvrez-le tel quel depuis le courriel, ou <Link href="/connexion">demandez-en un autre</Link>.
          </p>
        )}
      </div>
    </main>
  );
}
