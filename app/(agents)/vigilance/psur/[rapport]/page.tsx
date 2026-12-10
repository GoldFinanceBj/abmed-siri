import Link from "next/link";
import { notFound } from "next/navigation";
import {
  complementsPsurAction,
  conclurePsurAction,
  designerEvaluateurPsurAction,
  reprendrePsurAction,
  signalPsurAction,
} from "@/app/actions/vigilance-psur";
import { Avatar } from "@/composants/avatar";
import { Coquille } from "@/composants/coquille";
import { PiecesDossier } from "@/composants/dossier/pieces";
import { Geste } from "@/composants/inspection/suites";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { evaluateursAuChoix, fichePsur, type FichePsur, type GestePsurLu } from "@/modules/vigilance/psur";
import {
  LIBELLES_CANAL_PSUR,
  LIBELLES_DECISION_PSUR,
  LIBELLES_ETAT_PSUR,
  LIBELLES_SOURCE_PSUR,
  lienPsur,
  TAG_ETAT_PSUR,
  type CanalPsur,
  type DecisionPsur,
} from "@/modules/vigilance/psur-regles";
import { pilotesAuChoix } from "@/modules/vigilance/signaux";
import { lienSignal } from "@/modules/vigilance/signaux-regles";

// Fiche d'un rapport périodique de sécurité (VIG-09) : ce que dit le
// titulaire, le rapport lui-même, et l'évaluation — bénéfice/risque
// inchangé, mise à jour du RCP, ouverture d'un signal, ou compléments
// demandés au titulaire. Au renouvellement, l'évaluation est la réponse
// attendue par l'homologation (EX-RS-E3.10).

export const metadata = { title: "Rapport périodique · SIRI" };

const FAITS: Record<string, string> = {
  enregistre: "Rapport enregistré et numéroté, inscrit au journal. Déposez maintenant son fichier.",
  evaluateur: "Évaluateur désigné, inscrit au journal : il est prévenu.",
  evalue: "Évaluation enregistrée, inscrite au journal : le titulaire est prévenu. Elle ne se modifie plus.",
  complements: "Compléments demandés, inscrits au journal : le titulaire est prévenu ; l'horloge est arrêtée jusqu'à sa réponse.",
  reprise: "Réponse enregistrée, inscrite au journal : l'évaluation reprend, l'échéance est reportée du temps d'attente.",
};

const i = (k: number) => ({ "--i": k }) as React.CSSProperties;

function phrase(g: GestePsurLu, f: FichePsur): string {
  const d = g.details;
  switch (g.nature) {
    case "reception":
      return d.source === "portail"
        ? "a déposé le rapport au portail"
        : d.source === "renouvellement"
          ? `a transmis le dernier PSUR du dossier ${f.dossier ?? ""} à la vigilance`
          : `a enregistré le rapport reçu hors plateforme (${(LIBELLES_CANAL_PSUR[d.canal as CanalPsur] ?? String(d.canal)).toLowerCase()})`;
    case "evaluateur":
      return "a désigné l'évaluateur";
    case "complements":
      return `a demandé des compléments au titulaire, attendus avant le ${formatDate(String(d.repondre_avant))}`;
    case "reponse":
      return `${d.hors_plateforme ? "a enregistré la réponse du titulaire, reçue hors plateforme" : "a répondu aux compléments"} ; à évaluer avant le ${formatDate(String(d.evaluer_avant))}`;
    case "evaluation":
      return `a évalué le rapport : ${LIBELLES_DECISION_PSUR[d.decision as DecisionPsur]?.toLowerCase() ?? String(d.decision)}${d.signal ? ` (${String(d.signal)})` : ""}`;
    case "escalade":
      return `signale le retard de l'évaluation (échéance du ${formatDate(String(d.echeance))})`;
    case "relance":
      return `a relancé le titulaire : compléments attendus depuis le ${formatDate(String(d.echeance))}`;
    default:
      return g.nature;
  }
}

