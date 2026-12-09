import Link from "next/link";
import type { CSSProperties } from "react";
import {
  accorderProlongationAction,
  accuserReceptionAction,
  attesterSignatureAction,
  cloturerAction,
  designerEvaluateurAction,
  donnerAvisAction,
  envoyerTransmissionAction,
  preparerClotureAction,
  preparerTransmissionAction,
  relancerAction,
  saisirReponseAction,
  terminerEvaluationAction,
} from "@/app/actions/suites";
import { BoutonAction } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { CLASSE_GRAVITE } from "@/composants/inspection/rapport";
import { FormulaireReponse, Geste, type ChampGeste } from "@/composants/inspection/suites";
import { formatDate, formatHorodatage, pluriel } from "@/lib/format";
import type { FicheRapport } from "@/modules/inspection/rapport";
import type { ActionSuite, FicheSuites } from "@/modules/inspection/suites";
import {
  actionRequise,
  AVIS,
  CANAUX,
  delaisPlan,
  echeanceApres as apres,
  ecartsOuverts,
  etatsEcarts,
  issueEvaluation,
  LIBELLES_AVIS,
  LIBELLES_CANAL,
  LIBELLES_ETAT_ECART,
  LIBELLES_STATUT_PLAN,
  type EtatEcart,
} from "@/modules/inspection/suites-regles";
import { LIBELLES_GRAVITE, type Parametre } from "@/modules/inspection/regles";

// Suites d'un rapport approuvé (maquette : S.PlanActions) : la lettre de
// transmission signée par le directeur général, puis le plan d'actions de
// l'établissement évalué écart par écart, les relances, le délai
// supplémentaire et la clôture. Chaque geste est relu par le serveur.

const CLASSE_ETAT: Record<EtatEcart, string> = {
  sans_reponse: "t-neutre",
  sans_action: "t-neutre",
  proposee: "t-cours",
  validee: "t-fait",
  complement: "t-warn",
  insuffisante: "t-alerte",
};
const CLASSE_STATUT: Record<FicheSuites["statut"], string> = {
  transmission: "t-warn",
  attente: "t-cours",
  evaluation: "t-cours",
  complement: "t-warn",
  accepte: "t-fait",
  cloture: "t-fait",
};
const ETATS_DOCUMENT: Record<string, string> = { en_preparation: "en préparation", pret: "prêt", echec: "échec de production", annule: "annulé" };
const canaux = CANAUX.map((c) => ({ code: c, libelle: LIBELLES_CANAL[c] }));

export type DroitsSuites = {
  conduire: boolean;
  saisir: boolean;
  evaluer: boolean;
  signer: boolean;
  directeur: boolean;
};

