import Link from "next/link";
import {
  annulerInvestigationAction,
  designerEnqueteurAction,
  ouvrirInvestigationAction,
  retirerSaisineAction,
  saisirComiteAction,
} from "@/app/actions/vigilance";
import { Icone } from "@/composants/icones";
import { Geste } from "@/composants/inspection/suites";
import { RapportInvestigationLu } from "@/composants/vigilance/rapport-investigation";
import { formatDate } from "@/lib/format";
import { articles } from "@/modules/homologation/commission-regles";
import { slugCas, type NatureCas } from "@/modules/vigilance/cas-regles";
import type { ComiteDuCas } from "@/modules/vigilance/comites";
import { LIBELLES_HYPOTHESE } from "@/modules/vigilance/comites-regles";

// Fiche d'un cas : l'investigation d'une MAPI et l'avis des instances saisies
// (migration 0031). Les gestes viennent de modules/vigilance/comites.ts, les
// droits de lib/autorisation.ts (via comiteDuCas).

const STATUT_SEANCE: Record<string, string> = {
  preparation: "en préparation",
  convoquee: "convoquée",
  ouverte: "ouverte",
};

export function ComiteCas({
  k,
  numero,
  nature,
  delaiInvestigation,
  jour,
  quand,
}: {
  k: ComiteDuCas;
  numero: string;
  nature: NatureCas;
  delaiInvestigation: number;
  jour: string;
  quand: (d: Date) => string;
}) {
  const cache = { cas: numero };
  const inv = k.etat.investigation;
  const rendues = k.etat.investigations.filter((x) => x.rendueLe);
  const annulees = k.etat.investigations.filter((x) => x.annuleeLe);
  const montrerInvestigation = nature === "mapi" || k.etat.investigations.length > 0;
  const montrerComite = k.droits.saisir || k.etat.saisines.length > 0;
  if (!montrerInvestigation && !montrerComite) return null;
  // « au CTVPS » quand une seule instance peut être saisie ; le titre suit aussi celles déjà saisies.
  const seule = k.instances.length === 1 ? articles(k.instances[0]!) : null;
  const vues = new Map([...k.etat.saisines.map((s) => s.instance), ...k.instances].map((x) => [x.code, x]));
  const titre = vues.size === 1 ? articles([...vues.values()][0]!).de : "de l'instance";

  return (
    <div className="mis-g sgn-s">
      {montrerInvestigation ? (
        <section className="v-card par-s">
          <h2 className="cal-h">Investigation de la MAPI</h2>
          {inv ? (
            <div className="vig-st">
              <span className={`v-tag ${inv.rendreAvant < jour ? "t-alerte" : "t-warn"}`}>À rendre avant le {formatDate(inv.rendreAvant)}</span>
              <dl className="defs">
                <dt>Enquêteur</dt>
                <dd>{inv.enqueteur}</dd>
                <dt>Ouverte</dt>
                <dd>
                  {quand(inv.ouverteLe)}
                  {inv.ouvertePar ? `, par ${inv.ouvertePar}` : ""}
                </dd>
              </dl>
              {inv.consignes ? <div className="vig-motif">{inv.consignes}</div> : null}
              {k.droits.rendre ? (
                <Link className="v-btn sm" href={`/vigilance/cas/${slugCas(numero)}/investigation`}>
                  <Icone n="fichier" s={15} w={2} />
                  Rédiger le rapport
                </Link>
              ) : null}
              {k.droits.conduire ? (
                <div className="sgn-g">
                  {k.enqueteurs.filter((x) => x.id !== inv.enqueteurId).length ? (
                    <Geste
                      action={designerEnqueteurAction}
                      cache={cache}
                      resume="Confier à un autre enquêteur…"
                      champs={[
                        {
                          t: "choix",
                          nom: "enqueteur",
                          libelle: "Enquêteur",
                          requis: true,
                          options: k.enqueteurs.filter((x) => x.id !== inv.enqueteurId).map((x) => ({ code: x.id, libelle: x.nom })),
                        },
                      ]}
                      bouton="Confier"
                    />
                  ) : null}
                  <Geste
                    action={annulerInvestigationAction}
                    cache={cache}
                    resume="Annuler l'investigation…"
                    aide="L'enquêteur est prévenu ; le motif reste à l'historique du cas."
                    champs={[{ t: "texte", nom: "motif", libelle: "Motif", requis: true, lignes: 2, max: 500 }]}
                    bouton="Annuler l'investigation"
                  />
                </div>
              ) : null}
            </div>
          ) : k.droits.ouvrir ? (
            <Geste
              action={ouvrirInvestigationAction}
              cache={cache}
              resume={rendues.length ? "Ouvrir une nouvelle investigation…" : undefined}
              aide={`L'enquêteur est prévenu ; le rapport est attendu sous ${delaiInvestigation} jour${delaiInvestigation > 1 ? "s" : ""} (réglages de la vigilance). Un dépassement est signalé à l'évaluateur et au tri.`}
              champs={[
                { t: "choix", nom: "enqueteur", libelle: "Enquêteur", requis: true, options: k.enqueteurs.map((x) => ({ code: x.id, libelle: x.nom })) },
                { t: "texte", nom: "consignes", libelle: "Consignes (facultatif)", lignes: 2, max: 2000 },
              ]}
              bouton="Ouvrir l'investigation"
            />
          ) : !rendues.length ? (
            <p className="v-help">Aucune investigation. Elle s&apos;ouvre sur une MAPI valide, en cours d&apos;évaluation.</p>
          ) : null}
          {rendues.map((x) => (
            <article key={x.id} className="vig-inv-r">
              <div className="v-kicker">
                Rapport rendu le {quand(x.rendueLe!)}
                {x.renduePar ? ` par ${x.renduePar}` : ""}
              </div>
              <b className="dec-v">{LIBELLES_HYPOTHESE[x.rapport!.hypothese]}</b>
              <details className="vig-plus">
                <summary>Lire le rapport</summary>
                <RapportInvestigationLu r={x.rapport!} />
              </details>
            </article>
          ))}
          {annulees.length ? (
            <p className="v-help">
              {annulees.length} investigation{annulees.length > 1 ? "s annulées" : " annulée"} (motifs à l&apos;historique).
            </p>
          ) : null}
        </section>
      ) : null}

      {montrerComite ? (
        <section className="v-card par-s">
          <h2 className="cal-h">Avis {titre}</h2>
          {k.etat.saisines.map((s) => (
            <article key={s.id} className={`vig-sai${s.retireeLe ? " vig-old" : ""}`}>
              <div className="v-kicker">
                {s.instance.sigle} · saisi le {quand(s.saisiLe)}
                {s.saisiPar ? ` par ${s.saisiPar}` : ""}
              </div>
              <p className="vig-q">{s.question}</p>
              {s.avis ? (
                <div className="boite dec fait">
                  <div className="v-kicker">Avis de la séance du {formatDate(s.avis.date)}</div>
                  <b className="dec-v">{s.avis.libelle}</b>
                  <p className="dec-c">{s.avis.conclusion}</p>
                  {s.avis.recommandation ? (
                    <p>
                      <span className="v-help">Recommandation : </span>
                      {s.avis.recommandation}
                    </p>
                  ) : null}
                </div>
              ) : s.retireeLe ? (
                <p className="v-help">
                  Saisine retirée le {quand(s.retireeLe)}
                  {s.motifRetrait ? ` : ${s.motifRetrait}` : ""}.
                </p>
              ) : s.inscription ? (
                <div className="vig-st">
                  <span className="v-tag t-cours">
                    Inscrit à la séance du {formatDate(s.inscription.date)} ({STATUT_SEANCE[s.inscription.statut] ?? s.inscription.statut})
                  </span>
                  <div className="v-help">Rapporteur : {s.inscription.rapporteur ?? "à désigner par le secrétariat"}</div>
                </div>
              ) : (
                <div className="vig-st">
                  <span className="v-tag t-warn">En attente d&apos;inscription à une séance</span>
                  <div className="v-help">Le secrétariat de l&apos;instance est prévenu.</div>
                </div>
              )}
              {!s.avis && !s.retireeLe && k.droits.retirer ? (
                <Geste
                  action={retirerSaisineAction}
                  cache={cache}
                  resume="Retirer la saisine…"
                  champs={[{ t: "texte", nom: "motif", libelle: "Motif", requis: true, lignes: 2, max: 500 }]}
                  bouton="Retirer la saisine"
                />
              ) : null}
            </article>
          ))}
          {k.droits.saisir ? (
            <Geste
              action={saisirComiteAction}
              cache={k.instances.length === 1 ? { ...cache, instance: k.instances[0]!.code } : cache}
              resume={k.etat.saisines.length ? `Soumettre de nouveau${seule ? ` ${seule.a}` : ""}…` : undefined}
              aide={`Le secrétariat ${seule ? seule.de : "de l'instance"} est prévenu et inscrit le cas à une séance. Les membres lisent une synthèse : produits, lots, effets, âge et sexe, votre évaluation et l'investigation, jamais l'identité du patient ni du déclarant.`}
              champs={[
                ...(k.instances.length > 1
                  ? [{ t: "choix" as const, nom: "instance", libelle: "Instance", requis: true, options: k.instances.map((x) => ({ code: x.code, libelle: `${x.sigle} · ${x.libelle}` })) }]
                  : []),
                { t: "texte", nom: "question", libelle: "Question posée à l'instance", requis: true, lignes: 3, max: 2000 },
              ]}
              bouton={seule ? `Soumettre ${seule.a}` : "Soumettre à l'instance"}
            />
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
