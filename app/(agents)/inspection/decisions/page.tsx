import Link from "next/link";
import type { CSSProperties } from "react";
import { notFound } from "next/navigation";
import {
  classerAction,
  controlerSuiteAction,
  deciderSuiviAction,
  evaluerAlerteAction,
  leverMesureAction,
  maintenirMesureAction,
  notifierDecisionAction,
  notifierMaintienAction,
  preparerCertificatAction,
  preparerDecisionAction,
  produireProcesVerbalAction,
  retirerDecisionAction,
  signerDecisionAction,
  transmettreSuiteAction,
} from "@/app/actions/decisions";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { FormulaireDecision } from "@/composants/inspection/decisions";
import { Geste } from "@/composants/inspection/suites";
import {
  exigerCompte,
  peut,
  peutDeciderSuites,
  peutEvaluerAlerte,
  peutLeverMesure,
  peutMaintenirMesure,
  peutSignerDecisionInspection,
  peutVoirInspection,
  peutVoirSuitesPenales,
} from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, formatHorodatage, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { inspectionsCloses, piecesPossibles, type DecisionLue, type DocumentLu, type InspectionClose, type SuiteLue } from "@/modules/inspection/decisions";
import { LIBELLES_NATURE_DECISION, LIBELLES_RESULTAT, LIBELLES_STATUT_DECISION, RESULTATS_CONTROLE, suiteEnClair } from "@/modules/inspection/decisions-regles";
import { actionsImmediates, type AlerteVue, type MesureVue } from "@/modules/inspection/mesures";
import { LIBELLES_ALERTE, LIBELLES_MESURE, LIBELLES_ROLE_PV } from "@/modules/inspection/mesures-regles";
import { CANAUX, LIBELLES_CANAL } from "@/modules/inspection/suites-regles";

// Décisions et suites (maquette : ins-suites, IP-POS-0010) : chaque
// inspection close, ce qu'appelle sa conclusion, et le geste qui suit —
// certificat de conformité, inspection de suivi, décision du directeur
// général avec ses suites, ou classement. Le directeur général signe ici ou
// depuis son parapheur ; la notification fait courir les contrôles. En tête,
// les alertes de risque immédiat données sur site ; en pied, les mesures
// conservatoires, maintenues ou levées par une décision datée.

export const metadata = { title: "Décisions et suites · SIRI" };

const FAITS: Record<string, string> = {
  certificat: "Certificat de conformité préparé : le PDF est en cours de production ; il attend la signature du directeur général.",
  decision: "Décision proposée au directeur général : le PDF est en cours de production.",
  suivi: "Inspection de suivi décidée : elle apparaît dans « À programmer ».",
  classement: "Inspection classée sans suite, inscrit au journal.",
  signee: "Signature inscrite au journal.",
  notifiee: "Notification inscrite : les échéances de contrôle des suites courent.",
  retiree: "Décision retirée, avec votre motif ; son document est annulé.",
  transmise: "Transmission inscrite : la lettre de saisine est en cours de production.",
  executee: "Contrôle inscrit : mise en œuvre constatée.",
  non_executee: "Contrôle inscrit : la suite n'est pas mise en œuvre. Une nouvelle décision peut suivre.",
  alerte_evaluee: "Évaluation inscrite : le directeur général en est informé.",
  mesure_maintenue: "Maintien de la mesure inscrit au journal : notifiez-le à l'établissement.",
  maintien_notifie: "Notification du maintien inscrite.",
  mesure_levee: "Levée de la mesure inscrite, avec sa notification à l'établissement.",
  pv_produit: "Procès-verbal en cours de production : le PDF rejoint le dossier de la mission.",
};

const CLASSE_CONCLUSION = { fait: "t-fait", warn: "t-warn", crit: "t-alerte" } as const;
const CLASSE_STATUT: Record<DecisionLue["statut"], string> = { preparee: "t-warn", signee: "t-cours", notifiee: "t-fait", decidee: "t-fait", retiree: "t-neutre" };
const ETATS_DOCUMENT: Record<string, string> = { en_preparation: "en préparation", pret: "prêt", echec: "échec de production", annule: "annulé" };
const canaux = CANAUX.map((c) => ({ code: c, libelle: LIBELLES_CANAL[c] }));
const resultats = RESULTATS_CONTROLE.map((r) => ({ code: r, libelle: LIBELLES_RESULTAT[r] }));