export function SuitesRapport({
  r,
  fs,
  p,
  equipe,
  cache,
  jour,
  fuseau,
  categorie,
  suivi,
  droits,
}: {
  r: FicheRapport;
  fs: FicheSuites | null;
  p: Parametre;
  equipe: { id: string; nom: string }[];
  cache: Record<string, string>;
  jour: string;
  fuseau: string;
  categorie: string;
  suivi: { requis: boolean; le: string };
  droits: DroitsSuites;
}) {
  if (!fs) {
    if (r.statut !== "approuve") return null;
    return (
      <section className="sec sui" id="suites">
        <div className="v-card boite vide-c">
          <Icone n="courriel" s={22} />
          <div>
            <b>Rapport approuvé : lettre de transmission à préparer</b>
            <div className="v-help">
              SIRI prépare la lettre de transmission, à signer par le directeur général, et y joint le rapport en PDF. Le plan d&apos;actions s&apos;ouvre avec elle ; l&apos;inspecteur principal en est
              l&apos;évaluateur, sauf désignation d&apos;un autre membre de l&apos;équipe.
            </div>
          </div>
          {droits.conduire ? <BoutonAction action={preparerTransmissionAction} cache={cache} libelle="Préparer la lettre de transmission" classe="v-btn sm" /> : null}
        </div>
      </section>
    );
  }

  const plan = p.plan;
  const actions = fs.reponses.flatMap((x) => x.actions);
  const etats = etatsEcarts(
    plan,
    r.ecarts,
    actions.map((a) => ({ ecartId: a.ecartId, reponse: a.reponse, avis: a.avis })),
  );
  const ouverts = new Set(ecartsOuverts(etats));
  const enCours = fs.reponses.find((x) => !x.evaluee) ?? null;
  const transmission = fs.courriers.find((l) => l.nature === "transmission")!;
  const cloture = fs.courriers.find((l) => l.nature === "cloture") ?? null;
  const attend = fs.statut === "attente" || fs.statut === "complement";
  const echu = attend && fs.echeance !== null && fs.echeance < jour;
  const fige = fs.statut === "cloture" || cloture !== null;
  const derniere = (ecartId: string) => actions.filter((a) => a.ecartId === ecartId).sort((a, b) => b.reponse - a.reponse)[0];
  const sansAvis = enCours ? enCours.actions.filter((a) => !a.avis).map((a) => r.ecarts.find((x) => x.id === a.ecartId)?.code ?? "?") : [];
  const issuePrevue = enCours && !sansAvis.length ? issueEvaluation(etats) : null;
  const pas = [
    { t: "Plan reçu", f: fs.reponses.length > 0 },
    { t: "Évaluation écart par écart", f: fs.statut === "accepte" || fs.issue !== null || cloture !== null },
    { t: "Lettre de clôture (DG)", f: Boolean(cloture?.signee) },
    { t: "Clôture", f: fs.statut === "cloture" },
  ];
  const courant = fs.statut === "transmission" ? -1 : pas.findIndex((x) => !x.f);
  const dernierCourrier = fs.courriers
    .filter((l) => l.nature !== "cloture")
    .map((l) => l.recu?.le ?? l.envoi?.le ?? "")
    .reduce((a, b) => (a > b ? a : b), "");
  const echeanceEvaluation = enCours ? apres(enCours.recueLe, plan.evaluation_jours) : null;
  const delais = delaisPlan(plan, categorie);

  return (
    <section className="sec sui" id="suites">
      <div className="sec-h">
        <div>
          <div className="v-kicker">Suites du rapport</div>
          <h2>Plan d&apos;actions</h2>
        </div>
        <span className={`v-tag ${CLASSE_STATUT[fs.statut]}`}>{LIBELLES_STATUT_PLAN[fs.statut]}</span>
      </div>

      <div className="pa-n">
        {transmission.recu ? (
          <span>
            <Icone n="depot" s={14} />
            Lettre reçue le {formatDate(transmission.recu.le)} · réponse sous {delais.reponse} jours
          </span>
        ) : (
          <span>
            <Icone n="horloge" s={14} />
            Le délai de réponse ({delais.reponse} jours) court à la réception de la lettre de transmission
          </span>
        )}
        {fs.echeance && attend ? (
          <span className={echu ? "ko" : undefined}>
            <Icone n={echu ? "alerte" : "horloge"} s={14} />
            {fs.statut === "complement" ? "Complément" : "Réponse"} attendu{fs.statut === "complement" ? "" : "e"} d&apos;ici le {formatDate(fs.echeance)}
            {echu ? " : échéance dépassée" : ""}
          </span>
        ) : null}
        {echeanceEvaluation && fs.statut === "evaluation" ? (
          <span>
            <Icone n="horloge" s={14} />
            Évaluation attendue d&apos;ici le {formatDate(echeanceEvaluation)}
          </span>
        ) : null}
        <span>
          <Icone n="utilisateur" s={14} />
          Évaluation confiée à {fs.evaluateur.nom}
        </span>
        {fs.relances ? (
          <span>
            <Icone n="courriel" s={14} />
            {pluriel(fs.relances, "relance")}
          </span>
        ) : null}
        {fs.prolongation ? (
          <span>
            <Icone n="horloge" s={14} />
            Délai supplémentaire de {pluriel(fs.prolongation.jours, "jour")} accordé
          </span>
        ) : null}
      </div>

      <ol className="pa-p">
        {pas.map((x, i) => (
          <li key={x.t} className={x.f ? "f" : i === courant ? "c" : ""}>
            <i>{x.f ? <Icone n="check" s={12} w={3} /> : i + 1}</i>
            <span>{x.t}</span>
          </li>
        ))}
      </ol>

      <div className="v-card boite sui-l">
        <div className="v-kicker">Lettres</div>
        <ul className="sui-ll">
          {fs.courriers.map((l) => {
            const pret = l.document.etat === "pret";
            return (
              <li key={l.id}>
                <div className="sui-lh">
                  <Icone n="fichier" s={16} />
                  <span>
                    <b>{l.titre}</b>
                    <small className="v-help">
                      {pret ? (
                        <a href={`/api/documents/${l.document.id}`} target="_blank" rel="noreferrer">
                          {l.document.numero}
                        </a>
                      ) : (
                        `${l.document.numero} · ${ETATS_DOCUMENT[l.document.etat] ?? l.document.etat}`
                      )}
                      {l.pieceJointe ? (
                        <>
                          {" "}
                          · rapport joint :{" "}
                          {l.pieceJointe.etat === "pret" ? (
                            <a href={`/api/documents/${l.pieceJointe.id}`} target="_blank" rel="noreferrer">
                              {l.pieceJointe.numero}
                            </a>
                          ) : (
                            `${l.pieceJointe.numero} (${ETATS_DOCUMENT[l.pieceJointe.etat] ?? l.pieceJointe.etat})`
                          )}
                        </>
                      ) : null}
                    </small>
                  </span>
                  <span className="esp" />
                  {l.signatureRequise ? (
                    <span className={`v-tag ${l.signee ? "t-fait" : "t-warn"}`}>{l.signee ? `Signée le ${formatDate(l.signee.le)}` : "À signer par le DG"}</span>
                  ) : null}
                  {l.envoi ? <span className="v-tag t-fait">Envoyée le {formatDate(l.envoi.le)}</span> : null}
                </div>
                <p className="v-help sui-m">
                  Préparée par {l.creePar} le {formatHorodatage(l.creeLe, fuseau)}
                  {l.signee ? ` · signée par ${l.signee.par}` : ""}
                  {l.envoi ? ` · ${LIBELLES_CANAL[l.envoi.canal].toLowerCase()}, inscrit par ${l.envoi.par}` : ""}
                  {l.recu ? ` · reçue le ${formatDate(l.recu.le)}` : ""}
                </p>
                {l.signatureRequise && !l.signee && droits.signer ? (
                  <Geste
                    action={attesterSignatureAction}
                    cache={{ ...cache, courrier: l.id }}
                    resume="J'ai signé cette lettre…"
                    aide="Signature manuscrite : vous attestez l'avoir signée, à cette date. Inscrit au journal, à votre nom."
                    champs={[{ t: "date", nom: "le", libelle: "Signée le", requis: true, max: jour, defaut: jour }]}
                    bouton="Inscrire la signature"
                  />
                ) : null}
                {l.nature === "transmission" && l.signee && !l.envoi && droits.conduire ? (
                  <Geste
                    action={envoyerTransmissionAction}
                    cache={cache}
                    resume="Inscrire l'envoi de la lettre…"
                    aide="Le rapport est alors diffusé à l'établissement. Remise en main propre : indiquez aussi la date de réception, le délai de réponse court dès elle."
                    champs={[
                      { t: "date", nom: "envoye_le", libelle: "Envoyée le", requis: true, min: l.signee.le, max: jour, defaut: jour },
                      { t: "choix", nom: "canal", libelle: "Par", options: canaux, requis: true },
                      { t: "date", nom: "recu_le", libelle: "Reçue le (si connue)", min: l.signee.le, max: jour },
                    ]}
                    bouton="Inscrire l'envoi"
                  />
                ) : null}
                {l.nature === "transmission" && l.envoi && !l.recu && droits.conduire ? (
                  <Geste
                    action={accuserReceptionAction}
                    cache={cache}
                    resume="Inscrire la réception (accusé de réception)…"
                    champs={[{ t: "date", nom: "recu_le", libelle: "Reçue le", requis: true, min: l.envoi.le, max: jour, defaut: jour }]}
                    bouton="Inscrire la réception"
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
        {fs.statut === "transmission" && !transmission.signee ? (
          <p className="v-help">La lettre et le rapport joint se produisent en PDF ; imprimez la lettre pour la signature du directeur général, qui l&apos;inscrit ensuite ici.</p>
        ) : null}
      </div>

      {fs.reponses.length ? (
        <ul className="sui-rep">
          {fs.reponses.map((x) => (
            <li key={x.id}>
              <b>Réponse {x.numero}</b> reçue le {formatDate(x.recueLe)} ({LIBELLES_CANAL[x.canal].toLowerCase()}) · {x.dansLeDelai ? "dans le délai" : "hors délai"} · saisie par {x.saisiePar} ·{" "}
              {x.evaluee
                ? `évaluée le ${formatHorodatage(x.evaluee.le, fuseau).slice(0, 10)} par ${x.evaluee.par} : ${x.evaluee.issue === "acceptee" ? "plan accepté" : "complément demandé"}`
                : "à évaluer"}
            </li>
          ))}
        </ul>
      ) : null}

      {fs.statut !== "transmission" ? (
        <div className="pa-l">
          {r.ecarts.map((e, i) => {
            const etat = etats.get(e.id)!;
            const a = derniere(e.id);
            const anciennes = actions.filter((y) => y.ecartId === e.id && y !== a).sort((u, v) => v.reponse - u.reponse);
            const aEvaluer = Boolean(a && enCours && enCours.actions.some((y) => y.id === a.id) && droits.evaluer && fs.statut === "evaluation");
            return (
              <article key={e.id} className="v-card boite pa" style={{ "--i": i } as CSSProperties} id={`plan-${e.code}`}>
                <div className="pa-e">
                  <div className="ec-h">
                    <span className={`ec-k ${LIBELLES_GRAVITE[e.gravite]}`}>{e.code}</span>
                    <span className={`v-tag ${CLASSE_GRAVITE[e.gravite]}`}>{LIBELLES_GRAVITE[e.gravite]}</span>
                    <span className="v-help">
                      {e.texteLibelle}
                      {e.article ? `, ${e.article}` : ""}
                    </span>
                  </div>
                  <p className="ec-t">{e.constat}</p>
                  {e.photos.length ? (
                    <div className="rp-ph">
                      {e.photos.map((ph, k) => (
                        <a key={ph.id} className="chip" href={`/api/inspection/photos/${ph.id}`} target="_blank" rel="noreferrer">
                          <Icone n="trombone" s={14} /> Photo {k + 1}
                        </a>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div className="pa-a">
                  {a ? (
                    <>
                      <div className="ec-h">
                        <span className="v-kicker">{a.action ? "Action proposée" : "Correction"} · réponse {a.reponse}</span>
                        <span className="esp" />
                        <span className={`v-tag ${CLASSE_ETAT[etat]}`}>{a.avis ? LIBELLES_AVIS[a.avis] : "À évaluer"}</span>
                      </div>
                      <Action a={a} suivi={suivi} plan={plan} />
                      {a.motifAvis ? <blockquote className="motif">{a.motifAvis}</blockquote> : null}
                      {a.avis && a.avisPar ? (
                        <p className="v-help sui-m">
                          Avis de {a.avisPar}
                          {a.avisLe ? `, le ${formatHorodatage(a.avisLe, fuseau)}` : ""}
                        </p>
                      ) : null}
                      {aEvaluer ? <Avis a={a} cache={cache} /> : null}
                      {anciennes.length ? (
                        <details className="ddo-x">
                          <summary>{anciennes.length > 1 ? `${anciennes.length} réponses précédentes` : "Réponse précédente"}</summary>
                          <div className="ddo-f">
                            {anciennes.map((y) => (
                              <div key={y.id} className="sui-anc">
                                <b>
                                  Réponse {y.reponse} · {y.avis ? LIBELLES_AVIS[y.avis] : "sans avis"}
                                </b>
                                <p className="ec-t">{y.action || y.correction}</p>
                                {y.motifAvis ? <blockquote className="motif">{y.motifAvis}</blockquote> : null}
                              </div>
                            ))}
                          </div>
                        </details>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <div className="v-kicker">Action proposée</div>
                      <p className="v-help">{actionRequise(plan, e.gravite) ? "En attente de l'établissement." : "Écart mineur : correction attendue, sans plan d'action."}</p>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <p className="v-help">Les actions proposées par l&apos;établissement s&apos;afficheront ici, écart par écart, une fois la lettre reçue et la réponse saisie.</p>
      )}

      {attend && !fige && droits.saisir ? (
        <details className="v-card boite sui-s" open={false}>
          <summary className="v-btn sm">
            <Icone n="plus" s={16} /> Saisir la réponse de l&apos;établissement
          </summary>
          <p className="v-help">
            Réponse reçue hors plateforme (courrier, courriel, remise en main propre) : une ligne par écart encore ouvert ; un écart laissé vide reste sans réponse. Conservez l&apos;original au
            dossier.
          </p>
          <FormulaireReponse
            action={saisirReponseAction}
            cache={cache}
            ecarts={r.ecarts
              .filter((e) => ouverts.has(e.id) || etats.get(e.id) === "sans_action")
              .map((e) => ({
                id: e.id,
                code: e.code,
                gravite: e.gravite,
                graviteLibelle: LIBELLES_GRAVITE[e.gravite],
                constat: e.constat,
                actionRequise: actionRequise(plan, e.gravite),
                etat: LIBELLES_ETAT_ECART[etats.get(e.id)!],
              }))}
            canaux={canaux}
            jour={jour}
            depuis={dernierCourrier || jour}
            echeance={fs.echeance ? formatDate(fs.echeance) : null}
          />
        </details>
      ) : null}

      <div className="sui-g">
        {fs.statut === "evaluation" && droits.evaluer ? (
          sansAvis.length ? (
            <p className="v-help">
              Évaluation : donnez votre avis sur chaque action ({sansAvis.join(", ")} {sansAvis.length > 1 ? "attendent" : "attend"} le vôtre), puis terminez l&apos;évaluation.
            </p>
          ) : issuePrevue === "acceptee" ? (
            <BoutonAction action={terminerEvaluationAction} cache={cache} libelle="Terminer l'évaluation : plan accepté" classe="v-btn sm" />
          ) : (
            <Geste
              action={terminerEvaluationAction}
              cache={cache}
              resume="Terminer l'évaluation et demander un complément…"
              aide={`Des écarts restent ouverts : SIRI prépare la demande d'information complémentaire (motifs de vos avis) ; l'établissement a ${pluriel(delais.complement, "jour")} pour compléter, à compter de l'envoi.`}
              champs={[
                { t: "date", nom: "envoye_le", libelle: "Envoyée le", requis: true, max: jour, defaut: jour },
                { t: "choix", nom: "canal", libelle: "Par", options: canaux, requis: true },
              ]}
              bouton="Terminer et demander le complément"
            />
          )
        ) : null}
        {attend && !fige && echu && droits.conduire ? (
          <Geste
            action={relancerAction}
            cache={cache}
            resume="Relancer l'établissement…"
            aide={`Échéance dépassée : SIRI prépare la lettre de relance ; nouvelle échéance ${pluriel(plan.relance_jours, "jour")} après son envoi.`}
            champs={[
              { t: "date", nom: "envoye_le", libelle: "Envoyée le", requis: true, min: fs.echeance ? apres(fs.echeance, 1) : undefined, max: jour, defaut: jour },
              { t: "choix", nom: "canal", libelle: "Par", options: canaux, requis: true },
            ]}
            bouton="Inscrire la relance"
          />
        ) : null}
        {attend && !fige && !fs.prolongation && plan.prolongation_max_jours > 0 && droits.conduire ? (
          <Geste
            action={accorderProlongationAction}
            cache={cache}
            resume="Accorder un délai supplémentaire…"
            aide={`À la demande motivée de l'établissement : une fois, ${pluriel(plan.prolongation_max_jours, "jour")} au plus, ajoutés à l'échéance du ${formatDate(fs.echeance)}.`}
            champs={[
              { t: "nombre", nom: "jours", libelle: "Jours accordés", min: 1, max: plan.prolongation_max_jours },
              { t: "texte", nom: "motif", libelle: "Motif de la demande", requis: true },
            ]}
            bouton="Accorder le délai"
          />
        ) : null}
        {!fige && droits.conduire && equipe.length > 1 ? (
          <Geste
            action={designerEvaluateurAction}
            cache={cache}
            resume="Confier l'évaluation à un autre inspecteur…"
            champs={[
              {
                t: "choix",
                nom: "evaluateur",
                libelle: "Évaluateur",
                options: equipe.filter((x) => x.id !== fs.evaluateur.id).map((x) => ({ code: x.id, libelle: x.nom })),
                requis: true,
              },
            ]}
            bouton="Désigner"
          />
        ) : null}
        {!cloture && fs.statut === "accepte" && droits.conduire ? (
          <BoutonAction action={preparerClotureAction} cache={cache} libelle="Préparer la lettre de clôture" classe="v-btn sm" />
        ) : null}
        {!cloture && fs.statut !== "accepte" && fs.statut !== "transmission" && droits.directeur ? (
          <Geste
            action={preparerClotureAction}
            cache={cache}
            resume="Clore sans plan accepté…"
            aide="Décision du directeur de l'inspection : pas de réponse dans les délais, actions insuffisantes… La lettre de clôture le dira ; le plan d'actions ne change plus."
            champs={[{ t: "texte", nom: "motif", libelle: "Motif (obligatoire)", requis: true, lignes: 3 }]}
            bouton="Préparer la lettre de clôture"
          />
        ) : null}
        {cloture && cloture.signee && !cloture.envoi && droits.conduire ? (
          <Geste
            action={cloturerAction}
            cache={suivi.requis ? { ...cache, suivi: "on" } : cache}
            resume="Clôturer l'inspection…"
            ouvert
            aide={
              suivi.requis
                ? `Une action validée a son échéance au-delà du ${formatDate(suivi.le)} : une inspection de suivi est requise ; indiquez à partir de quand la programmer.`
                : "Inscrivez l'envoi de la lettre de clôture signée. Une inspection de suivi peut aussi être prévue."
            }
            champs={[
              { t: "date", nom: "envoye_le", libelle: "Lettre envoyée le", requis: true, min: cloture.signee.le, max: jour, defaut: jour },
              { t: "choix", nom: "canal", libelle: "Par", options: canaux, requis: true },
              { t: "date", nom: "suivi_le", libelle: "Inspection de suivi à partir du", requis: suivi.requis, min: jour, defaut: suivi.le > jour ? suivi.le : jour },
              ...(suivi.requis ? [] : [{ t: "case", nom: "suivi", libelle: "Prévoir une inspection de suivi" } satisfies ChampGeste]),
            ]}
            bouton="Clôturer l'inspection"
          />
        ) : null}
        {cloture && !cloture.signee ? <p className="v-help">La lettre de clôture attend la signature du directeur général.</p> : null}
        {fs.statut === "cloture" ? (
          <p className="v-help">
            Inspection close le {fs.cloture ? formatHorodatage(fs.cloture.le, fuseau).slice(0, 10) : "—"}
            {fs.cloture ? ` par ${fs.cloture.par}` : ""} · {fs.issue === "plan_accepte" ? "plan d'actions accepté" : "sans plan accepté"}
            {fs.suivi ? ` · inspection de suivi à programmer à partir du ${formatDate(fs.suiviLe)}` : " · pas d'inspection de suivi"}.{" "}
            <Link href={`/inspection/decisions?vue=toutes#r-${r.id}`}>Décision et suites</Link>
          </p>
        ) : null}
        {fs.motifSansPlan ? <blockquote className="motif">Clôture sans plan accepté : {fs.motifSansPlan}</blockquote> : null}
      </div>
    </section>
  );
}

/** L'action proposée (ou la correction d'un mineur), ses champs, l'alerte d'inspection de suivi. */
function Action({ a, suivi, plan }: { a: ActionSuite; suivi: { le: string }; plan: Parametre["plan"] }) {
  return (
    <>
      <p className="ec-t">{a.action || a.correction}</p>
      <dl className="defs-l">
        {a.cause ? (
          <>
            <dt>Cause</dt>
            <dd>{a.cause}</dd>
          </>
        ) : null}
        {a.action && a.correction ? (
          <>
            <dt>Correction</dt>
            <dd>{a.correction}</dd>
          </>
        ) : null}
        {a.responsable ? (
          <>
            <dt>Responsable</dt>
            <dd>{a.responsable}</dd>
          </>
        ) : null}
        {a.echeance ? (
          <>
            <dt>Échéance</dt>
            <dd>{formatDate(a.echeance)}</dd>
          </>
        ) : null}
        {a.preuve ? (
          <>
            <dt>Preuve</dt>
            <dd>{a.preuve}</dd>
          </>
        ) : null}
      </dl>
      {a.echeance && a.echeance > suivi.le ? (
        <div>
          <span className="v-tag t-warn">Au-delà de {pluriel(plan.suivi_au_dela_mois, "mois", "mois")} : inspection de suivi</span>
        </div>
      ) : null}
    </>
  );
}

/** L'avis de l'évaluateur : valider d'un geste, ou demander un complément (motivé). */
function Avis({ a, cache }: { a: ActionSuite; cache: Record<string, string> }) {
  const c = { ...cache, action: a.id };
  if (a.avis) {
    return (
      <Geste
        action={donnerAvisAction}
        cache={c}
        resume="Revoir votre avis…"
        champs={[
          { t: "choix", nom: "avis", libelle: "Avis", options: AVIS.map((x) => ({ code: x, libelle: LIBELLES_AVIS[x] })), requis: true, defaut: a.avis },
          { t: "texte", nom: "motif", libelle: "Observations (lues par l'établissement ; obligatoires sauf pour une action validée)", defaut: a.motifAvis ?? "" },
        ]}
        bouton="Enregistrer l'avis"
      />
    );
  }
  return (
    <div className="ses-a">
      <BoutonAction action={donnerAvisAction} cache={{ ...c, avis: "validee" }} libelle="Valider" classe="v-btn sm" />
      <Geste
        action={donnerAvisAction}
        cache={c}
        resume="Demander un complément…"
        champs={[
          {
            t: "choix",
            nom: "avis",
            libelle: "Avis",
            options: (["complement", "insuffisante"] as const).map((x) => ({ code: x, libelle: LIBELLES_AVIS[x] })),
            requis: true,
            defaut: "complement",
          },
          { t: "texte", nom: "motif", libelle: "Ce qu'il faut préciser ou reprendre (lu par l'établissement)", requis: true, lignes: 3 },
        ]}
        bouton="Enregistrer l'avis"
      />
    </div>
  );
}
