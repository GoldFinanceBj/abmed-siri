import Link from "next/link";
import { TAG_AVIS, TAG_STATUT } from "@/composants/commission/commun";
import { Actes } from "@/composants/homologation/actes";
import { ReponseAvis } from "@/composants/commission/reponse";
import { Affectation, Declaration, Examen, Fait, Rapport, Reception, RendezVous, Reponse, Retrait, type PointVu, type VoieVue } from "@/composants/homologation/instruction-gestes";
import type { Compte } from "@/lib/autorisation";
import { formatDate, formatHorodatage } from "@/lib/format";
import { etapeDe } from "@/modules/circuits/definition";
import type { Piece } from "@/modules/ged/pieces";
import type { EtatActes } from "@/modules/homologation/actes";
import type { EtatCommission } from "@/modules/homologation/commission";
import { LIBELLES_STATUT_SEANCE, NIVEAU_STATUT_SEANCE } from "@/modules/homologation/commission-regles";
import type { EtatInstruction, ExamenLu, ExpertiseLue } from "@/modules/homologation/instruction";
import {
  LIBELLES_APPRECIATION,
  LIBELLES_CONCLUSION,
  LIBELLES_CONCLUSION_EXPERT,
  LIBELLES_GESTE,
  LIBELLES_VERDICT,
  NIVEAU_CONCLUSION_EXPERT,
} from "@/modules/homologation/instruction-regles";
import { dureeEnClair } from "@/modules/homologation/regles";

// Sur la fiche d'un dossier d'homologation : l'instruction. En tête, le geste
// attendu à l'étape ouverte, pour qui peut le faire (examen, réponse,
// rendez-vous, réception, affectation, rapport) ; dessous, ce qui a été fait,
// passage par passage. Le demandeur ne voit que les questions qui lui sont
// posées et ses réponses ; un expert, le dossier et sa propre évaluation.

const TAG_CONCLUSION = { conforme: "t-fait", questions: "t-warn", rejet: "t-alerte" } as const;
const TAG_EXPERT = { fait: "t-fait", warn: "t-warn", crit: "t-alerte" } as const;

const actif = (x: ExpertiseLue) => !x.retireLe && x.lien !== true;

/** Dernière version de chaque pièce partagée, par intitulé : le lien de l'examen de complétude. */
function liensDesPieces(pieces: readonly Piece[]): Map<string, { numero: number; lien: string | null }> {
  const m = new Map<string, { numero: number; lien: string | null }>();
  for (const p of pieces) {
    if (p.visibilite !== "dossier") continue;
    for (const v of p.versions) {
      const deja = m.get(p.libelle);
      if (!deja || v.numero > deja.numero) m.set(p.libelle, { numero: v.numero, lien: v.telechargeable ? `/api/pieces/versions/${v.id}` : null });
    }
  }
  return m;
}

