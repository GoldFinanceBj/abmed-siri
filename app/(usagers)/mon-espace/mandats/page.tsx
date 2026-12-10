import { finirRepresentationAction, inviterRepresentantAction } from "@/app/actions/homologation-depot";
import { Coquille } from "@/composants/coquille";
import { BoutonAction, Formulaire } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { mandatsDuCompte, type MandatsDuTitulaire } from "@/modules/homologation/portail";

export const metadata = { title: "Utilisateurs et mandats · SIRI" };

// Qui agit pour chaque titulaire que le compte représente. Le responsable du
// titulaire invite ses collaborateurs (dans son propre périmètre) et met fin à
// leur représentation ; l'agence enregistre les responsables et les mandataires.

const QUALITES = { responsable: "Responsable", collaborateur: "Collaborateur", mandataire: "Mandataire" } as const;

function perimetre(ids: string[] | null, produits: MandatsDuTitulaire["produits"]): string {
  if (!ids) return "Tous les produits";
  const noms = ids.map((id) => produits.find((p) => p.id === id)?.nom).filter(Boolean);
  return noms.length === ids.length ? noms.join(", ") : `${ids.length} produit${ids.length > 1 ? "s" : ""}`;
}

export default async function Mandats() {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const titulaires = await mandatsDuCompte(base(pays), compte);
  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/mandats" groupe="Mon espace" titre="Utilisateurs et mandats">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Qui agit pour le titulaire</div>
          <h1 className="titre">Utilisateurs et mandats</h1>
        </div>
      </div>
      {!titulaires.length ? (
        <div className="vide-c">
          <Icone n="equipe" s={28} w={2} />
          <b>Vous n&apos;agissez pour aucun titulaire</b>
          <span className="v-help">Le responsable d&apos;un laboratoire vous invite, ou l&apos;{infos.agence} enregistre votre mandat.</span>
        </div>
      ) : null}
      {titulaires.map((m) => {
        const r = m.representation;
        // Le responsable ne confie que ce qu'il représente lui-même.
        const confiables = r.produits ? m.produits.filter((p) => r.produits!.includes(p.id)) : m.produits;
        return (
          <section key={r.id} style={{ marginBottom: 26 }}>
            <div className="gt-h">
              <h2>{r.organisation}</h2>
              <span className="gt-n">{m.representants.length}</span>
              <span className="v-help">
                Vous : {QUALITES[r.qualite].toLowerCase()} · {perimetre(r.produits, m.produits).toLowerCase()}
              </span>
            </div>
            <div className="v-card tab-w">
              <table className="t">
                <thead>
                  <tr>
                    <th>Utilisateur</th>
                    <th>Rôle</th>
                    <th>Périmètre</th>
                    <th>Depuis</th>
                    {m.gere ? <th /> : null}
                  </tr>
                </thead>
                <tbody>
                  {m.representants.map((x) => (
                    <tr key={x.id}>
                      <td>
                        <b>{[x.prenom, x.nom].filter(Boolean).join(" ")}</b>
                        {m.gere ? <div className="v-help">{x.courriel}</div> : null}
                        {x.jamais_connecte ? <div className="v-help">Pas encore connecté</div> : null}
                      </td>
                      <td data-l="Rôle">{QUALITES[x.qualite]}</td>
                      <td data-l="Périmètre">{perimetre(x.produits, m.produits)}</td>
                      <td className="nw" data-l="Depuis">{formatHorodatage(x.debut, infos.fuseau)}</td>
                      {m.gere ? (
                        <td className="nw">
                          {x.compte_id !== compte.id ? (
                            <BoutonAction
                              action={finirRepresentationAction}
                              cache={{ representation: r.id, cible: x.id }}
                              libelle="Mettre fin"
                              titre={`Mettre fin à la représentation de ${x.courriel}`}
                            />
                          ) : null}
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {m.gere ? (
              <div className="v-card boite" style={{ marginTop: 14 }}>
                <h2 className="v-h2" style={{ marginBottom: 4 }}>
                  Inviter un utilisateur
                </h2>
                <p className="v-help" style={{ margin: "0 0 14px" }}>
                  La personne invitée se connecte au portail avec cette adresse (lien de connexion par courriel) et agit pour {r.organisation} dans le périmètre choisi.
                  Un mandataire extérieur est enregistré par l&apos;{infos.agence}, sur présentation du mandat.
                </p>
                <Formulaire
                  action={inviterRepresentantAction}
                  cache={{ representation: r.id }}
                  envoyer="Inviter"
                  compact
                  champs={[
                    { nom: "courriel", libelle: "Adresse électronique", type: "courriel", requis: true, large: true },
                    { nom: "prenom", libelle: "Prénom" },
                    { nom: "nom", libelle: "Nom", requis: true },
                    {
                      nom: "qualite",
                      libelle: "Rôle",
                      type: "choix",
                      requis: true,
                      options: [
                        { code: "collaborateur", libelle: "Collaborateur : dépose et répond, dans son périmètre" },
                        { code: "responsable", libelle: "Responsable : comme vous, invite aussi les autres" },
                      ],
                      large: true,
                    },
                    ...(confiables.length
                      ? [
                          {
                            nom: "produits",
                            libelle: "Produits confiés",
                            type: "cases" as const,
                            options: confiables.map((p) => ({ code: p.id, libelle: p.nom })),
                            aide: r.produits
                              ? "Cochez au moins un produit. Un responsable reçoit votre périmètre."
                              : "Aucun coché : tous les produits du titulaire. Un responsable reçoit votre périmètre.",
                          },
                        ]
                      : []),
                  ]}
                />
              </div>
            ) : null}
          </section>
        );
      })}
    </Coquille>
  );
}
