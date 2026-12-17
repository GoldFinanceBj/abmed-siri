import Link from "next/link";
import { notFound } from "next/navigation";
import { ouvrirCompteAction } from "@/app/actions/comptes";
import { Coquille } from "@/composants/coquille";
import { Formulaire } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { EnteteSaisie, lien, prm, Recherche, type Params } from "@/composants/referentiels/commun";
import { Tiroir } from "@/composants/tiroir";
import { exigerCompte, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatHorodatage } from "@/lib/format";
import { configPays, modeConnexion } from "@/lib/pays";
import { paysCourant } from "@/lib/requete-pays";
import { choixAffectation, listeComptes } from "@/modules/administration/comptes";

export const metadata = { title: "Comptes des agents · SIRI" };

const CHEMIN = "/administration/comptes";
const ETATS = { actifs: "Actifs", desactives: "Désactivés", tous: "Tous" } as const;
type Etat = keyof typeof ETATS;

export default async function Comptes({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "administration.comptes")) notFound();
  const p = await searchParams;
  const q = prm(p, "q");
  const brut = prm(p, "etat");
  const etat: Etat = brut === "desactives" || brut === "tous" ? brut : "actifs";
  const vue = prm(p, "vue");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const [tous, choix] = await Promise.all([listeComptes(sql, jour, { q, etat: "tous" }), vue === "nouveau" ? choixAffectation(sql) : null]);
  const nombre = { actifs: tous.filter((c) => c.actif).length, desactives: tous.filter((c) => !c.actif).length, tous: tous.length };
  const liste = etat === "tous" ? tous : tous.filter((c) => c.actif === (etat === "actifs"));
  const ici = { q, etat: etat === "actifs" ? undefined : etat };
  const keycloak = !!configPays(pays).keycloakAdmin;
  const parLien = modeConnexion(configPays(pays)) === "lien";

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Administration" titre="Comptes des agents">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Administration · qui se connecte, avec quels rôles</div>
          <h1 className="titre">Comptes des agents</h1>
        </div>
        <Link className="v-btn" href={lien(CHEMIN, { ...ici, vue: "nouveau" })} scroll={false}>
          <Icone n="plus" s={18} /> Ouvrir un compte
        </Link>
      </div>
      <p className="v-help par-i">
        Un agent se connecte par un lien reçu à son adresse électronique, sans mot de passe. Ses rôles viennent de ses
        affectations datées ; pendant une absence, son suppléant les exerce. Un compte ne s&apos;efface pas : il se désactive.
      </p>
      <Recherche chemin={CHEMIN} q={q} garder={{ etat: ici.etat }} exemple="Nom ou adresse électronique" />
      <div className="chips ref-f" aria-label="Filtrer par état du compte">
        {(Object.keys(ETATS) as Etat[]).map((x) => (
          <Link key={x} className="chip" href={lien(CHEMIN, { q, etat: x === "actifs" ? undefined : x })} aria-pressed={etat === x} scroll={false}>
            {ETATS[x]} <span className="o-n">{nombre[x]}</span>
          </Link>
        ))}
      </div>
      {liste.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Agent</th>
                <th>Rôles aujourd&apos;hui</th>
                <th>Dernière connexion</th>
              </tr>
            </thead>
            <tbody>
              {liste.map((c) => (
                <tr key={c.id} className={`clic${c.actif ? "" : " retire"}`}>
                  <td>
                    <Link href={`${CHEMIN}/${c.id}`} className="t-dos t-lien">
                      <b>{[c.prenom, c.nom].filter(Boolean).join(" ")}</b>
                      <small>
                        {c.courriel}
                        {c.actif ? "" : " · désactivé"}
                      </small>
                    </Link>
                  </td>
                  <td data-l="Rôles">
                    {c.roles.length ? c.roles.join(" · ") : <span className="cir-s">Aucun rôle aujourd&apos;hui</span>}
                  </td>
                  <td className="nw" data-l="Connexion">
                    {c.derniere_connexion_le ? (
                      formatHorodatage(c.derniere_connexion_le, infos.fuseau)
                    ) : (
                      <span className="cir-s">{c.rattache ? "—" : "Jamais connecté"}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="utilisateur" s={28} w={2} />
          <b>{q ? "Aucun compte ne correspond" : etat === "desactives" ? "Aucun compte désactivé" : "Aucun compte"}</b>
          <span className="v-help">{q ? "Essayez une partie du nom ou de l'adresse." : "Ouvrez le premier avec « Ouvrir un compte »."}</span>
        </div>
      )}
      {vue === "nouveau" && choix ? (
        <Tiroir fermer={lien(CHEMIN, ici)} kicker="Comptes des agents" titre="Ouvrir un compte">
          <EnteteSaisie
            titre="Ouvrir un compte"
            aide={
              parLien
                ? "L'agent pourra se connecter dès aujourd'hui : sur la page de connexion, il saisit cette adresse et reçoit un lien."
                : keycloak
                  ? "SIRI crée aussi son identité de connexion : l'agent pourra se connecter dès aujourd'hui en demandant un lien à son adresse."
                  : "L'identité de connexion n'est pas créée automatiquement sur cette instance : créez-la dans Keycloak avec la même adresse."
            }
          />
          {choix.roles.length ? (
            <Formulaire
              action={ouvrirCompteAction}
              envoyer="Ouvrir le compte"
              annuler={lien(CHEMIN, ici)}
              valeurs={{ debut: jour }}
              champs={[
                { nom: "prenom", libelle: "Prénom", max: 200, exemple: "Afi" },
                { nom: "nom", libelle: "Nom", requis: true, max: 200, exemple: "Dossou" },
                {
                  nom: "courriel",
                  libelle: "Adresse électronique professionnelle",
                  type: "courriel",
                  requis: true,
                  large: true,
                  max: 254,
                  exemple: "a.dossou@agence.bj",
                  aide: "C'est là qu'il reçoit ses liens de connexion ; elle ne se change plus.",
                },
                { titre: "Première affectation", aide: "D'autres rôles s'ajoutent ensuite dans sa fiche." },
                { nom: "role", libelle: "Rôle", type: "choix", options: choix.roles, requis: true },
                { nom: "direction", libelle: "Direction ou service", type: "choix", options: choix.directions, vide: "Aucune (toute l'agence)" },
                { nom: "debut", libelle: "À partir du", type: "date", requis: true },
              ]}
            />
          ) : (
            <p className="v-help">
              Aucun rôle d&apos;agent n&apos;est en service : créez-en un d&apos;abord (Administration → Rôles et droits).
            </p>
          )}
        </Tiroir>
      ) : null}
    </Coquille>
  );
}