function Questions({ x, agent }: { x: ExamenLu; agent: boolean }) {
  return (
    <>
      {agent && x.verdicts.length ? (
        <ul className="hm-v">
          {x.verdicts.map((v) => (
            <li key={v.code}>
              <span className={`v-tag ${v.statut === "conforme" ? "t-fait" : "t-warn"}`}>{LIBELLES_VERDICT[x.nature][v.statut]}</span>
              <span>
                {v.libelle}
                {v.version ? <small className="v-help"> · version {v.version}</small> : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {x.questions.length ? (
        <ol className="hm-q">
          {x.questions.map((q, k) => (
            <li key={k}>{q.texte}</li>
          ))}
        </ol>
      ) : null}
    </>
  );
}

function Historique({ e, agent, fuseau, peutRetirer }: { e: EtatInstruction; agent: boolean; fuseau: string; peutRetirer: boolean }) {
  const lignes = e.examens.length + e.echantillons.length + e.expertises.length;
  if (!lignes) return null;
  // Pendant l'instruction, l'historique est ouvert ; après (commission, décision), il se replie.
  return (
    <details className="hm-hd" open={e.geste !== null}>
      <summary>
        Ce qui a été fait<span className="o-n">{lignes}</span>
      </summary>
      <ol className="hm-h">
        {e.examens.map((x) => (
          <li key={x.id}>
            <div className="hm-h-t">
              <b>
                {x.nature === "completude" ? "Complétude" : "Évaluation administrative"} · passage {x.passage}
              </b>
              {x.conclusion ? <span className={`v-tag ${TAG_CONCLUSION[x.conclusion]}`}>{LIBELLES_CONCLUSION[x.nature][x.conclusion]}</span> : null}
              <small className="v-help">
                {formatDate(x.jour)}
                {x.par ? ` · ${x.par}` : ""}
              </small>
            </div>
            <Questions x={x} agent={agent} />
            {x.conclusion === "questions" ? (
              x.reponse ? (
                <div className="hm-rep-l">
                  <div className="v-kicker">
                    Réponse du {formatDate(x.jourReponse)}
                    {x.reponduPar ? ` · ${x.reponduPar}` : ""}
                  </div>
                  <p>{x.reponse}</p>
                </div>
              ) : (
                <p className="v-help" style={{ margin: 0 }}>
                  Réponse attendue au plus tard le {formatDate(x.echeance)} : l&apos;horloge de l&apos;agence est arrêtée jusque-là.
                </p>
              )
            ) : null}
            {x.conclusion === "conforme" && x.voie ? (
              <p className="v-help" style={{ margin: 0 }}>
                Voie retenue : {e.parametre.voies.find((v) => v.code === x.voie)?.libelle ?? x.voie}
                {x.reference ? ` · décision de référence ${x.reference.numero} du ${formatDate(x.reference.date)} (${e.autorites.find((a) => a.code === x.reference!.autorite)?.libelle ?? x.reference.autorite})` : ""}
              </p>
            ) : null}
          </li>
        ))}
        {e.echantillons.map((x) => (
          <li key={x.id}>
            <div className="hm-h-t">
              <b>Échantillons · rendez-vous du {formatDate(x.rendezVous)}</b>
              {x.conforme === null ? (
                <span className="v-tag t-cours">Attendus</span>
              ) : (
                <span className={`v-tag ${x.conforme ? "t-fait" : "t-alerte"}`}>{x.conforme ? "Conformes" : "Refusés"}</span>
              )}
              <small className="v-help">Lots : {x.lots}</small>
            </div>
            {x.recuLe ? (
              <p className="v-help" style={{ margin: 0 }}>
                Reçus le {formatDate(x.recuLe)}
                {x.recuPar ? ` · ${x.recuPar}` : ""}
                {x.emplacement ? ` · ${x.emplacement}` : ""}
                {x.observation ? ` · ${x.observation}` : ""}
              </p>
            ) : null}
            {agent && x.controles ? (
              <ul className="hm-v">
                {x.controles.map((c) => (
                  <li key={c.code}>
                    <span className={`v-tag ${c.conforme ? "t-fait" : "t-warn"}`}>{c.conforme ? "Conforme" : "Non conforme"}</span>
                    <span>{c.libelle}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
        {e.expertises.map((x) => (
          <li key={x.id}>
            <div className="hm-h-t">
              <b>Évaluation technique · {x.expert}</b>
              {x.retireLe ? (
                <span className="v-tag t-neutre">Retiré</span>
              ) : x.lien ? (
                <span className="v-tag t-alerte">Récusé : lien d&apos;intérêts</span>
              ) : x.transmisLe && x.conclusion ? (
                <span className={`v-tag ${TAG_EXPERT[NIVEAU_CONCLUSION_EXPERT[x.conclusion]]}`}>{LIBELLES_CONCLUSION_EXPERT[x.conclusion]}</span>
              ) : (
                <span className="v-tag t-cours">{x.declareLe ? "En cours" : "Déclaration d'intérêts attendue"}</span>
              )}
              <small className="v-help">
                Désigné le {formatDate(x.jour)} · rapport attendu le {formatDate(x.echeance)}
              </small>
            </div>
            {peutRetirer && actif(x) && !x.transmisLe ? <Retrait numero={e.numero} expertise={x.id} nom={x.expert} /> : null}
            {x.retireLe ? (
              <p className="v-help" style={{ margin: 0 }}>
                Retiré le {formatHorodatage(x.retireLe, fuseau)} : {x.motifRetrait}
              </p>
            ) : null}
            {x.transmisLe ? (
              <>
                <ul className="hm-v">
                  {x.sections.map((s) => (
                    <li key={s.code}>
                      <span className={`v-tag ${s.appreciation === "satisfaisant" ? "t-fait" : s.appreciation === "insuffisant" ? "t-alerte" : "t-warn"}`}>
                        {s.appreciation ? LIBELLES_APPRECIATION[s.appreciation] : "—"}
                      </span>
                      <span>
                        {s.libelle}
                        {s.observation ? <small className="v-help"> · {s.observation}</small> : null}
                      </span>
                    </li>
                  ))}
                </ul>
                {x.synthese ? <p style={{ margin: 0 }}>{x.synthese}</p> : null}
                <p className="v-help" style={{ margin: 0 }}>
                  Rapport signé et transmis le {formatHorodatage(x.transmisLe, fuseau)}.
                </p>
              </>
            ) : null}
          </li>
        ))}
      </ol>
    </details>
  );
}

/** Ce que l'instance a dit du dossier : la séance où il est inscrit (agence), les avis rendus, la réponse attendue. */
function Commission({ c, agent }: { c: EtatCommission; agent: boolean }) {
  if (!c.inscription && !c.avis.length) return null;
  const i = c.inscription;
  return (
    <div className="hm-com">
      {i ? (
        <div className="hm-com-i">
          <span className={`v-tag ${TAG_STATUT[NIVEAU_STATUT_SEANCE[i.statut]]}`}>{LIBELLES_STATUT_SEANCE[i.statut]}</span>
          <span>
            Inscrit à l&apos;ordre du jour : {i.instance}, {i.libelle}, le {formatDate(i.date)}
            {i.rapporteur ? ` · rapporteur : ${i.rapporteur}` : " · rapporteur à désigner"}
          </span>
          {agent ? (
            <Link className="lien" href={`/seances/${i.seanceId}`}>
              Voir la séance
            </Link>
          ) : null}
        </div>
      ) : null}
      {c.avis.length ? (
        <ol className="hm-com-l" aria-label="Avis de l'instance">
          {c.avis.map((a) => (
            <li key={a.pointId}>
              <div className="hm-com-h">
                <span className={`v-tag ${a.niveau ? TAG_AVIS[a.niveau] : "t-neutre"}`}>{a.avis}</span>
                <span className="v-help">
                  {a.instance} · {a.seance} · {formatDate(a.date)}
                </span>
              </div>
              {a.motif ? <p className="hm-com-m">{a.motif}</p> : null}
              {a.echeanceReponse && !a.jourReponse ? <p className="v-help">Réponse attendue au plus tard le {formatDate(a.echeanceReponse)}.</p> : null}
              {a.reponse ? (
                <details className="hm-com-r">
                  <summary>Réponse du demandeur{a.jourReponse ? `, le ${formatDate(a.jourReponse)}` : ""}</summary>
                  <p>{a.reponse}</p>
                </details>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

export function Instruction({
  e,
  compte,
  agent,
  interne,
  pieces,
  adresse,
  fuseau,
  jour,
  commission = null,
  actes = null,
}: {
  e: EtatInstruction;
  compte: Compte;
  agent: boolean;
  /** Agent de l'agence (pas un expert sur désignation) : verdicts et contrôles détaillés. */
  interne: boolean;
  pieces: readonly Piece[];
  adresse: string;
  fuseau: string;
  jour: string;
  /** Inscription en séance et avis de l'instance (null hors homologation ou pour un compte désigné). */
  commission?: EtatCommission | null;
  /** L'acte qui conclut la demande accordée (agents de l'agence seulement). */
  actes?: EtatActes | null;
}) {
  if (!e.deposee) return null;
  const f = e.fiche;
  const etape = f.etapeCode;
  const def = f.definition;
  const suite = (declencheur: string) => {
    const t = def.transitions.find((x) => x.de === etape && x.declencheur === declencheur);
    return t ? etapeDe(def, t.vers).libelle : null;
  };
  // Le suivi du dossier retire un expert : qui tient le rôle de l'affectation.
  const affectation = def.transitions.find((t) => t.vers === etape && t.declencheur === "experts_affectes");
  const roleSuivi = affectation ? etapeDe(def, affectation.de).role : null;
  const peutRetirer = agent && e.geste === "evaluation" && !!roleSuivi && compte.roles.includes(roleSuivi);
  const voies: VoieVue[] = [...e.parametre.voies]
    .sort((a, b) => a.priorite - b.priorite)
    .map((v) => ({ code: v.code, libelle: v.libelle, aide: v.aide, reference: v.reference, evaluation: dureeEnClair(v.evaluation) }));

  let geste: React.ReactNode = null;
  if (e.geste && e.peutAgir) {
    if (e.geste === "completude" || e.geste === "administrative") {
      const liens = liensDesPieces(pieces);
      const aides = new Map((e.geste === "completude" ? e.type.pieces : e.parametre.instruction.criteres).map((x) => [x.code, x.aide]));
      const points: PointVu[] = e.points.map((p) => ({
        code: p.code,
        libelle: p.libelle,
        aide: aides.get(p.code) ?? "",
        version: p.version,
        lien: p.version && liens.get(p.libelle)?.numero === p.version ? liens.get(p.libelle)!.lien : null,
      }));
      const b = e.brouillon;
      geste = (
        <Examen
          numero={e.numero}
          etape={etape}
          nature={e.geste}
          points={points}
          initial={{
            verdicts: Object.fromEntries((b?.verdicts ?? []).map((v) => [v.code, { statut: v.statut, observation: v.observation }])),
            questions: (b?.questions ?? []).filter((q) => !q.point).map((q) => ({ motif: q.motif, texte: q.texte })),
            voie: b?.voie ?? null,
          }}
          motifs={e.motifs}
          voies={voies}
          autorites={e.autorites}
          passage={e.passage}
          passagesMax={e.passagesMax}
          jour={jour}
          ensuite={e.geste === "completude" ? suite("dossier_complet") : null}
        />
      );
    } else if (e.geste === "reponse") {
      geste = (
        <>
          {e.questionsOuvertes ? (
            <div className="conflit">
              <b>
                {e.questionsOuvertes.questions.length > 1 ? `${e.questionsOuvertes.questions.length} questions de l'agence` : "Question de l'agence"} · à
                répondre au plus tard le {formatDate(e.questionsOuvertes.echeance)}
              </b>
              <ol className="hm-q">
                {e.questionsOuvertes.questions.map((q, k) => (
                  <li key={k}>{q.texte}</li>
                ))}
              </ol>
            </div>
          ) : null}
          <Reponse numero={e.numero} etape={etape} attendues={e.piecesAttendues} lienPieces={`${adresse}?o=pieces`} />
        </>
      );
    } else if (e.geste === "rendez_vous") {
      geste = (
        <>
          <p className="v-help" style={{ margin: 0 }}>
            Le dossier est complet. Choisissez le jour où vous déposerez les échantillons à l&apos;agence, et indiquez les lots apportés.
          </p>
          <RendezVous numero={e.numero} etape={etape} jour={jour} />
        </>
      );
    } else if (e.geste === "reception") {
      const rdv = e.echantillons.find((x) => x.recuLe === null);
      geste = rdv ? (
        <Reception
          numero={e.numero}
          etape={etape}
          controles={e.parametre.instruction.controles_echantillons}
          rendezVous={{ date: rdv.rendezVous, lots: rdv.lots, prisLe: rdv.jourPris }}
          jour={jour}
        />
      ) : (
        <p className="v-help">Aucun rendez-vous pris : le demandeur doit d&apos;abord en choisir un.</p>
      );
    } else if (e.geste === "affectation") {
      geste = (
        <Affectation
          numero={e.numero}
          etape={etape}
          candidats={e.candidats}
          max={e.parametre.instruction.experts_max}
          delai={e.voie ? `${dureeEnClair(e.parametre.voies.find((v) => v.code === e.voie!.code)!.evaluation)} (${e.voie.libelle.toLowerCase()})` : "le délai de l'étape"}
        />
      );
    } else if (e.geste === "commission") {
      geste = commission?.inscription ? null : (
        <p className="v-help" style={{ margin: 0 }}>
          Le dossier est prêt pour l&apos;instance : le secrétariat l&apos;inscrira à l&apos;ordre du jour d&apos;une séance.{" "}
          <Link className="lien" href="/seances">
            Calendrier des séances
          </Link>
        </p>
      );
    } else if (e.geste === "reponse_avis") {
      const a = commission?.attenteReponse;
      geste = (
        <>
          {a ? (
            <div className="conflit">
              <b>
                {a.avis} · {a.instance}, séance du {formatDate(a.date)}
                {a.echeanceReponse ? ` · à répondre au plus tard le ${formatDate(a.echeanceReponse)}` : ""}
              </b>
              {a.motif ? <p style={{ margin: "4px 0 0" }}>{a.motif}</p> : null}
            </div>
          ) : null}
          <ReponseAvis numero={e.numero} etape={etape} lienPieces={`${adresse}?o=pieces`} />
        </>
      );
    } else if (e.geste === "evaluation" && e.maExpertise) {
      const m = e.maExpertise;
      const titulaire = f.organisationNom ?? f.demandeurNom ?? "le titulaire";
      geste = !m.declareLe ? (
        <>
          <p className="v-help" style={{ margin: 0 }}>
            Avant d&apos;ouvrir l&apos;évaluation, déclarez vos liens d&apos;intérêts. Un lien vous retire du dossier ; l&apos;agence désigne un autre expert.
          </p>
          <Declaration numero={e.numero} titulaire={titulaire} />
        </>
      ) : (
        <Rapport
          numero={e.numero}
          sections={e.parametre.instruction.sections_rapport}
          initial={{
            sections: Object.fromEntries(m.sections.map((s) => [s.code, { appreciation: s.appreciation, observation: s.observation }])),
            conclusion: m.conclusion,
            synthese: m.synthese ?? "",
          }}
        />
      );
    }
  }

  const attente = e.geste && !e.peutAgir ? LIBELLES_GESTE[e.geste] : null;
  const voie = e.voie;
  return (
    <section className="v-card boite hm" aria-label="Instruction">
      <div className="enc-d-h">
        <div>
          <div className="v-kicker">
            Instruction · passage {Math.min(e.passage, e.passagesMax)} sur {e.passagesMax}
          </div>
          <b>{e.geste ? LIBELLES_GESTE[e.geste] : f.ouverte ? f.ouverte.etape.libelle : "Instruction terminée"}</b>
        </div>
        {voie ? <span className="v-tag t-cours">Voie : {voie.libelle}</span> : null}
      </div>
      <Fait />
      {geste ? <div className="hm-g">{geste}</div> : attente && !actes ? <p className="v-help" style={{ margin: 0 }}>En attente : {attente.toLowerCase()}.</p> : null}
      {commission ? <Commission c={commission} agent={agent && interne} /> : null}
      {actes ? <Actes a={actes} numero={e.numero} etape={etape} jour={jour} fuseau={fuseau} /> : null}
      <Historique e={e} agent={interne} fuseau={fuseau} peutRetirer={peutRetirer} />
    </section>
  );
}
