import Link from "next/link";
import { notFound } from "next/navigation";
import { creerRoleAction } from "@/app/actions/roles";
import { Coquille } from "@/composants/coquille";
import { Formulaire } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { EnteteSaisie, lien, options, prm, type Params } from "@/composants/referentiels/commun";
import { Tiroir } from "@/composants/tiroir";
import { exigerCompte, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { TOUS_LES_DROITS } from "@/lib/droits";
import { listeRoles, PROFILS, type LigneRole } from "@/modules/administration/roles";

export const metadata = { title: "Rôles et droits · SIRI" };

const CHEMIN = "/administration/roles";

function Tableau({ roles, usagers }: { roles: LigneRole[]; usagers?: boolean }) {
  return (
    <div className="v-card tab-w">
      <table className="t">
        <thead>
          <tr>
            <th>Rôle</th>
            <th>Profil</th>
            {usagers ? null : <th>Droits</th>}
            <th>Titulaires</th>
            {usagers ? null : <th>Circuits</th>}
          </tr>
        </thead>
        <tbody>
          {roles.map((r) => (
            <tr key={r.code} className={`clic${r.actif ? "" : " retire"}`}>
              <td>
                <Link href={`${CHEMIN}/${encodeURIComponent(r.code)}`} className="t-dos t-lien">
                  <b>{r.libelle}</b>
                  <small>
                    {r.code}
                    {r.actif ? "" : " · retiré"}
                  </small>
                </Link>
              </td>
              <td data-l="Profil">{PROFILS[r.profil]}</td>
              {usagers ? null : (
                <td className="nw" data-l="Droits">
                  {r.droits.length === TOUS_LES_DROITS.length ? (
                    <span className="v-tag t-warn">Tous les droits</span>
                  ) : r.droits.length ? (
                    pluriel(r.droits.length, "droit")
                  ) : (
                    <span className="cir-s">Étapes seulement</span>
                  )}
                </td>
              )}
              <td className="nw" data-l="Titulaires">
                {r.titulaires ? pluriel(r.titulaires, "compte") : <span className="cir-s">Aucun</span>}
              </td>
              {usagers ? null : (
                <td className="nw" data-l="Circuits">
                  {r.etapes ? pluriel(r.etapes, "étape") : <span className="cir-s">—</span>}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function Roles({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "administration.roles")) notFound();
  const vue = prm(await searchParams, "vue");
  const { pays, infos } = await paysCourant();
  const roles = await listeRoles(base(pays), aujourdhui(new Date(), infos.fuseau));
  const agents = roles.filter((r) => r.espace === "agents");
  const usagers = roles.filter((r) => r.espace === "usagers");

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Administration" titre="Rôles et droits">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Administration · qui fait quoi dans SIRI</div>
          <h1 className="titre">Rôles et droits</h1>
        </div>
        <Link className="v-btn" href={lien(CHEMIN, { vue: "nouveau" })} scroll={false}>
          <Icone n="plus" s={18} /> Nouveau rôle
        </Link>
      </div>
      <p className="v-help par-i">
        Un rôle dit ce qu&apos;un agent peut faire : ses droits ouvrent des écrans (paramétrage, référentiels, pilotage), et
        les circuits lui confient des étapes. Un compte reçoit ses rôles par une affectation datée ; son suppléant les
        exerce pendant son absence.
      </p>
      {agents.length ? (
        <section className="rol-sec">
          <h2 className="cal-h">Agents de l&apos;agence, instances, experts</h2>
          <Tableau roles={agents} />
        </section>
      ) : (
        <div className="vide-c">
          <Icone n="cle" s={28} w={2} />
          <b>Aucun rôle</b>
          <span className="v-help">Créez le premier avec « Nouveau rôle ».</span>
        </div>
      )}
      {usagers.length ? (
        <section className="rol-sec">
          <h2 className="cal-h">Usagers du portail</h2>
          <p className="v-help">Ils ne reçoivent pas de droits d&apos;agent : un usager ne voit que ses propres dossiers.</p>
          <Tableau roles={usagers} usagers />
        </section>
      ) : null}
      {vue === "nouveau" ? (
        <Tiroir fermer={CHEMIN} kicker="Rôles et droits" titre="Nouveau rôle">
          <EnteteSaisie
            titre="Nouveau rôle"
            aide="Il naît sans droit : vous cochez ensuite ses droits dans sa fiche, et l'affectez aux comptes."
          />
          <Formulaire
            action={creerRoleAction}
            envoyer="Créer le rôle"
            annuler={CHEMIN}
            champs={[
              { nom: "libelle", libelle: "Nom", requis: true, max: 200, large: true, exemple: "Chef du service des autorisations" },
              {
                nom: "profil",
                libelle: "Profil",
                type: "choix",
                options: options(PROFILS),
                requis: true,
                large: true,
                aide: "Le profil des usagers (déposant, déclarant, public) en fait un rôle du portail, sans droit d'agent.",
              },
              { nom: "description", libelle: "Ce qu'il fait", type: "zone", max: 1000, exemple: "Valide la recevabilité, signe les lettres de demande de compléments…" },
              {
                nom: "code",
                libelle: "Code",
                max: 41,
                exemple: "Tiré du nom",
                aide: "Il relie le rôle aux étapes des circuits ; il ne change plus.",
              },
            ]}
          />
        </Tiroir>
      ) : null}
    </Coquille>
  );
}
