import Link from "next/link";
import type { CSSProperties } from "react";
import { notFound } from "next/navigation";
import {
  ajouterEcartAction,
  approuverRapportAction,
  conclusionRapportAction,
  marquerDiscutesAction,
  modifierEcartAction,
  ouvrirRapportAction,
  relireRapportAction,
  remettrePreliminaireAction,
  renvoyerRapportAction,
  retirerEcartAction,
  verserConstatAction,
} from "@/app/actions/rapport";
import { Coquille } from "@/composants/coquille";
import { BoutonAction } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { periode } from "@/composants/inspection/commun";
import { GesteMotif } from "@/composants/inspection/gestes";
import { PresentsEtDocuments } from "@/composants/inspection/releve";
import { CLASSE_GRAVITE, FormulaireConclusion, FormulaireEcart, GesteDiscussion } from "@/composants/inspection/rapport";
import {
  exigerCompte,
  peutApprouverRapport,
  peutConduireSuites,
  peutEvaluerPlan,
  peutRedigerRapport,
  peutRelireRapport,
  peutSaisirReponsePlan,
  peutSignerCourrierInspection,
  peutSoumettreRapport,
  peutVoirInspection,
} from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, formatHorodatage, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { feriesDuPays, situation } from "@/modules/circuits/corbeille";
import { ficheMission } from "@/modules/inspection/missions";
import { referenceDeSlug, slugMission } from "@/modules/inspection/programmation";
import { constatsAVerser, ficheRapport, finInspection } from "@/modules/inspection/rapport";
import { presencesEtDocuments } from "@/modules/inspection/releve";
import { bilan, echeances, LIBELLES_STATUT_RAPPORT } from "@/modules/inspection/rapport-regles";
import {
  DIFFUSIONS,
  enClair,
  LIBELLES_DIFFUSION,
  LIBELLES_DOCUMENT_DELAI,
  LIBELLES_GRAVITE,
  delaiEnClair,
  type Gravite,
} from "@/modules/inspection/regles";
import { ficheSuites, suiviDuPlan, type FicheSuites } from "@/modules/inspection/suites";
import { libelle, nomenclatures } from "@/modules/referentiels/referentiels";
import { SuitesRapport } from "./suites";

export const metadata = { title: "Rapport d'inspection · SIRI" };

const FAITS: Record<string, string> = {
  ouvert: "Rapport ouvert : les écarts du relevé dont la référence est connue y sont versés.",
  verse: "Écart versé au rapport, inscrit au journal.",
  ajoute: "Écart ajouté au rapport, inscrit au journal.",
  modifie: "Écart modifié, inscrit au journal.",
  retire: "Écart retiré du rapport ; son contenu reste au journal.",
  discutes: "Écarts marqués comme discutés avec l'établissement.",
  enregistre: "Rapport enregistré.",
  preliminaire: "Rapport préliminaire remis, horodaté et inscrit au journal.",
  soumis: "Rapport soumis : sa conclusion est figée, le circuit de validation commence.",
  relu: "Rapport relu : il passe au directeur de l'inspection.",
  approuve: "Rapport approuvé : il ne change plus ; le niveau de risque de l'établissement est mis à jour.",
  renvoye: "Rapport renvoyé en rédaction, avec votre motif.",
  transmission: "Lettre de transmission préparée, avec le rapport joint : les PDF sont en cours de production ; la lettre attend la signature du directeur général.",
  signee: "Signature inscrite au journal.",
  diffuse: "Envoi inscrit : le rapport est diffusé. Inscrivez la réception de la lettre : le délai de réponse court à partir d'elle.",
  diffuse_recu: "Envoi et réception inscrits : le rapport est diffusé, le délai de réponse court.",
  recu: "Réception inscrite : le délai de réponse court.",
  evaluateur: "Évaluateur désigné, inscrit au journal.",
  prolonge: "Délai supplémentaire accordé : nouvelle échéance inscrite.",
  relance: "Relance inscrite : la lettre est en cours de production ; nouvelle échéance.",
  reponse: "Réponse de l'établissement enregistrée : l'évaluation commence.",
  avis: "Avis enregistré.",
  accepte: "Évaluation terminée : le plan d'actions est accepté.",
  complement: "Évaluation terminée : la demande d'information complémentaire est en cours de production ; nouvelle échéance.",
  cloture_preparee: "Lettre de clôture préparée : elle attend la signature du directeur général.",
  close: "Inspection close : la lettre de clôture est inscrite comme envoyée.",
};

