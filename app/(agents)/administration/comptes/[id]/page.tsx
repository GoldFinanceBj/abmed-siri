import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ajouterAffectationAction,
  ajouterSuppleanceAction,
  arreterSuppleanceAction,
  desactiverCompteAction,
  reactiverCompteAction,
  reglerIdentiteAction,
  synchroniserIdentiteAction,
  terminerAffectationAction,
} from "@/app/actions/comptes";
import { Coquille } from "@/composants/coquille";
import { BoutonAction, Formulaire } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { EnteteSaisie, lien, prm, type Params } from "@/composants/referentiels/commun";
import { Tiroir } from "@/composants/tiroir";
import { exigerCompte, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import type { EtatIdentite } from "@/lib/keycloak-admin";
import { configPays, modeConnexion } from "@/lib/pays";
import { paysCourant } from "@/lib/requete-pays";
import {
  choixAffectation,
  ficheCompte,
  suppleantsPossibles,
  type EtatAffectation,
} from "@/modules/administration/comptes";

export const metadata = { title: "Compte · SIRI" };

const FAITS: Record<string, string> = {
  ouvert: "Compte ouvert et inscrit au journal.",
  identite: "Nom enregistré et inscrit au journal.",
  affecte: "Affectation enregistrée : ses droits suivent dès la prochaine page qu'il ouvre.",
  "affectation-terminee": "Affectation terminée : elle reste dans l'historique.",
  "affectation-annulee": "Affectation annulée : elle n'avait pas commencé.",
  suppleance: "Suppléance enregistrée : le suppléant exercera ses rôles pendant ces dates.",
  "suppleance-arretee": "Suppléance arrêtée hier soir : elle reste dans l'historique.",
  "suppleance-annulee": "Suppléance annulée.",
  desactive: "Compte désactivé : SIRI le refuse dès sa prochaine page, et ses affectations restent pour l'historique.",
  reactive: "Compte réactivé : il retrouve les rôles de ses affectations en cours.",
  keycloak: "",
};

const KC: Record<EtatIdentite, { texte: string; ok: boolean }> = {
  creee: { texte: "Son identité de connexion est créée : il peut demander un lien de connexion à son adresse.", ok: true },
  existante: { texte: "Une identité de connexion existait déjà à cette adresse : elle sert telle quelle.", ok: true },
  reactivee: { texte: "Son identité de connexion est active.", ok: true },
  desactivee: { texte: "Son identité de connexion est désactivée et ses sessions sont fermées.", ok: true },
  non_configure: {
    texte: "La gestion des identités n'est pas configurée sur cette instance : faites le même geste dans Keycloak, à la même adresse.",
    ok: false,
  },
  echec: {
    texte: "Keycloak n'a pas répondu : son identité de connexion n'a pas suivi. Réessayez avec « Mettre à jour l'identité » ou faites-le dans Keycloak.",
    ok: false,
  },
};

const ETAT: Record<EtatAffectation, [string, string]> = {
  en_cours: ["En cours", "t-fait"],
  a_venir: ["À venir", "t-cours"],
  terminee: ["Terminée", "t-neutre"],
};

const veille = (jour: string) => {
  const d = new Date(`${jour}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

export default async function ComptePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Params> }) {
  const moi = await exigerCompte("agents");
  if (!peut(moi, "administration.comptes")) notFound();
  const { id } = await params;
  const p = await searchParams;
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const fiche = await ficheCompte(sql, id, jour);
  if (!fiche) notFound();
  const { compte: c, affectations, remplace_par, remplace } = fiche;
  const vue = prm(p, "vue");
  const [choix, suppleants] = await Promise.all([
    vue === "affectation" ? choixAffectation(sql) : null,
    vue === "suppleance" ? suppleantsPossibles(sql, c.id) : null,
  ]);

  const chemin = `/administration/comptes/${c.id}`;
  const nom = [c.prenom, c.nom].filter(Boolean).join(" ");
  const fait = prm(p, "fait");
  const message = fait ? FAITS[fait] : null;
  const kcBrut = prm(p, "kc");
  // Instance sans Keycloak : l'agent se connecte par un lien, il n'y a pas d'identité à tenir.
  const parLien = modeConnexion(configPays(pays)) === "lien";
  const kc = !parLien && kcBrut && kcBrut in KC ? KC[kcBrut as EtatIdentite] : null;
  const keycloak = !!configPays(pays).keycloakAdmin;
  const moiMeme = c.id === moi.id;
  const aTerminer = prm(p, "a");
  const affTerminer = vue === "terminer" ? affectations.find((a) => a.id === aTerminer && a.etat === "en_cours") : undefined;
  const ouvertes = affectations.filter((a) => a.etat !== "terminee");
  const passees = affectations.filter((a) => a.etat === "terminee");

  return (
    <Coquille compte={moi} pays={infos} actif="/administration/comptes" groupe="Administration" titre={nom}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/administration/comptes">Comptes des agents</Link> · {c.courriel}
          </div>
          <h1 className="titre">{nom}</h1>
        </div>
        <div className="ref-g">
          <Link className="v-btn ghost" href={lien(chemin, { vue: "identite" })} scroll={false}>
            <Icone n="reglages" s={18} /> Modifier le nom
          </Link>
        </div>
      </div>
      <div className="chips ref-f mdl-tags">
        {c.actif ? <span className="v-tag t-fait">Actif</span> : <span className="v-tag t-warn">Désactivé</span>}
        <span className="cir-s">
          {c.derniere_connexion_le
            ? `Dernière connexion le ${formatHorodatage(c.derniere_connexion_le, infos.fuseau)}`
            : c.rattache
              ? "Déjà connecté"
              : "Jamais connecté"}
        </span>
        <span className="cir-s">Ouvert le {formatHorodatage(c.cree_le, infos.fuseau)}</span>
      </div>
      {message || kc ? (
        <div className="cpt-m">
          {message ? (
            <p className="frm-ok par-ok" role="status">
              {message}
            </p>
          ) : null}
          {kc ? (
            <p className={kc.ok ? "frm-ok par-ok" : "frm-e par-ok"} role={kc.ok ? "status" : "alert"}>
              {kc.texte}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="rol-p">
        <div className="rol-c">
          <section className="v-card par-s">
            <div className="cpt-t">
              <h2 className="cal-h">Affectations</h2>
              {c.actif ? (
                <Link className="v-btn ghost sm" href={lien(chemin, { vue: "affectation" })} scroll={false}>
                  <Icone n="plus" s={16} /> Ajouter
                </Link>
              ) : null}
            </div>
            <p className="v-help">Ses rôles viennent de ses affectations en cours. Une affectation se termine ; elle ne s&apos;efface pas.</p>
            {ouvertes.length ? (
              <ul className="cir-v">
                {ouvertes.map((a) => (
                  <li key={a.id}>
                    <span>
                      <b>
                        {a.role_libelle}
                        {a.role_actif ? "" : " (rôle retiré)"}
                      </b>
                      <small>
                        {a.direction_libelle ?? "Toute l'agence"} · {a.fin ? `du ${formatDate(a.debut)} au ${formatDate(a.fin)}` : `depuis le ${formatDate(a.debut)}`}
                      </small>
                    </span>
                    <span className="cpt-a">
                      <span className={`v-tag ${ETAT[a.etat][1]}`}>{ETAT[a.etat][0]}</span>
                      {a.etat === "a_venir" ? (
                        <BoutonAction
                          action={terminerAffectationAction}
                          cache={{ compte: c.id, affectation: a.id, fin: "" }}
                          libelle="Annuler"
                          titre={`Annuler l'affectation ${a.role_libelle}`}
                        />
                      ) : (
                        <Link className="v-btn ghost sm" href={lien(chemin, { vue: "terminer", a: a.id })} scroll={false}>
                          Terminer
                        </Link>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="v-help">Aucune affectation en cours : il se connecte, mais ne voit rien d&apos;autre que son accueil.</p>
            )}
            {passees.length ? (
              <details className="cpt-h">
                <summary>Affectations terminées ({passees.length})</summary>
                <ul className="cir-v">
                  {passees.map((a) => (
                    <li key={a.id}>
                      <span>
                        <b>{a.role_libelle}</b>
                        <small>
                          {a.direction_libelle ?? "Toute l'agence"} · du {formatDate(a.debut)} au {formatDate(a.fin)}
                        </small>
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </section>

          <section className="v-card par-s">
            <div className="cpt-t">
              <h2 className="cal-h">Suppléances</h2>
              {c.actif ? (
                <Link className="v-btn ghost sm" href={lien(chemin, { vue: "suppleance" })} scroll={false}>
                  <Icone n="plus" s={16} /> Désigner un suppléant
                </Link>
              ) : null}
            </div>
            <p className="v-help">Pendant son absence, son suppléant exerce ses rôles, en plus des siens ; chaque geste reste signé de son auteur.</p>
            <h3 className="cpt-s">Le remplace</h3>
            {remplace_par.length ? (
              <ul className="cir-v">
                {remplace_par.map((s) => (
                  <li key={s.id}>
                    <span>
                      <Link href={`/administration/comptes/${s.autre_id}`}>
                        <b>{s.autre}</b>
                      </Link>
                      <small>
                        du {formatDate(s.debut)} au {formatDate(s.fin)}
                        {s.motif ? ` · ${s.motif}` : ""}
                      </small>
                    </span>
                    <span className="cpt-a">
                      <span className={`v-tag ${ETAT[s.etat][1]}`}>{ETAT[s.etat][0]}</span>
                      {s.etat !== "terminee" ? (
                        <BoutonAction
                          action={arreterSuppleanceAction}
                          cache={{ compte: c.id, suppleance: s.id }}
                          libelle={s.etat === "a_venir" ? "Annuler" : "Arrêter"}
                          titre={`${s.etat === "a_venir" ? "Annuler" : "Arrêter"} la suppléance de ${s.autre}`}
                        />
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="v-help">Personne en ce moment.</p>
            )}
            {remplace.length ? (
              <>
                <h3 className="cpt-s">Il remplace</h3>
                <ul className="cir-v">
                  {remplace.map((s) => (
                    <li key={s.id}>
                      <span>
                        <Link href={`/administration/comptes/${s.autre_id}`}>
                          <b>{s.autre}</b>
                        </Link>
                        <small>
                          du {formatDate(s.debut)} au {formatDate(s.fin)}
                          {s.motif ? ` · ${s.motif}` : ""}
                        </small>
                      </span>
                      <span className={`v-tag ${ETAT[s.etat][1]}`}>{ETAT[s.etat][0]}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </section>
        </div>

        <div className="rol-c">
          <section className="v-card par-s">
            <h2 className="cal-h">Connexion</h2>
            <dl className="cpt-d">
              <dt>Adresse</dt>
              <dd>{c.courriel}</dd>
              <dt>Mode</dt>
              <dd>Lien magique reçu à cette adresse, sans mot de passe</dd>
              <dt>Identité</dt>
              <dd>
                {parLien
                  ? "Aucune à créer : l'agent demande un lien à son adresse sur la page de connexion"
                  : c.rattache
                    ? "Reliée à SIRI depuis sa première connexion"
                    : keycloak
                      ? "Créée par SIRI à l'ouverture ; reliée à sa première connexion"
                      : "À créer dans Keycloak, à la même adresse"}
              </dd>
            </dl>
            {keycloak && c.actif ? (
              <>
                <p className="v-help">
                  Si l&apos;agent ne reçoit pas de lien, SIRI peut recréer ou réactiver son identité de connexion.
                </p>
                <BoutonAction action={synchroniserIdentiteAction} cache={{ compte: c.id }} libelle="Mettre à jour l'identité" />
              </>
            ) : null}
          </section>

          <section className="v-card par-s">
            <h2 className="cal-h">{c.actif ? "Désactiver le compte" : "Réactiver le compte"}</h2>
            {c.actif ? (
              moiMeme ? (
                <p className="v-help">Vous ne pouvez pas désactiver votre propre compte : demandez-le à un autre administrateur.</p>
              ) : (
                <>
                  <p className="v-help">
                    Départ, fin de contrat : SIRI le refuse dès sa prochaine page
                    {keycloak ? ", son identité de connexion est désactivée et ses sessions sont fermées" : ""}. Rien n&apos;est
                    effacé : ses gestes restent au journal, signés de son nom.
                  </p>
                  <BoutonAction action={desactiverCompteAction} cache={{ compte: c.id }} libelle="Désactiver le compte" classe="v-btn crit sm" />
                </>
              )
            ) : (
              <>
                <p className="v-help">Il retrouve les rôles de ses affectations encore en cours.</p>
                <BoutonAction action={reactiverCompteAction} cache={{ compte: c.id }} libelle="Réactiver le compte" />
              </>
            )}
          </section>
        </div>
      </div>

      {vue === "identite" ? (
        <Tiroir fermer={chemin} kicker={nom} titre="Modifier le nom">
          <EnteteSaisie titre="Modifier le nom" aide="L'adresse ne change pas : elle relie le compte à son identité de connexion." />
          <Formulaire
            action={reglerIdentiteAction}
            envoyer="Enregistrer"
            annuler={chemin}
            cache={{ compte: c.id }}
            valeurs={{ prenom: c.prenom ?? "", nom: c.nom }}
            champs={[
              { nom: "prenom", libelle: "Prénom", max: 200 },
              { nom: "nom", libelle: "Nom", requis: true, max: 200 },
            ]}
          />
        </Tiroir>
      ) : null}

      {vue === "affectation" && choix ? (
        <Tiroir fermer={chemin} kicker={nom} titre="Ajouter une affectation">
          <EnteteSaisie titre="Ajouter une affectation" aide="Un rôle dans une direction, à partir d'une date ; sans date de fin, elle dure jusqu'à ce qu'on la termine." />
          <Formulaire
            action={ajouterAffectationAction}
            envoyer="Affecter"
            annuler={chemin}
            cache={{ compte: c.id }}
            valeurs={{ debut: jour }}
            champs={[
              { nom: "role", libelle: "Rôle", type: "choix", options: choix.roles, requis: true },
              { nom: "direction", libelle: "Direction ou service", type: "choix", options: choix.directions, vide: "Aucune (toute l'agence)" },
              { nom: "debut", libelle: "À partir du", type: "date", requis: true },
              { nom: "fin", libelle: "Jusqu'au (inclus)", type: "date", aide: "Facultatif : un intérim, une mission." },
            ]}
          />
        </Tiroir>
      ) : null}

      {affTerminer ? (
        <Tiroir fermer={chemin} kicker={nom} titre="Terminer une affectation">
          <EnteteSaisie
            titre={`Terminer : ${affTerminer.role_libelle}`}
            aide={`${affTerminer.direction_libelle ?? "Toute l'agence"}, depuis le ${formatDate(affTerminer.debut)}.`}
          />
          <Formulaire
            action={terminerAffectationAction}
            envoyer="Terminer l'affectation"
            annuler={chemin}
            cache={{ compte: c.id, affectation: affTerminer.id }}
            valeurs={{ fin: veille(jour) < affTerminer.debut ? affTerminer.debut : veille(jour) }}
            champs={[
              {
                nom: "fin",
                libelle: "Dernier jour",
                type: "date",
                requis: true,
                aide: "Hier : ses droits s'arrêtent tout de suite. Une date à venir : ils s'arrêtent le soir de ce jour.",
              },
            ]}
          />
        </Tiroir>
      ) : null}

      {vue === "suppleance" && suppleants ? (
        <Tiroir fermer={chemin} kicker={nom} titre="Désigner un suppléant">
          <EnteteSaisie titre="Désigner un suppléant" aide={`Pendant ces dates, le suppléant exerce les rôles de ${nom}, en plus des siens.`} />
          <Formulaire
            action={ajouterSuppleanceAction}
            envoyer="Désigner"
            annuler={chemin}
            cache={{ compte: c.id }}
            valeurs={{ debut: jour }}
            champs={[
              { nom: "suppleant", libelle: "Suppléant", type: "choix", options: suppleants.map((x) => ({ code: x.id, libelle: x.nom })), requis: true, large: true },
              { nom: "debut", libelle: "Premier jour d'absence", type: "date", requis: true },
              { nom: "fin", libelle: "Dernier jour d'absence", type: "date", requis: true },
              { nom: "motif", libelle: "Motif", max: 300, large: true, exemple: "Congé annuel, mission à l'étranger…" },
            ]}
          />
        </Tiroir>
      ) : null}
    </Coquille>
  );
}
