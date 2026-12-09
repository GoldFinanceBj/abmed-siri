import Link from "next/link";
import { notFound } from "next/navigation";
import { instanceAction } from "@/app/actions/commission";
import { Coquille } from "@/composants/coquille";
import { Formulaire } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { EnteteSaisie, lien, prm, type Params } from "@/composants/referentiels/commun";
import { Tiroir } from "@/composants/tiroir";
import { exigerCompte, peutGererInstances } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { listeInstances, rolesDesAgents } from "@/modules/homologation/commission";

export const metadata = { title: "Instances et mandats · SIRI" };

const CHEMIN = "/administration/instances";

// Administration → Instances et mandats (droit administration.instances) :
// les commissions et comités, leur secrétariat (un rôle des agents, celui
// de l'étape où l'instance rend son avis), leur quorum et leurs membres.

export default async function Instances({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peutGererInstances(compte)) notFound();
  const vue = prm(await searchParams, "vue");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const [instances, roles] = await Promise.all([listeInstances(sql, compte, jour), vue === "nouvelle" ? rolesDesAgents(sql) : Promise.resolve([])]);
  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Administration" titre="Instances et mandats">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Administration · commissions et comités</div>
          <h1 className="titre">Instances et mandats</h1>
        </div>
        <Link className="v-btn" href={lien(CHEMIN, { vue: "nouvelle" })} scroll={false}>
          <Icone n="plus" s={18} /> Nouvelle instance
        </Link>
      </div>
      <p className="v-help par-i">
        Une instance rend un avis sur les dossiers parvenus à une étape de leur circuit : son secrétariat est le rôle de
        cette étape. Ses membres sont des comptes des agents, nommés pour un mandat daté ; convoqués à une séance, ils ne
        voient que les dossiers de son ordre du jour, et seulement après leur déclaration d&apos;intérêts.
      </p>
      {instances.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Instance</th>
                <th>Secrétariat</th>
                <th>Membres en fonction</th>
                <th>Fin de mandat la plus proche</th>
                <th>Prochaine séance</th>
              </tr>
            </thead>
            <tbody>
              {instances.map((i) => (
                <tr key={i.id} className={`clic${i.actif ? "" : " retire"}`}>
                  <td>
                    <Link href={`${CHEMIN}/${encodeURIComponent(i.code)}`} className="t-dos t-lien">
                      <b>{i.sigle}</b>
                      <small>
                        {i.libelle}
                        {i.actif ? "" : " · retirée"}
                      </small>
                    </Link>
                  </td>
                  <td data-l="Secrétariat">{i.roleLibelle}</td>
                  <td className="nw" data-l="Membres">
                    <span className={`v-tag ${i.membres >= i.quorum ? "t-fait" : "t-warn"}`}>
                      {i.membres} · quorum {i.quorum}
                    </span>
                  </td>
                  <td className="nw" data-l="Fin de mandat">
                    {i.finProchaine ? formatDate(i.finProchaine) : <span className="cir-s">—</span>}
                  </td>
                  <td data-l="Prochaine séance">
                    {i.prochaine ? (
                      <>
                        {formatDate(i.prochaine.date)} · {i.prochaine.libelle}
                        {i.prochaine.convoques ? (
                          <span className="v-help">
                            {" "}
                            · déclarations {i.prochaine.declarations} / {i.prochaine.convoques}
                          </span>
                        ) : null}
                      </>
                    ) : (
                      <span className="cir-s">Aucune</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="equipe" s={28} w={2} />
          <b>Aucune instance</b>
          <span className="v-help">Créez la première avec « Nouvelle instance » (la commission d&apos;homologation, par exemple).</span>
        </div>
      )}
      <p className="v-help">{pluriel(instances.filter((i) => i.actif).length, "instance en service", "instances en service")}.</p>
      {vue === "nouvelle" ? (
        <Tiroir fermer={CHEMIN} kicker="Instances et mandats" titre="Nouvelle instance">
          <EnteteSaisie titre="Nouvelle instance" aide="Vous nommez ensuite ses membres, dans sa fiche, pour des mandats datés." />
          <Formulaire
            action={instanceAction}
            envoyer="Créer l'instance"
            annuler={CHEMIN}
            champs={[
              { nom: "libelle", libelle: "Nom", requis: true, max: 160, large: true, exemple: "Commission nationale d'homologation" },
              { nom: "sigle", libelle: "Sigle", requis: true, max: 16, exemple: "CNHPS" },
              { nom: "quorum", libelle: "Quorum (membres présents)", type: "decimal", requis: true, exemple: "6" },
              {
                nom: "role_secretariat",
                libelle: "Secrétariat",
                type: "choix",
                options: roles,
                vide: "Choisir le rôle",
                requis: true,
                large: true,
                aide: "Le rôle de l'étape du circuit où l'instance rend son avis : ses titulaires préparent et tiennent les séances.",
              },
              { nom: "code", libelle: "Code", max: 41, exemple: "cnhps", aide: "Tiré du sigle s'il est laissé vide ; il ne change plus." },
            ]}
          />
        </Tiroir>
      ) : null}
    </Coquille>
  );
}