const CLASSE_CONCLUSION = { fait: "t-fait", warn: "t-warn", crit: "t-alerte" } as const;
const NIVEAU_SITUATION: Record<string, string> = { crit: "crit", warn: "warn", cours: "", neutre: "", fait: "ok" };
const CLASSE_SITUATION: Record<string, string> = { crit: "t-alerte", warn: "t-warn", cours: "t-cours", neutre: "t-neutre", fait: "t-fait" };
const GESTES: Record<string, string> = {
  ouverture: "a ouvert le rapport",
  preliminaire: "a remis le rapport préliminaire",
  soumission: "a soumis le rapport",
  relecture: "a relu le rapport",
  approbation: "a approuvé le rapport",
  renvoi: "a renvoyé le rapport en rédaction",
  diffusion: "a diffusé le rapport",
};

export default async function Rapport({ params, searchParams }: { params: Promise<{ mission: string }>; searchParams: Promise<{ e?: string; fait?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutVoirInspection(compte)) notFound();
  const reference = referenceDeSlug((await params).mission);
  if (!reference) notFound();
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const m = await ficheMission(sql, reference);
  if (!m || m.statut !== "validee") notFound();
  const { e: choisi, fait } = await searchParams;
  const e = m.etablissements.find((x) => x.id === choisi) ?? m.etablissements[0];
  if (!e) notFound();
  const p = m.parametre.parametre;
  const slug = slugMission(m.reference);
  const equipe = m.equipe.map((x) => x.id);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const [r, aVerser, n, feries, fin, site] = await Promise.all([
    ficheRapport(sql, m.id, e.id),
    constatsAVerser(sql, m, e.id, infos.fuseau),
    nomenclatures(sql, ["categorie_etablissement", "texte_reference"]),
    feriesDuPays(sql),
    finInspection(sql, m, e.id, infos.fuseau),
    presencesEtDocuments(sql, m.id).then((x) => x.get(e.id) ?? { presences: [], documents: [] }),
  ]);
  const rediger = peutRedigerRapport(compte, equipe);
  const principal = peutSoumettreRapport(compte, equipe);
  const redaction = r?.statut === "redaction";
  const cache = { reference: m.reference, etablissement: e.id };
  const textes = n.texte_reference!.filter((x) => x.actif).map((x) => ({ code: x.code, libelle: x.libelle }));
  const ecartsCalcul = r?.ecarts ?? [];
  const { comptes, calculee } = bilan(p, ecartsCalcul.map((x) => x.gravite));
  const affichee = r && r.statut !== "redaction" ? r.conclusion! : p.mode === "motivee" && r?.conclusion ? r.conclusion : calculee;
  const conclusionDe = (code: string) => p.conclusions.find((c) => c.code === code);
  const statutProcedure = p.statuts.find((s) => s.conclusion === affichee);
  const nonDiscutes = ecartsCalcul.filter((x) => !x.discuteLe).map((x) => x.code);
  const critique = comptes.critiques > 0;
  const delais = echeances(p, m.type, critique, fin, feries);
  const signataire = aVerser.find((x) => x.discussion)?.discussion?.avec ?? "";
  const ecartForm = { arbre: p.arbre, textes, jour, inscriptionSansDiscussion: p.non_discute === "soumission" };
  const approuve = r?.statut === "approuve" || r?.statut === "diffuse";
  const [fs, suivi] = r && approuve ? await Promise.all([ficheSuites(sql, r.id), suiviDuPlan(sql, m, e.id, r.id, infos.fuseau)]) : [null, null];

  return (
    <Coquille compte={compte} pays={infos} actif="/inspection/missions" groupe="Inspection" titre={`Rapport · ${m.reference}`}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/inspection/missions">Missions</Link> · <Link href={`/inspection/missions/${slug}`}>{m.reference}</Link> · {m.type_libelle}
          </div>
          <h1 className="titre">Rapport d&apos;inspection</h1>
          <p className="v-help">
            <Link href={`/inspection/etablissements/${e.id}`}>{e.nom}</Link> · {libelle(n, "categorie_etablissement", e.categorie)}
            {e.commune ? ` · ${e.commune}` : ""} · {periode(m.debut, m.fin)} · réglages d&apos;inspection, version {m.parametre.numero}
          </p>
        </div>
        <div className="mis-etat">
          {r ? <span className={`v-tag ${r.statut === "approuve" || r.statut === "diffuse" ? "t-fait" : r.statut === "redaction" ? "t-cours" : "t-warn"}`}>{LIBELLES_STATUT_RAPPORT[r.statut]}</span> : null}
        </div>
      </div>
      {fait && FAITS[fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[fait]}
        </p>
      ) : null}

      {m.etablissements.length > 1 ? (
        <nav className="chips rp-etabs" aria-label="Établissement">
          {m.etablissements.map((x) => (
            <Link key={x.id} className="chip" aria-pressed={x.id === e.id} href={`/inspection/missions/${slug}/rapport?e=${x.id}`}>
              {x.nom}
            </Link>
          ))}
        </nav>
      ) : null}

      {!r ? (
        <div className="v-card boite vide-c">
          <Icone n="fichier" s={22} />
          <div>
            <b>{m.debut > jour ? `Inspection prévue ${m.debut === m.fin ? `le ${formatDate(m.debut)}` : `du ${periode(m.debut, m.fin)}`}` : "Rapport à ouvrir"}</b>
            <div className="v-help">
              Le rapport se remplit au retour du site, avec les constats et les photos de la tablette.
              {aVerser.length ? ` ${pluriel(aVerser.length, "écart relevé")} ${aVerser.length > 1 ? "attendent" : "attend"} d'y être ${aVerser.length > 1 ? "versés" : "versé"}.` : ""}
            </div>
          </div>
          {rediger ? <BoutonAction action={ouvrirRapportAction} cache={cache} libelle="Ouvrir le rapport" classe="v-btn sm" /> : null}
        </div>
      ) : (
        <>
          {r.motifRenvoi && redaction ? (
            <section className="v-card par-s mis-val a_revoir">
              <h2 className="cal-h">Renvoyé en rédaction</h2>
              <p className="mis-motif">{r.motifRenvoi}</p>
            </section>
          ) : null}

          <div className="grille3 delais">
            {delais.map((d) => {
              const faitLe = d.document === "preliminaire" ? r.preliminaire?.le : d.document === "rapport" ? r.approuve?.le : null;
              const fige = r.statut === "approuve" || r.statut === "diffuse";
              const s = faitLe
                ? { niveau: "fait", reste: `fait le ${formatHorodatage(faitLe, infos.fuseau).slice(0, 10)}` }
                : fige && d.document === "preliminaire"
                  ? { niveau: "neutre", reste: "non remis" }
                  : situation(d.le, jour, feries);
              return (
                <div className="v-card boite" key={d.document}>
                  <div className="v-kicker">{LIBELLES_DOCUMENT_DELAI[d.document]}</div>
                  <div className="rp-d">
                    <span className={`v-tag ${CLASSE_SITUATION[s.niveau]}`}>{s.reste}</span>
                  </div>
                  <div className={`barre ${NIVEAU_SITUATION[s.niveau]}`}>
                    <i style={{ width: `${faitLe ? 100 : s.niveau === "neutre" ? 0 : Math.max(4, Math.min(100, avancement(fin, d.le, jour)))}%` }} />
                  </div>
                  <div className="v-help rp-d">
                    {delaiEnClair(d.delai)}
                    {critique ? " (écart critique)" : ""} · échéance le {formatDate(d.le)}
                  </div>
                  {d.document === "preliminaire" && !r.preliminaire && principal && !fige ? (
                    <BoutonAction action={remettrePreliminaireAction} cache={cache} libelle="Remettre le préliminaire" classe="v-btn ghost sm" />
                  ) : null}
                </div>
              );
            })}
          </div>

          <div className="deux">
            <div className="g">
              <section className="sec" id="ecarts">
                <div className="sec-h">
                  <div>
                    <div className="v-kicker">Fin de l&apos;inspection : {formatDate(fin)}</div>
                    <h2>Écarts relevés</h2>
                  </div>
                  {redaction && rediger ? (
                    <details className="rp-aj">
                      <summary className="v-btn ghost sm">
                        <Icone n="plus" s={16} /> Ajouter un écart
                      </summary>
                      <div className="v-card boite">
                        <FormulaireEcart action={ajouterEcartAction} cache={cache} {...ecartForm} initial={{}} graviteTerrain={null} bouton="Ajouter l'écart" />
                      </div>
                    </details>
                  ) : null}
                </div>
                {redaction && rediger && nonDiscutes.length ? (
                  <div className="v-card boite rp-alerte">
                    <p>
                      <b>{nonDiscutes.join(", ")}</b> {nonDiscutes.length > 1 ? "n'ont pas été discutés" : "n'a pas été discuté"} avec l&apos;établissement : un manquement non discuté ne peut figurer au rapport.
                    </p>
                    <GesteDiscussion action={marquerDiscutesAction} cache={cache} jour={jour} avec={signataire} />
                  </div>
                ) : null}
                {r.ecarts.length ? (
                  <div className="ec-l">
                    {r.ecarts.map((x, i) => (
                      <article key={x.id} className="v-card boite ec" style={{ "--i": i } as CSSProperties}>
                        <div className="ec-h">
                          <span className={`ec-k ${LIBELLES_GRAVITE[x.gravite]}`}>{x.code}</span>
                          <span className={`v-tag ${CLASSE_GRAVITE[x.gravite]}`}>{LIBELLES_GRAVITE[x.gravite]}</span>
                          <span className="v-help">
                            {x.texteLibelle}
                            {x.article ? `, ${x.article}` : ""}
                          </span>
                          <span className="esp" />
                          {x.discuteLe ? null : <span className="v-tag t-warn">Non discuté</span>}
                        </div>
                        <p className="ec-t">{x.constat}</p>
                        <p className="v-help rp-meta">
                          {x.proposeePar === "releve" ? "Relevé sur le terrain" : "Gravité proposée par l'arbre"}
                          {x.gravite !== x.graviteProposee ? ` (${LIBELLES_GRAVITE[x.graviteProposee].toLowerCase()}), retenue ${LIBELLES_GRAVITE[x.gravite].toLowerCase()} : ${x.motifGravite}` : ""}
                          {x.discuteLe ? ` · discuté le ${formatDate(x.discuteLe)} avec ${x.discuteAvec}` : ""}
                        </p>
                        {x.photos.length ? (
                          <div className="rp-ph">
                            {x.photos.map((ph, k) => (
                              <a key={ph.id} className="chip" href={`/api/inspection/photos/${ph.id}`} target="_blank" rel="noreferrer">
                                <Icone n="trombone" s={14} /> Photo {k + 1} · {formatHorodatage(ph.prisLe, infos.fuseau).slice(11)}
                              </a>
                            ))}
                          </div>
                        ) : null}
                        {redaction && rediger ? (
                          <div className="rp-g">
                            <details className="ddo-x">
                              <summary>Modifier…</summary>
                              <div className="ddo-f">
                                <FormulaireEcart
                                  action={modifierEcartAction}
                                  cache={{ ...cache, ecart: x.id }}
                                  {...ecartForm}
                                  initial={{
                                    texte: x.texte,
                                    article: x.article,
                                    constat: x.constat,
                                    reponses: x.reponses,
                                    gravite: x.gravite,
                                    motif_gravite: x.motifGravite ?? "",
                                    discute: Boolean(x.discuteLe),
                                    discute_le: x.discuteLe ?? undefined,
                                    discute_avec: x.discuteAvec ?? "",
                                  }}
                                  graviteTerrain={x.proposeePar === "releve" ? x.graviteProposee : null}
                                  bouton="Enregistrer l'écart"
                                />
                              </div>
                            </details>
                            <BoutonAction action={retirerEcartAction} cache={{ ...cache, ecart: x.id }} libelle="Retirer" titre={`Retirer l'écart ${x.code}`} classe="v-btn ghost sm" />
                          </div>
                        ) : null}
                      </article>
                    ))}
                  </div>
                ) : (
                  <p className="v-help">Aucun écart au rapport.</p>
                )}
              </section>

              {aVerser.length && redaction ? (
                <section className="sec">
                  <div className="sec-h">
                    <div>
                      <div className="v-kicker">Relevé de terrain</div>
                      <h2>À verser au rapport</h2>
                    </div>
                  </div>
                  <p className="v-help">Ces écarts du relevé attendent une référence opposable{p.non_discute === "inscription" ? " ou la trace de leur discussion avec l'établissement" : ""} avant d&apos;entrer au rapport.</p>
                  <div className="ec-l">
                    {aVerser.map((x) => (
                      <article key={x.constatId} className="v-card boite ec">
                        <div className="ec-h">
                          <span className={`v-tag ${CLASSE_GRAVITE[x.gravite]}`}>{LIBELLES_GRAVITE[x.gravite]}</span>
                          <b>{x.libelle}</b>
                          <span className="v-help">{x.reference ? `grille : ${x.reference}` : "sans référence dans la grille"}</span>
                        </div>
                        <p className="ec-t">{x.constat}</p>
                        {rediger ? (
                          <details className="ddo-x">
                            <summary>Verser au rapport…</summary>
                            <div className="ddo-f">
                              <FormulaireEcart
                                action={verserConstatAction}
                                cache={{ ...cache, constat_id: x.constatId }}
                                {...ecartForm}
                                initial={{
                                  texte: x.suggestion?.texte,
                                  article: x.suggestion?.article ?? x.reference,
                                  constat: x.constat,
                                  gravite: x.gravite,
                                  discute: Boolean(x.discussion),
                                  discute_le: x.discussion?.le,
                                  discute_avec: x.discussion?.avec,
                                }}
                                graviteTerrain={x.gravite}
                                bouton="Verser l'écart"
                              />
                            </div>
                          </details>
                        ) : null}
                      </article>
                    ))}
                  </div>
                </section>
              ) : null}

              {site.presences.length || site.documents.length ? (
                <section className="sec" id="presents">
                  <div className="sec-h">
                    <div>
                      <div className="v-kicker">Relevé de terrain</div>
                      <h2>Présents et documents demandés</h2>
                    </div>
                  </div>
                  <p className="v-help">
                    Repris dans le rapport. Un accès refusé à un document ou une rétention est un écart en soi : versez-le au rapport avec sa référence.
                  </p>
                  <div className="v-card boite">
                    <PresentsEtDocuments
                      presences={site.presences}
                      documents={site.documents}
                      fuseau={infos.fuseau}
                      refus={
                        redaction && rediger
                          ? (d) => (
                              <details className="ddo-x">
                                <summary>Verser comme écart…</summary>
                                <div className="ddo-f">
                                  <FormulaireEcart
                                    action={ajouterEcartAction}
                                    cache={cache}
                                    {...ecartForm}
                                    initial={{ constat: `Accès refusé au document demandé « ${d.intitule} »${d.etat?.observation ? ` : ${d.etat.observation}` : "."}` }}
                                    graviteTerrain={null}
                                    bouton="Ajouter l'écart"
                                  />
                                </div>
                              </details>
                            )
                          : undefined
                      }
                    />
                  </div>
                </section>
              ) : null}
            </div>

            <div className="d">
              <div className="v-card boite concl">
                <div className="v-kicker">{redaction ? (p.mode === "calculee" ? "Conclusion calculée" : "Conclusion") : "Conclusion"}</div>
                <div className="concl-n">
                  {(
                    [
                      ["critique", comptes.critiques],
                      ["majeur", comptes.majeurs],
                      ["mineur", comptes.mineurs],
                    ] as [Gravite, number][]
                  ).map(([g, v]) => (
                    <div key={g} className={v ? `on ${LIBELLES_GRAVITE[g]}` : ""}>
                      <b className="v-num">{v}</b>
                      <small>{LIBELLES_GRAVITE[g]}</small>
                    </div>
                  ))}
                </div>
                <div>
                  <span className={`v-tag ${CLASSE_CONCLUSION[conclusionDe(affichee)?.niveau ?? "warn"]}`}>{conclusionDe(affichee)?.libelle ?? affichee}</span>
                </div>
                {statutProcedure ? (
                  <p className="v-help">
                    {statutProcedure.libelle}
                    {statutProcedure.suite ? ` · suite : ${statutProcedure.suite}` : ""}
                  </p>
                ) : null}
                <p className="v-help">{enClair(p).join(" ; ")}.</p>
                {r.statut !== "redaction" && r.conclusionCalculee && r.conclusion !== r.conclusionCalculee ? (
                  <p className="v-help">Conclusion calculée : {conclusionDe(r.conclusionCalculee)?.libelle ?? r.conclusionCalculee}.</p>
                ) : null}
                {redaction ? (
                  rediger ? (
                    <FormulaireConclusion
                      action={conclusionRapportAction}
                      cache={cache}
                      mode={p.mode}
                      conclusions={p.conclusions.map((c) => ({ code: c.code, libelle: c.libelle }))}
                      calculee={calculee}
                      niveaux={p.risque.niveaux.map((x) => ({ code: x.code, libelle: x.libelle }))}
                      diffusions={DIFFUSIONS.map((d) => ({ code: d, libelle: LIBELLES_DIFFUSION[d] }))}
                      initial={{ observations: r.observations, niveau_risque: r.niveauRisque ?? "", diffusion: r.diffusion, conclusion: r.conclusion ?? "", motivation: r.motivation }}
                      soumettre={principal}
                      bloquants={nonDiscutes.length ? [`${nonDiscutes.join(", ")} : discussion avec l'établissement à tracer.`] : []}
                    />
                  ) : (
                    <p className="v-help">Rapport en cours de rédaction par {m.equipe[0]?.nom}.</p>
                  )
                ) : (
                  <>
                    {r.motivation ? <blockquote className="motif">{r.motivation}</blockquote> : null}
                    <dl className="defs-l">
                      <dt>Risque</dt>
                      <dd>{p.risque.niveaux.find((x) => x.code === r.niveauRisque)?.libelle ?? "—"}</dd>
                      <dt>Diffusion</dt>
                      <dd>{LIBELLES_DIFFUSION[r.diffusion]}</dd>
                      {r.observations ? (
                        <>
                          <dt>Observations</dt>
                          <dd className="rp-obs">{r.observations}</dd>
                        </>
                      ) : null}
                    </dl>
                  </>
                )}
              </div>

              <Circuit
                r={r}
                relecture={p.rapport.relecture}
                fuseau={infos.fuseau}
                cache={cache}
                relire={peutRelireRapport(compte)}
                approuver={peutApprouverRapport(compte)}
                fs={fs}
              />

              <section className="v-card boite">
                <div className="v-kicker">Historique</div>
                <ol className="rp-h">
                  {r.historique.map((h, k) => (
                    <li key={k}>
                      <b>{h.par}</b> {GESTES[h.geste] ?? h.geste}
                      <span className="v-help"> · {formatHorodatage(h.le, infos.fuseau)}</span>
                      {h.motif ? <blockquote className="motif">{h.motif}</blockquote> : null}
                    </li>
                  ))}
                </ol>
                <p className="v-help">Chaque geste garde une copie du rapport et de ses écarts, et s&apos;inscrit au journal.</p>
              </section>
            </div>
          </div>

          {approuve && suivi ? (
            <SuitesRapport
              r={r}
              fs={fs}
              p={p}
              equipe={m.equipe.map((x) => ({ id: x.id, nom: x.nom }))}
              cache={cache}
              jour={jour}
              fuseau={infos.fuseau}
              categorie={e.categorie}
              suivi={suivi}
              droits={{
                conduire: peutConduireSuites(compte, equipe),
                saisir: fs ? peutSaisirReponsePlan(compte, equipe, fs.evaluateur.id) : false,
                evaluer: fs ? peutEvaluerPlan(compte, fs.evaluateur.id) : false,
                signer: peutSignerCourrierInspection(compte),
                directeur: peutApprouverRapport(compte),
              }}
            />
          ) : null}
        </>
      )}
    </Coquille>
  );
}

