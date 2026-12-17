import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { lireInscription, NOM_COOKIE_INSCRIPTION } from "@/lib/flux-connexion";
import { configPays } from "@/lib/pays";
import { paysCourant } from "@/lib/requete-pays";

// Premier accès d'un usager venu par un lien : son nom, puis son espace.
export default async function Profil({ searchParams }: { searchParams: Promise<{ erreur?: string }> }) {
  const { pays, infos } = await paysCourant();
  const config = configPays(pays);
  if (config.oidc) notFound();
  const inscription = await lireInscription((await cookies()).get(NOM_COOKIE_INSCRIPTION)?.value, config.sessionSecret, pays);
  if (!inscription) redirect("/connexion?erreur=expiree");
  const { erreur } = await searchParams;
  return (
    <main className="connexion">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · instance {infos.nom}
          </div>
          <h1 className="titre">Créer votre espace</h1>
          <p className="v-help">
            Adresse vérifiée : <b>{inscription.courriel}</b>. Indiquez votre nom : il apparaîtra sur vos demandes et dans les échanges avec l&apos;agence.
          </p>
        </div>
        {erreur === "champs" ? (
          <p className="erreur" role="alert">
            Indiquez votre prénom et votre nom.
          </p>
        ) : null}
        <form method="post" action="/api/auth/lien/profil" className="cnx-confirmer">
          <label htmlFor="prenom">Prénom</label>
          <input id="prenom" name="prenom" className="v-input" required maxLength={100} autoComplete="given-name" />
          <label htmlFor="nom">Nom</label>
          <input id="nom" name="nom" className="v-input" required maxLength={200} autoComplete="family-name" />
          <button type="submit" className="v-btn">
            Créer mon espace
          </button>
        </form>
      </div>
    </main>
  );
}
