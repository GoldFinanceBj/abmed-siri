import Link from "next/link";
import { notFound } from "next/navigation";
import type { CSSProperties } from "react";
import {
  creerDirectionAction,
  reglerDirectionAction,
  reprendreDirectionAction,
  retirerDirectionAction,
} from "@/app/actions/directions";
import { Coquille } from "@/composants/coquille";
import { BoutonAction, Formulaire, type Option } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { EnteteSaisie, lien, prm, type Params } from "@/composants/referentiels/commun";
import { Tiroir } from "@/composants/tiroir";
import { exigerCompte, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import {
  agentsDeDirection,
  arbre,
  descendants,
  listeDirections,
  sigle,
  type Direction,
  type Noeud,
} from "@/modules/administration/directions";

export const metadata = { title: "Organigramme · SIRI" };

const CHEMIN = "/administration/directions";

const FAITS: Record<string, string> = {
  cree: "Direction créée et inscrite au journal. Les agents y sont placés par leur affectation (Administration → Comptes).",
  reglages: "Réglages enregistrés et inscrits au journal.",
  retire: "Direction retirée : elle n'est plus proposée pour les affectations. Elle reste dans l'historique.",
  repris: "Direction remise en activité.",
};

function Branche({ noeuds, choisi }: { noeuds: Noeud[]; choisi: string | undefined }) {
  return (
    <>
      {noeuds.map((d) => (
        <li key={d.id} className={`oa n${Math.min(d.niveau, 2)}`}>
          <div className={`ou${d.code === choisi ? " sel" : ""}${d.actif ? "" : " dir-r"}`} style={{ "--i": d.rang } as CSSProperties}>
            <Link className="ou-b" href={lien(CHEMIN, { d: d.code })} scroll={false}>
              <span className="ou-s">{sigle(d)}</span>
              <span className="ou-t">
                <b>{d.libelle}</b>
                <span className="ou-m">
                  <span className="ou-c">
                    <Icone n="utilisateur" s={14} /> {d.agents ? pluriel(d.agents, "agent") : "Aucun agent"}
                  </span>
                  {d.enfants.length ? <span>{pluriel(d.enfants.length, "service")}</span> : null}
                  {d.actif ? null : <span className="ou-v">Retirée</span>}
                </span>
              </span>
              <Icone n="chevron" s={16} />
            </Link>
          </div>
          {d.enfants.length ? (
            <ul className="oa-l">
              <Branche noeuds={d.enfants} choisi={choisi} />
              {d.actif ? (
                <li className="oa-plus">
                  <Link className="lien" href={lien(CHEMIN, { vue: "nouveau", parent: d.code })} scroll={false}>
                    <Icone n="plus" s={14} /> Ajouter un service
                  </Link>
                </li>
              ) : null}
            </ul>
          ) : null}
        </li>
      ))}
    </>
  );
}

/** Les directions où l'on peut rattacher : en activité, ni elle-même ni ses descendants. */
function rattachements(liste: Direction[], sauf: Direction | null): Option[] {
  const exclues = sauf ? new Set([sauf.id, ...descendants(liste, sauf.id)]) : new Set<string>();
  const chemin = (d: Direction): string => {
    const p = liste.find((x) => x.id === d.parent_id);
    return p ? `${chemin(p)} › ${d.libelle}` : d.libelle;
  };
  return liste
    .filter((d) => !exclues.has(d.id))
    .map((d) => ({ code: d.code, libelle: chemin(d), retire: !d.actif }))
    .sort((a, b) => a.libelle.localeCompare(b.libelle, "fr"));
}

export default async function Directions({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "administration.roles")) notFound();
  const gereComptes = peut(compte, "administration.comptes");
  const p = await searchParams;
  const { pays, infos } = await paysCourant();
  const jour = aujourdhui(new Date(), infos.fuseau);
  const sql = base(pays);
  const liste = await listeDirections(sql, jour);
  const racines = arbre(liste);
  const vue = prm(p, "vue");
  const choisie = liste.find((d) => d.code === prm(p, "d")) ?? null;
  const parentDe = (d: Direction) => liste.find((x) => x.id === d.parent_id) ?? null;
  const agents = choisie ? await agentsDeDirection(sql, choisie.id, jour) : [];
  const enfants = choisie ? liste.filter((d) => d.parent_id === choisie.id) : [];
  const fait = prm(p, "fait");
  const message = fait ? FAITS[fait] : null;
  const total = liste.filter((d) => d.actif).length;

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Administration" titre="Organigramme">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Administration · directions et services</div>
          <h1 className="titre">Organigramme</h1>
        </div>
        <Link className="v-btn" href={lien(CHEMIN, { vue: "nouveau" })} scroll={false}>
          <Icone n="plus" s={18} /> Nouvelle direction
        </Link>
      </div>
      <p className="v-help par-i">
        Les directions et services de l&apos;agence. Chaque agent y est placé par son affectation, avec son rôle ; le pilotage
        et les corbeilles s&apos;en servent pour regrouper le travail. {total ? `${pluriel(total, "direction ou service", "directions ou services")} en activité.` : ""}
      </p>
      {racines.length ? (
        <section className="v-card par-s dir-c">
          <ul className="org-a">
            <Branche noeuds={racines} choisi={choisie?.code} />
          </ul>
        </section>
      ) : (
        <div className="vide-c">
          <Icone n="couches" s={28} w={2} />
          <b>Organigramme vide</b>
          <span className="v-help">Créez la première direction avec « Nouvelle direction », puis ses services.</span>
        </div>
      )}

      {choisie && vue !== "nouveau" ? (
        <Tiroir fermer={CHEMIN} kicker="Organigramme" titre={choisie.libelle}>
          <EnteteSaisie
            titre={choisie.libelle}
            aide={`Code ${choisie.code} · ${parentDe(choisie) ? `dépend de « ${parentDe(choisie)!.libelle} »` : "direction de tête"}`}
          />
          <div className="chips ref-f">
            {choisie.actif ? <span className="v-tag t-fait">En activité</span> : <span className="v-tag t-warn">Retirée</span>}
          </div>
          {message ? (
            <p className="frm-ok par-ok" role="status">
              {message}
            </p>
          ) : null}
          <section className="dir-b">
            <h3 className="cal-h">Agents affectés aujourd&apos;hui</h3>
            {agents.length ? (
              <ul className="cir-v">
                {agents.map((a) => (
                  <li key={`${a.compte_id}-${a.role}`}>
                    <span>
                      {gereComptes ? (
                        <Link href={`/administration/comptes/${a.compte_id}`}>
                          <b>{a.nom || a.courriel}</b>
                        </Link>
                      ) : (
                        <b>{a.nom || a.courriel}</b>
                      )}
                      <small>{a.role}</small>
                    </span>
                    <span className="cir-s nw">{a.fin ? `jusqu'au ${formatDate(a.fin)}` : `depuis le ${formatDate(a.debut)}`}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="v-help">Personne n&apos;y est affecté aujourd&apos;hui.</p>
            )}
          </section>
          <section className="dir-b">
            <h3 className="cal-h">Services</h3>
            {enfants.length ? (
              <ul className="cir-v">
                {enfants.map((e) => (
                  <li key={e.id}>
                    <Link href={lien(CHEMIN, { d: e.code })} scroll={false}>
                      <b>{e.libelle}</b>
                    </Link>
                    <span className="cir-s nw">{e.actif ? (e.agents ? pluriel(e.agents, "agent") : "Aucun agent") : "Retiré"}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="v-help">Aucun service ne dépend d&apos;elle.</p>
            )}
            {choisie.actif ? (
              <div>
                <Link className="v-btn ghost sm" href={lien(CHEMIN, { vue: "nouveau", parent: choisie.code })} scroll={false}>
                  <Icone n="plus" s={15} /> Ajouter un service
                </Link>
              </div>
            ) : null}
          </section>
          <section className="dir-b">
            <h3 className="cal-h">Nom et rattachement</h3>
            <Formulaire
              key={`${choisie.code}-${choisie.libelle}-${choisie.parent_id}`}
              action={reglerDirectionAction}
              envoyer="Enregistrer"
              cache={{ direction: choisie.code }}
              valeurs={{ libelle: choisie.libelle, parent: parentDe(choisie)?.code ?? "" }}
              compact
              champs={[
                { nom: "libelle", libelle: "Nom", requis: true, max: 200, large: true },
                {
                  nom: "parent",
                  libelle: "Dépend de",
                  type: "choix",
                  vide: "Aucune (direction de tête)",
                  options: rattachements(liste, choisie),
                  large: true,
                  aide: "Un service se déplace avec ses propres services.",
                },
              ]}
            />
          </section>
          <section className="dir-b">
            <h3 className="cal-h">{choisie.actif ? "Retirer" : "Remettre en activité"}</h3>
            <p className="v-help">
              {choisie.actif
                ? "Une direction ne s'efface pas : retirée, elle n'est plus proposée pour les affectations et reste dans l'historique. Il faut d'abord qu'elle soit vide (ni service en activité, ni agent affecté)."
                : "Elle redevient disponible pour les affectations."}
            </p>
            <div className="ref-g">
              {choisie.actif ? (
                <BoutonAction action={retirerDirectionAction} cache={{ direction: choisie.code }} libelle="Retirer" titre={`Retirer ${choisie.libelle}`} />
              ) : (
                <BoutonAction action={reprendreDirectionAction} cache={{ direction: choisie.code }} libelle="Remettre en activité" classe="v-btn sm" />
              )}
            </div>
          </section>
        </Tiroir>
      ) : null}

      {vue === "nouveau" ? (
        <Tiroir fermer={CHEMIN} kicker="Organigramme" titre="Nouvelle direction ou service">
          <EnteteSaisie titre="Nouvelle direction ou service" aide="Placez-la sous une direction existante, ou en tête de l'organigramme." />
          <Formulaire
            action={creerDirectionAction}
            envoyer="Créer"
            annuler={CHEMIN}
            valeurs={{ parent: prm(p, "parent") ?? "" }}
            champs={[
              { nom: "libelle", libelle: "Nom", requis: true, max: 200, large: true, exemple: "Service des autorisations de mise sur le marché" },
              {
                nom: "parent",
                libelle: "Dépend de",
                type: "choix",
                vide: "Aucune (direction de tête)",
                options: rattachements(
                  liste.filter((d) => d.actif),
                  null,
                ),
                large: true,
              },
              {
                nom: "code",
                libelle: "Code",
                max: 41,
                exemple: "Initiales du nom",
                aide: "Court et stable (sigle) : il nomme la direction dans le journal et ne change plus.",
              },
            ]}
          />
        </Tiroir>
      ) : null}
    </Coquille>
  );
}