/** Part écoulée du délai, en pourcentage (barre des cartes de délai). */
function avancement(depuis: string, echeance: string, jour: string): number {
  const t = (x: string) => Date.parse(`${x}T00:00:00Z`);
  const total = t(echeance) - t(depuis);
  return total > 0 ? ((t(jour) - t(depuis)) / total) * 100 : 100;
}

function Circuit({
  r,
  relecture,
  fuseau,
  cache,
  relire,
  approuver,
  fs,
}: {
  r: NonNullable<Awaited<ReturnType<typeof ficheRapport>>>;
  relecture: boolean;
  fuseau: string;
  cache: Record<string, string>;
  relire: boolean;
  approuver: boolean;
  fs: FicheSuites | null;
}) {
  const lettre = fs?.courriers.find((l) => l.nature === "transmission");
  const pas = [
    { t: "Soumission par l'inspecteur principal", g: r.soumis },
    ...(relecture ? [{ t: "Relecture du chef de service", g: r.relu }] : []),
    { t: "Approbation du directeur de l'inspection", g: r.approuve },
    { t: "Lettre de transmission (directeur général)", g: lettre?.signee ? { le: lettre.signee.le, par: lettre.signee.par } : null, jour: true },
    { t: "Diffusion à l'établissement", g: lettre?.envoi ? { le: lettre.envoi.le, par: lettre.envoi.par } : null, jour: true },
  ];
  const courant = pas.findIndex((x) => !x.g);
  const peutRelire = relire && relecture && r.statut === "soumis";
  const peutApprouver = approuver && (r.statut === "relu" || (r.statut === "soumis" && !relecture));
  const peutRenvoyer = (relire && r.statut === "soumis") || (approuver && (r.statut === "soumis" || r.statut === "relu"));
  return (
    <section className="v-card boite">
      <div className="v-kicker">Circuit du rapport</div>
      <ol className="pa-p rp-cir">
        {pas.map((x, i) => (
          <li key={x.t} className={x.g ? "f" : i === courant && r.statut !== "redaction" ? "c" : ""}>
            <i>{x.g ? <Icone n="check" s={12} w={3} /> : i + 1}</i>
            <span>
              {x.t}
              {x.g ? (
                <small className="v-help">
                  {" "}
                  · {x.g.par}, {"jour" in x && typeof x.g.le === "string" ? formatDate(x.g.le) : formatHorodatage(x.g.le, fuseau)}
                </small>
              ) : null}
            </span>
          </li>
        ))}
      </ol>
      {r.statut === "redaction" ? <p className="v-help">En rédaction : l&apos;inspecteur principal soumet quand les écarts sont discutés et la conclusion motivée.</p> : null}
      {peutRelire || peutApprouver ? (
        <div className="cir-p">
          {peutRelire ? <BoutonAction action={relireRapportAction} cache={cache} libelle="Relu, transmettre au directeur" classe="v-btn sm" /> : null}
          {peutApprouver ? <BoutonAction action={approuverRapportAction} cache={cache} libelle="Approuver le rapport" classe="v-btn sm" /> : null}
        </div>
      ) : null}
      {peutRenvoyer ? (
        <GesteMotif action={renvoyerRapportAction} cache={cache} resume="Renvoyer en rédaction…" aide="Le rapport revient à l'équipe, qui le reprend puis le soumet de nouveau." bouton="Renvoyer le rapport" />
      ) : null}
      {r.statut === "approuve" ? <p className="v-help">Approuvé : le rapport ne change plus. La lettre de transmission et la diffusion suivent (plus bas, « Plan d&apos;actions »).</p> : null}
      {r.statut === "diffuse" ? <p className="v-help">Diffusé à l&apos;établissement : le plan d&apos;actions suit.</p> : null}
    </section>
  );
}
