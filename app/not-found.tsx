import Link from "next/link";
import { Icone } from "@/composants/icones";

// Page introuvable, en français. Elle sert aussi quand le compte n'a pas le
// droit d'ouvrir la page : SIRI répond « introuvable » plutôt que « interdit »,
// pour ne rien révéler de ce qui existe.

export const metadata = { title: "Page introuvable · SIRI" };

export default function Introuvable() {
  return (
    <main className="connexion verif">
      <div className="v-card">
        <div>
          <div className="v-kicker">SIRI · erreur 404</div>
          <h1 className="titre">Page introuvable</h1>
        </div>
        <div className="verif-r ko" role="status">
          <Icone n="alerte" s={22} w={2} />
          <div>
            <b>Cette page n&apos;existe pas, ou votre compte ne permet pas de l&apos;ouvrir.</b>
            <p>Vérifiez l&apos;adresse, ou revenez à l&apos;accueil. Si vous pensez devoir y accéder, demandez le droit à l&apos;administrateur de SIRI.</p>
          </div>
        </div>
        <p className="v-help">
          <Link href="/">Revenir à l&apos;accueil</Link>
        </p>
      </div>
    </main>
  );
}
