import Link from "next/link";
import { Icone } from "@/composants/icones";
import { paysCourant } from "@/lib/requete-pays";

const MESSAGES: Record<string, { texte: string; niveau: "erreur" | "info" }> = {
  inconnu: { texte: "Votre compte d'agent n'est pas encore ouvert dans SIRI : demandez-le à l'administrateur de l'agence.", niveau: "erreur" },
  inactif: { texte: "Votre compte est désactivé : rapprochez-vous de l'administrateur de l'agence.", niveau: "erreur" },
  autre_identite: { texte: "Cette adresse est déjà liée à une autre identité : rapprochez-vous de l'administrateur de l'agence.", niveau: "erreur" },
  expiree: { texte: "La connexion a pris trop de temps : recommencez.", niveau: "erreur" },
  annulee: { texte: "La connexion a été annulée : recommencez quand vous voulez.", niveau: "info" },
  refusee: { texte: "La connexion n'a pas pu être vérifiée : recommencez, et si cela persiste prévenez l'administrateur.", niveau: "erreur" },
  indisponible: { texte: "Le service de connexion ne répond pas : réessayez dans quelques minutes.", niveau: "erreur" },
  deconnecte: { texte: "Vous êtes déconnecté.", niveau: "info" },
};

export default async function Connexion({ searchParams }: { searchParams: Promise<{ erreur?: string; suite?: string }> }) {
  const { infos } = await paysCourant();
  const { erreur, suite } = await searchParams;
  const message = erreur ? MESSAGES[erreur] : undefined;
  const lien = (espace: string) => `/api/auth/connexion?espace=${espace}${suite ? `&suite=${encodeURIComponent(suite)}` : ""}`;
  return (
    <main className="connexion">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · instance {infos.nom}
          </div>
          <h1 className="titre">Connexion à SIRI</h1>
          <p className="v-help">Système d&apos;information de régulation intégré — {infos.nomAgence}.</p>
        </div>
        {message ? <p className={message.niveau}>{message.texte}</p> : null}
        <div className="choix">
          <a href={lien("agents")}>
            <Icone n="cle" s={20} />
            <span>
              Agent de l&apos;{infos.agence}
              <small>Agents, signataires, membres d&apos;instance, administration</small>
            </span>
          </a>
          <a href={lien("usagers")}>
            <Icone n="utilisateur" s={20} />
            <span>
              Usager
              <small>Déposants, établissements, déclarants, partenaires</small>
            </span>
          </a>
        </div>
        <p className="v-help">Pas de mot de passe : vous recevez un lien de connexion par courriel. Le service d&apos;identité de l&apos;agence peut demander en plus un code à usage unique.</p>
        <p className="v-help cnx-pub">
          Sans compte : <Link href="/signaler">signaler un problème</Link> (médicament suspect, vente illicite…) · <Link href="/declarer">déclarer un effet indésirable</Link> · <Link href="/verifier">vérifier un document</Link>
        </p>
      </div>
    </main>
  );
}