const VUES = { a_traiter: "À traiter", toutes: "Toutes" } as const;
type Vue = keyof typeof VUES;

/** Ce qui attend encore un geste : décision à prendre, à signer, à notifier ; suite à transmettre ou à contrôler. */
function aTraiter(x: InspectionClose): boolean {
  const d = x.decision;
  if (!d) return true;
  if (d.statut === "preparee" || d.statut === "signee") return true;
  return d.suites.some((s) => (s.destinataire && !s.transmission) || !s.controle);
}

export default async function Decisions({ searchParams }: { searchParams: Promise<{ vue?: string; fait?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutVoirInspection(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const q = await searchParams;
  const vue: Vue = q.vue === "toutes" ? "toutes" : "a_traiter";
  const [toutes, immediates] = await Promise.all([inspectionsCloses(sql, compte, jour), actionsImmediates(sql, compte, infos.fuseau)]);
  const liste = vue === "toutes" ? toutes : toutes.filter(aTraiter);
  const alertes = vue === "toutes" ? immediates.alertes : immediates.alertes.filter((a) => !a.evaluee);
  const mesures = vue === "toutes" ? immediates.mesures : immediates.mesures.filter((m) => !m.levee);
  const droits = {
    decider: peutDeciderSuites(compte),
    signer: peutSignerDecisionInspection(compte),
    penal: peutVoirSuitesPenales(compte),
    programmer: peut(compte, "inspection.programmer"),
  };
  const droitsMesures = { evaluer: peutEvaluerAlerte(compte), maintenir: peutMaintenirMesure(compte), lever: peutLeverMesure(compte) };
  const enAttente = toutes.filter(aTraiter).length + immediates.alertes.filter((a) => !a.evaluee).length + immediates.mesures.filter((m) => !m.levee).length;
  // Les pièces à communiquer ne se lisent que là où une transmission reste à faire.
  const aTransmettre = liste.filter((x) => x.decision && (x.decision.statut === "signee" || x.decision.statut === "notifiee") && x.decision.suites.some((s) => s.destinataire && !s.transmission && !s.restreinte));
  const pieces = new Map(droits.decider ? await Promise.all(aTransmettre.map(async (x) => [x.rapportId, await piecesPossibles(sql, x.rapportId)] as const)) : []);
  const compte_ = (f: (x: InspectionClose) => boolean) => toutes.filter(f).length;
  const resume = [
    { n: immediates.alertes.filter((a) => !a.evaluee).length, t: "alerte à évaluer", p: "alertes à évaluer" },
    { n: compte_((x) => !x.decision), t: "inspection à décider", p: "inspections à décider" },
    { n: compte_((x) => x.decision?.statut === "preparee"), t: "décision au parapheur", p: "décisions au parapheur" },
    { n: compte_((x) => x.decision?.statut === "signee"), t: "décision à notifier", p: "décisions à notifier" },
    { n: toutes.flatMap((x) => x.decision?.suites ?? []).filter((s) => !s.controle && s.echeanceControle !== null && s.echeanceControle <= jour).length, t: "contrôle échu", p: "contrôles échus" },
    { n: immediates.mesures.filter((m) => !m.levee).length, t: "mesure conservatoire en vigueur", p: "mesures conservatoires en vigueur" },
  ].filter((x) => x.n);

  return (
    <Coquille compte={compte} pays={infos} actif="/inspection/decisions" groupe="Inspection" titre="Décisions et suites">
      <div className="ent-p">
        <div>
          <div className="v-kicker">IP-POS-0010 · de la conclusion à la décision</div>
          <h1 className="titre">Décisions et suites</h1>
          <p className="v-help">
            {resume.length ? resume.map((x) => pluriel(x.n, x.t, x.p)).join(" · ") : "Rien n'attend de geste"}. La conclusion n&apos;est pas reprise ici : elle est propagée du rapport approuvé.
          </p>
        </div>
      </div>
      {q.fait && FAITS[q.fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[q.fait]}
        </p>
      ) : null}

      <nav className="chips" aria-label="Vue">
        {(Object.keys(VUES) as Vue[]).map((v) => (
          <Link key={v} className="chip" aria-pressed={v === vue} href={v === "a_traiter" ? "/inspection/decisions" : `/inspection/decisions?vue=${v}`}>
            {VUES[v]}
            {v === "a_traiter" ? ` · ${enAttente}` : ` · ${toutes.length + immediates.alertes.length + immediates.mesures.length}`}
          </Link>
        ))}
      </nav>

      {alertes.length ? (
        <section className="sec">
          <div className="sec-h">
            <div>
              <div className="v-kicker">Données sur site, à évaluer par la direction</div>
              <h2>Alertes de risque immédiat</h2>
            </div>
          </div>
          {alertes.map((a) => (
            <Alerte key={a.id} a={a} fuseau={infos.fuseau} peutEvaluer={droitsMesures.evaluer} />
          ))}
        </section>
      ) : null}

      {liste.length ? (
        <div className="su-g">
          {liste.map((x, i) => (
            <Conclue key={x.rapportId} x={x} i={i} jour={jour} fuseau={infos.fuseau} droits={droits} pieces={pieces.get(x.rapportId) ?? []} />
          ))}
        </div>
      ) : (
        <div className="v-card boite vide-c">
          <Icone n="check" s={22} />
          <div>
            <b>{vue === "a_traiter" ? "Aucune inspection n'attend de décision" : "Aucune inspection close"}</b>
            <div className="v-help">Une inspection arrive ici quand son plan d&apos;actions est clos : la conclusion du rapport dit ce qui suit.</div>
          </div>
        </div>
      )}

      {mesures.length ? (
        <section className="sec">
          <div className="sec-h">
            <div>
              <div className="v-kicker">Une mesure se lève par une décision datée</div>
              <h2>Mesures conservatoires</h2>
            </div>
          </div>
          {mesures.map((m) => (
            <Mesure key={m.id} m={m} jour={jour} fuseau={infos.fuseau} droits={droitsMesures} />
          ))}
        </section>
      ) : null}
    </Coquille>
  );
}

type Droits = { decider: boolean; signer: boolean; penal: boolean; programmer: boolean };

function Conclue({
  x,
  i,
  jour,
  fuseau,
  droits,
  pieces,
}: {
  x: InspectionClose;
  i: number;
  jour: string;
  fuseau: string;
  droits: Droits;
  pieces: { id: string; numero: string; titre: string }[];
}) {
  const cache = { rapport: x.rapportId };
  const d = x.decision;
  return (
    <article className="v-card boite su" id={`r-${x.rapportId}`} style={{ "--i": Math.min(i, 12) } as CSSProperties}>
      <div className="su-h">
        <div>
          <b>{x.etablissement.nom}</b>
          <div className="v-help">
            <Link href={`/inspection/missions/${x.mission.slug}/rapport?e=${x.etablissement.id}`}>{x.mission.reference}</Link> · {x.etablissement.categorie}
            {x.etablissement.commune ? ` · ${x.etablissement.commune}` : ""} · close le {formatHorodatage(x.closeLe, fuseau).slice(0, 10)}
          </div>
        </div>
        <span className={`v-tag ${CLASSE_CONCLUSION[x.conclusion.niveau]}`}>{x.conclusion.libelle}</span>
      </div>

      {d ? (
        <Decision x={x} d={d} cache={cache} jour={jour} fuseau={fuseau} droits={droits} pieces={pieces} />
      ) : x.attendue === "certificat" ? (
        <>
          <p className="v-help">Certificat de conformité, valable {pluriel(x.certificatMois, "mois", "mois")} à compter de la signature du directeur général.</p>
          {droits.decider ? (
            <Geste
              action={preparerCertificatAction}
              cache={cache}
              resume="Préparer le certificat…"
              aide="SIRI produit le certificat en PDF ; il part au parapheur du directeur général."
              champs={[{ t: "texte", nom: "perimetre", libelle: "Activités couvertes (facultatif)", lignes: 2, max: 1000, indication: "Par défaut : les activités inspectées." }]}
              bouton="Préparer le certificat"
            />
          ) : (
            <Attente />
          )}
        </>
      ) : x.attendue === "suivi" ? (
        <>
          <p className="v-help">
            Inspection de suivi des actions correctives{x.planSuivi ? ", prévue à la clôture du plan d'actions" : ""}, proposée à partir du {formatDate(x.suiviPropose)}.
          </p>
          {droits.decider ? (
            <Geste
              action={deciderSuiviAction}
              cache={cache}
              resume="Décider l'inspection de suivi…"
              aide="Pas de signature : la décision est inscrite au journal et l'établissement entre dans « À programmer » à cette date."
              champs={[{ t: "date", nom: "suivi_le", libelle: "À programmer à partir du", requis: true, min: jour, defaut: x.suiviPropose > jour ? x.suiviPropose : jour }]}
              bouton="Décider le suivi"
            />
          ) : (
            <Attente />
          )}
        </>
      ) : x.attendue === "decision" ? (
        droits.decider ? (
          <FormulaireDecision action={preparerDecisionAction} cache={cache} catalogue={x.catalogue} incompatibles={x.incompatibles} penal={droits.penal} />
        ) : (
          <>
            <p className="v-help">Décision du directeur général : suites administratives, pénales ou disciplinaires.</p>
            <Attente />
          </>
        )
      ) : (
        <>
          <p className="v-help">La conclusion n&apos;appelle aucune suite.</p>
          {droits.decider ? (
            <Geste
              action={classerAction}
              cache={cache}
              resume="Classer sans suite…"
              champs={[{ t: "texte", nom: "motif", libelle: "Motif (obligatoire)", requis: true, lignes: 2 }]}
              bouton="Classer"
            />
          ) : (
            <Attente />
          )}
        </>
      )}

      {x.retirees.map((r) => (
        <p key={r.id} className="v-help sui-m">
          {LIBELLES_NATURE_DECISION[r.nature]} retiré{r.nature === "decision" ? "e" : ""} le {r.retrait ? formatHorodatage(r.retrait.le, fuseau).slice(0, 10) : "—"}
          {r.retrait ? ` par ${r.retrait.par} : ${r.retrait.motif}` : ""}
        </p>
      ))}
    </article>
  );
}

const Attente = () => <p className="v-help">À décider par le directeur de l&apos;inspection.</p>;

function LienDocument({ doc }: { doc: DocumentLu }) {
  if (doc.annule) return <>{doc.numero} · annulé</>;
  return doc.etat === "pret" ? (
    <a href={`/api/documents/${doc.id}`} target="_blank" rel="noreferrer">
      {doc.numero}
    </a>
  ) : (
    <>
      {doc.numero} · {ETATS_DOCUMENT[doc.etat] ?? doc.etat}
    </>
  );
}

function Decision({
  x,
  d,
  cache,
  jour,
  fuseau,
  droits,
  pieces,
}: {
  x: InspectionClose;
  d: DecisionLue;
  cache: Record<string, string>;
  jour: string;
  fuseau: string;
  droits: Droits;
  pieces: { id: string; numero: string; titre: string }[];
}) {
  const c = { ...cache, decision: d.id };
  const fini = d.statut === "notifiee" || d.statut === "decidee";
  return (
    <>
      <p className={fini ? "su-f" : "su-f su-a"}>
        <Icone n={fini ? "check" : "horloge"} s={14} />
        <span>
          {LIBELLES_NATURE_DECISION[d.nature]}
          <small className="v-help">
            {LIBELLES_STATUT_DECISION[d.statut]} · {d.nature === "suivi" || d.nature === "classement" ? "décidé" : "préparé"}
            {d.nature === "decision" || d.nature === "suivi" ? "e" : ""} par {d.creePar} le {formatHorodatage(d.creeLe, fuseau).slice(0, 10)}
          </small>
        </span>
      </p>
      {d.document ? (
        <div className="sui-lh">
          <Icone n="fichier" s={16} />
          <span>
            <small className="v-help">
              <LienDocument doc={d.document} />
              {d.signee ? ` · signé${d.nature === "decision" ? "e" : ""} le ${formatDate(d.signee.le)} par ${d.signee.par}` : ""}
              {d.notifiee ? ` · notifié${d.nature === "decision" ? "e" : ""} le ${formatDate(d.notifiee.le)} (${LIBELLES_CANAL[d.notifiee.canal].toLowerCase()})` : ""}
            </small>
          </span>
          <span className="esp" />
          <span className={`v-tag ${CLASSE_STATUT[d.statut]}`}>{d.statut === "preparee" ? "À signer par le DG" : LIBELLES_STATUT_DECISION[d.statut]}</span>
        </div>
      ) : null}
      {d.validite ? (
        <p className="v-help">
          Valable du {formatDate(d.validite.du)} au {formatDate(d.validite.au)}
          {d.perimetre ? ` · ${d.perimetre}` : ""}
        </p>
      ) : d.perimetre ? (
        <p className="v-help">{d.perimetre}</p>
      ) : null}
      {d.nature === "suivi" && d.suiviLe ? (
        x.suiviProgramme ? (
          <p className="v-help">
            Inspection de suivi programmée : {x.suiviProgramme.reference}, à partir du {formatDate(x.suiviProgramme.debut)}.
          </p>
        ) : (
          <div className="sui-g">
            <p className="v-help">À programmer à partir du {formatDate(d.suiviLe)}.</p>
            {droits.programmer ? (
              <Link className="v-btn sm" href={`/inspection/missions/programmer?etablissement=${x.etablissement.id}&type=SUIVI`}>
                Programmer le suivi
              </Link>
            ) : null}
          </div>
        )
      ) : null}
      {d.nature === "classement" || d.nature === "decision" ? <blockquote className="motif">{d.motivation}</blockquote> : null}

      {d.suites.length ? (
        <ul className="sui-ll">
          {d.suites.map((s) => (
            <Suite key={s.id} s={s} d={d} cache={cache} jour={jour} droits={droits} pieces={pieces} />
          ))}
        </ul>
      ) : null}

      {d.statut === "preparee" && droits.signer ? (
        <Geste
          action={signerDecisionAction}
          cache={c}
          resume={d.nature === "certificat" ? "J'ai signé ce certificat…" : "J'ai signé cette décision…"}
          aide="Signature manuscrite : vous attestez l'avoir signé à cette date. Inscrit au journal, à votre nom."
          champs={[{ t: "date", nom: "le", libelle: "Signé le", requis: true, max: jour, defaut: jour }]}
          bouton="Inscrire la signature"
        />
      ) : null}
      {d.statut === "preparee" && !droits.signer ? <p className="v-help">Au parapheur du directeur général.</p> : null}
      {d.statut === "signee" && droits.decider ? (
        <Geste
          action={notifierDecisionAction}
          cache={c}
          resume="Inscrire la notification à l'établissement…"
          aide={d.suites.length ? "Les échéances de contrôle des suites courent à partir de cette date." : undefined}
          champs={[
            { t: "date", nom: "le", libelle: "Notifiée le", requis: true, min: d.signee?.le, max: jour, defaut: jour },
            { t: "choix", nom: "canal", libelle: "Par", options: canaux, requis: true },
          ]}
          bouton="Inscrire la notification"
        />
      ) : null}
      {d.statut === "preparee" && droits.decider ? (
        <Geste
          action={retirerDecisionAction}
          cache={c}
          resume="Retirer avant signature…"
          aide="Le document est annulé ; la décision reste au journal avec votre motif. Une nouvelle décision peut ensuite être préparée."
          champs={[{ t: "texte", nom: "motif", libelle: "Motif (obligatoire)", requis: true, lignes: 2 }]}
          bouton="Retirer"
        />
      ) : null}
    </>
  );
}

function Suite({
  s,
  d,
  cache,
  jour,
  droits,
  pieces,
}: {
  s: SuiteLue;
  d: DecisionLue;
  cache: Record<string, string>;
  jour: string;
  droits: Droits;
  pieces: { id: string; numero: string; titre: string }[];
}) {
  const c = { ...cache, suite: s.id };
  const echu = !s.controle && s.echeanceControle !== null && s.echeanceControle < jour;
  const engagee = d.statut === "signee" || d.statut === "notifiee";
  return (
    <li>
      <div className="sui-lh">
        <span>
          <b>{s.restreinte ? s.libelle : suiteEnClair({ libelle: s.libelle, duree_jours: s.dureeJours, montant: s.montant })}</b>
          <small className="v-help">
            {s.destinataire && !s.restreinte ? `Transmise à : ${s.destinataire}` : `Contrôle sous ${pluriel(s.controleJours, "jour")} après notification`}
            {s.verification ? " · vérification sur place" : ""}
          </small>
        </span>
        <span className="esp" />
        {s.controle ? (
          <span className={`v-tag ${s.controle.resultat === "executee" ? "t-fait" : "t-alerte"}`}>
            {LIBELLES_RESULTAT[s.controle.resultat]} le {formatDate(s.controle.le)}
          </span>
        ) : s.echeanceControle ? (
          <span className={`v-tag ${echu ? "t-alerte" : "t-cours"}`}>
            Contrôle {echu ? "échu depuis" : "d'ici"} le {formatDate(s.echeanceControle)}
          </span>
        ) : null}
      </div>
      {s.transmission ? (
        <p className="v-help sui-m">
          Transmise le {formatDate(s.transmission.le)} par {s.transmission.par}
          {s.transmission.document ? (
            <>
              {" "}
              · lettre <LienDocument doc={s.transmission.document} />
            </>
          ) : null}
          {s.transmission.pieces.length ? ` · ${pluriel(s.transmission.pieces.length, "pièce communiquée", "pièces communiquées")} : ${s.transmission.pieces.map((p) => p.numero).join(", ")}` : ""}
        </p>
      ) : null}
      {s.controle?.observation ? <p className="v-help sui-m">{s.controle.observation}</p> : null}
      {s.destinataire && !s.transmission && !s.restreinte && engagee && droits.decider ? (
        <Geste
          action={transmettreSuiteAction}
          cache={c}
          resume={`Transmettre à ${s.destinataire}…`}
          aide="SIRI produit la lettre de saisine ; elle liste les pièces communiquées."
          champs={[
            { t: "date", nom: "le", libelle: "Transmise le", requis: true, min: d.signee?.le, max: jour, defaut: jour },
            { t: "cases", nom: "piece", libelle: "Pièces communiquées", options: pieces.map((p) => ({ code: p.id, libelle: `${p.numero} · ${p.titre}` })), defaut: pieces.map((p) => p.id) },
          ]}
          bouton="Transmettre"
        />
      ) : null}
      {!s.controle && !s.restreinte && d.statut === "notifiee" && droits.decider ? (
        <Geste
          action={controlerSuiteAction}
          cache={c}
          resume={s.verification ? "Inscrire le contrôle sur place…" : "Inscrire le contrôle…"}
          champs={[
            { t: "date", nom: "le", libelle: "Contrôlée le", requis: true, min: d.notifiee?.le, max: jour, defaut: jour },
            { t: "choix", nom: "resultat", libelle: "Constat", options: resultats, requis: true },
            { t: "texte", nom: "observation", libelle: "Observation (obligatoire si la suite n'est pas mise en œuvre)", lignes: 2 },
          ]}
          bouton="Inscrire le contrôle"
        />
      ) : null}
    </li>
  );
}

// ─── Alertes de risque immédiat et mesures conservatoires ──────────────────

function Alerte({ a, fuseau, peutEvaluer }: { a: AlerteVue; fuseau: string; peutEvaluer: boolean }) {
  const maintenant = new Date();
  const retard = !a.evaluee && a.echeances.evaluation < maintenant;
  return (
    <div className="v-card boite al-i" id={`al-${a.id}`}>
      <span className="al-p">
        <Icone n="alerte" s={18} />
      </span>
      <div>
        <b>{a.etablissement.nom}</b>
        <div className="v-help">
          {LIBELLES_ALERTE[a.type]} : {a.description} · {formatHorodatage(a.donneeLe, fuseau)} · {a.donneePar} ·{" "}
          <Link href={`/inspection/missions/${a.mission.slug}`}>{a.mission.reference}</Link>
        </div>
      </div>
      <div className="al-t">
        {a.evaluee ? (
          <span className="v-tag t-fait">Évaluée le {formatHorodatage(a.evaluee.le, fuseau)}</span>
        ) : (
          <>
            <span className="v-tag t-alerte">
              {retard ? "Évaluation en retard depuis le" : "Évaluation avant le"} {formatHorodatage(a.echeances.evaluation, fuseau)}
            </span>
            <span className="v-tag t-warn">DG informé avant le {formatHorodatage(a.echeances.informationDg, fuseau)}</span>
          </>
        )}
      </div>
      {a.evaluee ? (
        <p className="v-help al-x">
          Évaluation de {a.evaluee.par} : {a.evaluee.evaluation}
        </p>
      ) : peutEvaluer ? (
        <div className="al-x">
          <Geste
            action={evaluerAlerteAction}
            cache={{ alerte: a.id }}
            resume="Évaluer et informer le DG…"
            aide="Votre évaluation est inscrite au journal ; le directeur général en est informé dans SIRI. S'il faut une mesure, elle est décidée par lui."
            champs={[{ t: "texte", nom: "evaluation", libelle: "Évaluation du risque et mesure proposée", requis: true, lignes: 3, max: 2000 }]}
            bouton="Inscrire l'évaluation"
          />
        </div>
      ) : null}
    </div>
  );
}

type DroitsMesures = { evaluer: boolean; maintenir: boolean; lever: boolean };

function Mesure({ m, jour, fuseau, droits }: { m: MesureVue; jour: string; fuseau: string; droits: DroitsMesures }) {
  const c = { mesure: m.id };
  const retard = !m.maintien && !m.levee && m.decisionAvant < jour;
  const signataires = m.signatures.map((g) => (g.refus ? `${LIBELLES_ROLE_PV[g.role]} : ${g.nom}, refus de signer` : `${LIBELLES_ROLE_PV[g.role]} : ${g.nom}`)).join(" · ");
  return (
    <div className={`v-card boite mc${m.levee ? " fait" : ""}`} id={`mc-${m.id}`}>
      <span className="mc-i">
        <Icone n="verrou" s={18} />
      </span>
      <div>
        <b>{LIBELLES_MESURE[m.type]}</b> · {m.etablissement.nom}
        <div className="v-help">
          {m.objet} · depuis le {formatDate(m.jourMesure)} · {m.numero} ·{" "}
          {m.document ? (
            <>
              procès-verbal <LienDocument doc={{ id: m.document.id, numero: m.document.numero, etat: m.document.etat, annule: m.document.etat === "annule" }} />
            </>
          ) : (
            "procès-verbal signé, PDF à produire"
          )}
        </div>
      </div>
      {m.levee ? (
        <span className="v-tag t-fait">Levée le {formatDate(m.levee.le)}</span>
      ) : (
        <div className="mc-a">
          {m.maintien ? (
            <span className="v-tag t-cours">Maintenue le {formatDate(m.maintien.le)}</span>
          ) : (
            <span className={`v-tag ${retard ? "t-alerte" : "t-warn"}`}>
              {retard ? "Décision attendue depuis le" : "Décision avant le"} {formatDate(m.decisionAvant)}
            </span>
          )}
        </div>
      )}
      <div className="mc-x">
        <p className="v-help">
          <Link href={`/inspection/missions/${m.mission.slug}`}>{m.mission.reference}</Link> · prise à {formatHorodatage(m.priseLe, fuseau).slice(-5)} par {m.prisePar}
          {m.scelles ? ` · scellés ${m.scelles}` : ""}
          {m.opj ? " · avec l'appui d'un officier de police judiciaire" : ""}
          {signataires ? ` · ${signataires}` : ""}
        </p>
        {m.maintien ? (
          <p className="v-help">
            Maintenue le {formatDate(m.maintien.le)} par {m.maintien.par} : {m.maintien.motif}
            {m.maintien.leveePrevue ? ` · levée prévue le ${formatDate(m.maintien.leveePrevue)}` : ""}
            {m.maintien.notifiee ? ` · notifiée le ${formatDate(m.maintien.notifiee.le)} (${LIBELLES_CANAL[m.maintien.notifiee.canal].toLowerCase()})` : " · notification à inscrire"}
          </p>
        ) : null}
        {m.levee ? (
          <p className="v-help">
            Levée le {formatDate(m.levee.le)} par {m.levee.par} : {m.levee.motif}
            {m.levee.verification ? ` · vérifiée sur place le ${formatDate(m.levee.verification)}` : ""} · notifiée le {formatDate(m.levee.notifiee.le)} (
            {LIBELLES_CANAL[m.levee.notifiee.canal].toLowerCase()})
          </p>
        ) : null}
        {!m.document && droits.lever ? (
          <Geste
            action={produireProcesVerbalAction}
            cache={c}
            resume="Produire le PDF du procès-verbal…"
            aide="Le modèle « inspection_pv » manquait à la synchronisation : SIRI produit le PDF avec les signatures recueillies sur la tablette."
            champs={[]}
            bouton="Produire le PDF"
          />
        ) : null}
        {!m.maintien && !m.levee && droits.maintenir ? (
          <Geste
            action={maintenirMesureAction}
            cache={c}
            resume="Maintenir la mesure…"
            aide="Décision du directeur général, datée et motivée ; inscrite au journal, à votre nom."
            champs={[
              { t: "date", nom: "le", libelle: "Décidé le", requis: true, min: m.jourMesure, max: jour, defaut: jour },
              { t: "date", nom: "levee_prevue", libelle: "Levée prévue le (facultatif)", min: jour },
              { t: "texte", nom: "motif", libelle: "Fondement et motif (obligatoire)", requis: true, lignes: 2 },
            ]}
            bouton="Maintenir"
          />
        ) : null}
        {m.maintien && !m.maintien.notifiee && !m.levee && droits.lever ? (
          <Geste
            action={notifierMaintienAction}
            cache={c}
            resume="Inscrire la notification du maintien…"
            champs={[
              { t: "date", nom: "le", libelle: "Notifié le", requis: true, min: m.maintien.le, max: jour, defaut: jour },
              { t: "choix", nom: "canal", libelle: "Par", options: canaux, requis: true },
            ]}
            bouton="Inscrire la notification"
          />
        ) : null}
        {!m.levee && droits.lever ? (
          <Geste
            action={leverMesureAction}
            cache={c}
            resume="Lever la mesure…"
            aide="La levée est datée et notifiée à l'établissement ; inscrite au journal, elle ne se modifie plus."
            champs={[
              { t: "date", nom: "le", libelle: "Levée le", requis: true, min: m.maintien?.le ?? m.jourMesure, max: jour, defaut: jour },
              { t: "date", nom: "verification_le", libelle: "Vérifiée sur place le (facultatif)", min: m.jourMesure, max: jour },
              { t: "date", nom: "notifiee_le", libelle: "Notifiée le", requis: true, max: jour, defaut: jour },
              { t: "choix", nom: "canal", libelle: "Par", options: canaux, requis: true },
              { t: "texte", nom: "motif", libelle: "Motif de la levée (obligatoire)", requis: true, lignes: 2 },
            ]}
            bouton="Lever la mesure"
          />
        ) : null}
      </div>
    </div>
  );
}