export default async function RapportPeriodique({ params, searchParams }: { params: Promise<{ rapport: string }>; searchParams: Promise<{ fait?: string }> }) {
  const compte = await exigerCompte("agents");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  let f: FichePsur;
  try {
    f = await fichePsur(sql, compte, (await params).rapport, jour);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const fait = (await searchParams).fait;
  const quand = (d: Date) => formatHorodatage(d, infos.fuseau);
  const p = f.permis;
  const cache = { rapport: f.numero };
  const [evaluateurs, pilotes] = await Promise.all([
    p.designer ? evaluateursAuChoix(sql, jour) : Promise.resolve([]),
    p.signal ? pilotesAuChoix(sql, jour) : Promise.resolve([]),
  ]);
  const retard = f.etat === "a_evaluer" && f.evaluerAvant < jour;
  const decision = p.conclure || p.signal || p.complements || p.reprendre || p.empeche;

  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/signaux" groupe="Vigilance" titre={f.numero}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/vigilance/signaux">Signaux et mesures</Link> · {f.numero} · reçu le {formatDate(f.recuLe)}
          </div>
          <h1 className="titre">{f.produit}</h1>
          <p className="v-help">
            {f.titulaire} · AMM {f.amm} · période du {formatDate(f.periodeDebut)} au {formatDate(f.periodeFin)}
          </p>
        </div>
        <div className="mis-etat">
          <span className={`v-tag ${TAG_ETAT_PSUR[f.etat]}`}>{LIBELLES_ETAT_PSUR[f.etat]}</span>
          {f.decision ? <span className={`v-tag ${f.decision === "inchange" ? "t-neutre" : "t-alerte"}`}>{LIBELLES_DECISION_PSUR[f.decision]}</span> : null}
          {f.etat !== "evalue" ? (
            <span className={`v-tag ${retard ? "t-alerte" : "t-neutre"}`}>
              {f.etat === "complements" && f.complementAvant ? `Réponse attendue le ${formatDate(f.complementAvant)}` : `À évaluer avant le ${formatDate(f.evaluerAvant)}`}
            </span>
          ) : null}
        </div>
      </div>
      {fait && FAITS[fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[fait]}
        </p>
      ) : null}

      <div className="mis-g">
        <div className="vig-d">
          <section className="v-card par-s">
            <h2 className="cal-h">Ce que dit le titulaire</h2>
            {f.exposition || f.securite || f.conclusionTitulaire ? (
              <dl className="defs">
                {f.exposition ? (
                  <>
                    <dt>Exposition</dt>
                    <dd>{f.exposition}</dd>
                  </>
                ) : null}
                {f.securite ? (
                  <>
                    <dt>Sécurité</dt>
                    <dd>{f.securite}</dd>
                  </>
                ) : null}
                {f.conclusionTitulaire ? (
                  <>
                    <dt>Conclusion</dt>
                    <dd>{f.conclusionTitulaire}</dd>
                  </>
                ) : null}
              </dl>
            ) : (
              <p className="v-help">Aucun résumé saisi : lisez le rapport complet.</p>
            )}
            {f.pages ? <p className="v-help">Rapport de {f.pages} pages.</p> : null}
          </section>

          <section className="v-card par-s">
            <h2 className="cal-h">Le rapport</h2>
            <PiecesDossier
              objet="rapport_periodique"
              numero={f.numero}
              pieces={f.pieces}
              peutDeposer={f.peutDeposer}
              vue="agent"
              pays={infos}
              partie="le titulaire"
              vide={f.etat === "evalue" ? "Aucun fichier." : "Aucun fichier encore : déposez le rapport (PDF)."}
            />
          </section>
        </div>

        <div className="vig-d">
          <section className="v-card par-s">
            <h2 className="cal-h">Réception</h2>
            <dl className="defs">
              <dt>Reçu le</dt>
              <dd>
                {formatDate(f.recuLe)}
                <div className="v-help">
                  {LIBELLES_SOURCE_PSUR[f.source]}
                  {f.canal ? ` · ${LIBELLES_CANAL_PSUR[f.canal].toLowerCase()}` : ""} · {f.creePar}
                </div>
              </dd>
              {f.dossier ? (
                <>
                  <dt>Demandé par</dt>
                  <dd>
                    <Link href={`/dossiers/${f.dossier}`}>Renouvellement {f.dossier}</Link>
                    {f.question ? <div className="vig-motif">{f.question}</div> : null}
                  </dd>
                </>
              ) : null}
              <dt>{f.dossier ? "Réponse attendue avant" : "À évaluer avant"}</dt>
              <dd className={retard ? "vig-retard" : undefined}>{formatDate(f.evaluerAvant)}</dd>
              <dt>Évaluateur</dt>
              <dd>{f.evaluateur ?? <span className="v-help">personne encore : tout évaluateur des PSUR peut le prendre</span>}</dd>
              {f.signal ? (
                <>
                  <dt>Signal</dt>
                  <dd>
                    <Link href={lienSignal(f.signal)}>{f.signal}</Link>
                  </dd>
                </>
              ) : null}
            </dl>
            {p.designer && evaluateurs.filter((x) => x.id !== f.evaluateurId).length ? (
              <Geste
                action={designerEvaluateurPsurAction}
                cache={cache}
                resume={f.evaluateurId ? "Confier à un autre évaluateur…" : "Désigner l'évaluateur…"}
                aide="L'évaluateur désigné est prévenu ; lui seul (ou qui le supplée) évalue le rapport."
                champs={[
                  {
                    t: "choix",
                    nom: "evaluateur",
                    libelle: "Évaluateur",
                    requis: true,
                    options: evaluateurs.filter((x) => x.id !== f.evaluateurId).map((x) => ({ code: x.id, libelle: x.id === compte.id ? `${x.nom} (moi)` : x.nom })),
                  },
                ]}
                bouton="Désigner"
              />
            ) : null}
          </section>

          {f.autres.length ? (
            <section className="v-card par-s">
              <h2 className="cal-h">Rapports précédents de cette AMM</h2>
              <ul className="vig-pr">
                {f.autres.map((a) => (
                  <li key={a.numero}>
                    <Link href={lienPsur(a.numero)}>
                      <b>{a.numero}</b>
                    </Link>{" "}
                    <span className={`v-tag ${TAG_ETAT_PSUR[a.etat]}`}>{LIBELLES_ETAT_PSUR[a.etat]}</span>
                    <div className="v-help">
                      {formatDate(a.periodeDebut)} → {formatDate(a.periodeFin)}
                      {a.decision ? ` · ${LIBELLES_DECISION_PSUR[a.decision].toLowerCase()}` : ""}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>

      {f.etat === "evalue" && f.decision ? (
        <section className="v-card boite dec fait sgn-s">
          <div className="v-kicker">Évaluation</div>
          <b className="dec-v">{LIBELLES_DECISION_PSUR[f.decision]}</b>
          {f.commentaire ? <div className="vig-motif">{f.commentaire}</div> : null}
          <div className="v-help">
            {f.evaluePar}
            {f.evalueLe ? ` · ${quand(f.evalueLe)}` : ""}
            {f.signal ? (
              <>
                {" · "}
                <Link href={lienSignal(f.signal)}>signal {f.signal}</Link>
              </>
            ) : null}
          </div>
        </section>
      ) : null}

      {f.etat === "complements" && f.demandeComplements ? (
        <section className="v-card par-s sgn-s">
          <h2 className="cal-h">Compléments demandés au titulaire</h2>
          <div className="vig-motif">{f.demandeComplements}</div>
          {f.complementAvant ? <p className="v-help">Réponse attendue avant le {formatDate(f.complementAvant)} ; l&apos;horloge de l&apos;évaluation est arrêtée.</p> : null}
        </section>
      ) : null}

      {decision ? (
        <section className="v-card boite dec sgn-s">
          <div className="v-kicker">{f.dossier ? "Réponse à l'homologation" : "Évaluation"}</div>
          <b className="dec-v">{f.etat === "complements" ? "Le titulaire a-t-il répondu ?" : "Votre évaluation"}</b>
          {p.empeche ? <p className="v-help">{p.empeche}</p> : null}
          <div className="sgn-g">
            {p.conclure ? (
              <Geste
                action={conclurePsurAction}
                cache={cache}
                resume="Conclure…"
                aide="Bénéfice/risque inchangé, ou mise à jour du RCP : le titulaire est prévenu et lit votre commentaire. Une évaluation ne se modifie plus."
                champs={[
                  {
                    t: "choix",
                    nom: "decision",
                    libelle: "Conclusion",
                    requis: true,
                    options: (["inchange", "maj_rcp"] as const).map((x) => ({ code: x, libelle: LIBELLES_DECISION_PSUR[x] })),
                  },
                  { t: "texte", nom: "commentaire", libelle: "Commentaire (exigé pour une mise à jour du RCP)", lignes: 3, max: 4000 },
                ]}
                bouton="Enregistrer l'évaluation"
              />
            ) : null}
            {p.signal ? (
              <Geste
                action={signalPsurAction}
                cache={cache}
                resume="Ouvrir un signal…"
                aide="Le signal s'ouvre sur le produit, avec ce rapport pour origine ; son pilote le valide et le mène. L'évaluation du rapport est close."
                champs={[
                  { t: "texte", nom: "effet", libelle: "Effet suivi", requis: true, lignes: 1, max: 300, indication: "Hémolyse retardée" },
                  { t: "texte", nom: "commentaire", libelle: "Ce qui justifie le signal", requis: true, lignes: 3, max: 4000 },
                  {
                    t: "choix",
                    nom: "pilote",
                    libelle: "Pilote du signal",
                    // Sans le droit des signaux, l'évaluateur confie le signal à un pilote.
                    requis: !pilotes.some((x) => x.id === compte.id),
                    options: pilotes.map((x) => ({ code: x.id, libelle: x.id === compte.id ? `${x.nom} (moi)` : x.nom })),
                  },
                ]}
                bouton="Ouvrir le signal"
              />
            ) : null}
            {p.complements ? (
              <Geste
                action={complementsPsurAction}
                cache={cache}
                resume="Demander des compléments…"
                aide="Le titulaire est prévenu et répond au portail ; l'horloge de l'évaluation s'arrête jusqu'à sa réponse."
                champs={[
                  { t: "texte", nom: "demande", libelle: "Ce qui est demandé", requis: true, lignes: 3, max: 4000 },
                  { t: "date", nom: "repondre_avant", libelle: "Réponse attendue avant le", requis: true, min: jour, defaut: f.complementPropose },
                ]}
                bouton="Demander les compléments"
              />
            ) : null}
            {p.reprendre ? (
              <Geste
                action={reprendrePsurAction}
                cache={cache}
                resume="Enregistrer une réponse reçue hors plateforme…"
                aide="Pour une réponse arrivée par courriel ou courrier : déposez-en le fichier sur la fiche ; l'évaluation reprend."
                champs={[{ t: "texte", nom: "reponse", libelle: "Ce que répond le titulaire", requis: true, lignes: 3, max: 4000 }]}
                bouton="Reprendre l'évaluation"
              />
            ) : null}
          </div>
        </section>
      ) : f.etat === "a_evaluer" && f.evaluateur ? (
        <p className="v-help sgn-s">Seul l&apos;évaluateur désigné ({f.evaluateur}) évalue ce rapport.</p>
      ) : null}

      <section className="sec">
        <div className="sec-h">
          <h2>Historique</h2>
        </div>
        <ol className="journal">
          {[...f.gestes].reverse().map((g, k) => {
            const qui = g.par ?? "SIRI";
            return (
              <li key={k} style={i(Math.min(k, 14))}>
                <Avatar nom={qui} s={28} />
                <div>
                  <div>
                    <b>{qui}</b> {phrase(g, f)}
                  </div>
                  {g.motif && g.nature !== "reception" ? <div className="vig-motif">{g.motif}</div> : null}
                  <div className="v-help">{quand(g.le)}</div>
                </div>
              </li>
            );
          })}
        </ol>
      </section>
    </Coquille>
  );
}
