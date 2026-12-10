import Link from "next/link";
import { notFound } from "next/navigation";
import {
  annulerMesureAction,
  cloreSignalAction,
  constaterMesureAction,
  constatSignalAction,
  deciderMesureAction,
  designerPiloteAction,
  detacherCasSignalAction,
  rattacherCasSignalAction,
  reprendreSignalAction,
  retirerSaisineSignalAction,
  saisirInstanceSignalAction,
  surveillerSignalAction,
  validerSignalAction,
} from "@/app/actions/vigilance-signaux";
import { Avatar } from "@/composants/avatar";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { Geste } from "@/composants/inspection/suites";
import { exigerCompte, peutRedigerAlerte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { articles } from "@/modules/homologation/commission-regles";
import { STATUTS_AUTORISATION, type StatutAutorisation } from "@/modules/referentiels/referentiels";
import { LIBELLES_ETAT_CAS, NIVEAU_ETAT_CAS, slugCas } from "@/modules/vigilance/cas-regles";
import { LIBELLES_EFFET_MESURE } from "@/modules/vigilance/regles";
import { ficheSignal, pilotesAuChoix, type FicheSignal, type GesteSignalLu, type MesureLue } from "@/modules/vigilance/signaux";
import {
  JALONS_SIGNAL,
  jalonDuSignal,
  LIBELLES_CONCLUSION_SIGNAL,
  LIBELLES_ETAT_SIGNAL,
  LIBELLES_ORIGINE_SIGNAL,
  prochainPoint,
  slugSignal,
  TAG_ETAT_SIGNAL,
  type ConclusionSignal,
  type OrigineSignal,
} from "@/modules/vigilance/signaux-regles";

// Fiche d'un signal (VIG-07, SUR-02) : où il en est, le constat de son
// pilote, les cas qui le fondent, l'avis des instances saisies, les mesures
// décidées et leur mise en œuvre, et ce que le pilote peut en faire. Les
// gestes et leurs droits viennent de modules/vigilance/signaux.ts.

export const metadata = { title: "Signal · SIRI" };

const FAITS: Record<string, string> = {
  ouvert: "Signal ouvert et numéroté, inscrit au journal. Son pilote le valide d'abord : est-ce bien un signal ?",
  pilote: "Pilote désigné, inscrit au journal : il est prévenu.",
  valide: "Signal validé, inscrit au journal : l'analyse commence.",
  constat: "Constat enregistré, inscrit au journal ; la version précédente reste à l'historique.",
  surveillance: "Surveillance prolongée, inscrite au journal : vous serez prévenu le jour du prochain point.",
  reprise: "Analyse reprise, inscrite au journal.",
  saisine: "Signal soumis à l'instance, inscrit au journal : son secrétariat l'inscrira à une séance.",
  saisine_retiree: "Saisine retirée, avec votre motif, inscrite au journal : l'analyse reprend.",
  mesure: "Mesure décidée, inscrite au journal. Une suspension ou un retrait d'AMM est signalé à l'homologation, qui ouvre le dossier.",
  mesure_appliquee: "Mise en œuvre constatée, inscrite au journal.",
  mesure_annulee: "Mesure annulée, avec votre motif, inscrite au journal.",
  rattache: "Cas rattaché au signal, inscrit au journal.",
  detache: "Rattachement défait, avec votre motif, inscrit au journal.",
  clos: "Signal clos, inscrit au journal : il ne change plus.",
};

const i = (k: number) => ({ "--i": k }) as React.CSSProperties;

/** « du CTVPS », « au CTVPS » : d'après le sigle et le nom inscrits avec le geste. */
function instanceDe(d: Record<string, unknown>): { de: string; a: string } {
  return d.instance ? articles({ sigle: String(d.instance), libelle: d.nom ? String(d.nom) : null }) : { de: "de l'instance", a: "à l'instance" };
}

function phrase(g: GesteSignalLu): string {
  const d = g.details;
  switch (g.nature) {
    case "ouverture": {
      const cas = Array.isArray(d.cas) ? d.cas.length : 0;
      return `a ouvert le signal : ${LIBELLES_ORIGINE_SIGNAL[d.origine as OrigineSignal]?.toLowerCase() ?? String(d.origine)}${cas ? `, ${cas} cas` : ""}`;
    }
    case "pilote":
      return `a confié le signal à ${g.cible ?? "un autre pilote"}`;
    case "validation":
      return "a validé le signal : l'analyse commence";
    case "analyse":
      return "a mis à jour le constat";
    case "rattachement":
      return `a rattaché le cas ${String(d.cas ?? "")}`;
    case "detachement":
      return `a défait le rattachement du cas ${String(d.cas ?? "")}`;
    case "surveillance":
      return `a prolongé la surveillance jusqu'au ${formatDate(String(d.revoir_le ?? ""))}`;
    case "reprise":
      return "a repris l'analyse";
    case "saisine":
      return `a soumis le signal ${instanceDe(d).a}`;
    case "saisine_retiree":
      return `a retiré la saisine ${instanceDe(d).de}`;
    case "inscription":
      return `a inscrit le signal à la séance ${instanceDe(d).de} du ${formatDate(String(d.date ?? ""))}`;
    case "report":
      return `a retiré le signal de l'ordre du jour ${instanceDe(d).de}${d.date ? ` du ${formatDate(String(d.date))}` : ""}`;
    case "avis_comite":
      return `a transmis l'avis ${instanceDe(d).de} du ${formatDate(String(d.date ?? ""))} : ${String(d.libelle ?? d.classification ?? "")}`;
    case "mesure":
      return `a décidé : ${String(d.libelle ?? "")}${d.autorisation ? ` (AMM ${String(d.autorisation)})` : ""}${d.echeance ? `, avant le ${formatDate(String(d.echeance))}` : ""}`;
    case "transmission":
      return `a ouvert le dossier ${String(d.dossier ?? "")} à l'homologation (${String(d.libelle ?? "")})`;
    case "mesure_appliquee":
      return `a constaté la mise en œuvre : ${String(d.libelle ?? "")}`;
    case "mesure_annulee":
      return `a annulé la mesure : ${String(d.libelle ?? "")}`;
    case "escalade":
      return d.delai === "surveillance" ? "a signalé que le point de surveillance est atteint" : `a signalé le retard de la mesure « ${String(d.libelle ?? "")} »`;
    case "cloture":
      return `a clos le signal : ${LIBELLES_CONCLUSION_SIGNAL[d.conclusion as ConclusionSignal]?.toLowerCase() ?? String(d.conclusion)}`;
    default:
      return g.nature;
  }
}

function Mesure({ m, f, jour, quand }: { m: MesureLue; f: FicheSignal; jour: string; quand: (d: Date) => string }) {
  const cache = { signal: f.numero, mesure: m.id };
  const ouverte = !m.appliqueeLe && !m.annuleeLe;
  const amm = m.autorisation;
  return (
    <article className={`vig-ms${m.annuleeLe ? " vig-old" : ""}`}>
      <div className="vig-ih">
        <b>{m.libelle}</b>
        {m.appliqueeLe ? (
          <span className="v-tag t-fait">Mise en œuvre</span>
        ) : m.annuleeLe ? (
          <span className="v-tag t-neutre">Annulée</span>
        ) : m.echeance && m.echeance < jour ? (
          <span className="v-tag t-alerte">En retard</span>
        ) : (
          <span className="v-tag t-warn">À mettre en œuvre</span>
        )}
      </div>
      <p className="vig-q">{m.description}</p>
      <dl className="defs">
        <dt>Nature</dt>
        <dd>{LIBELLES_EFFET_MESURE[m.effet]}</dd>
        {amm ? (
          <>
            <dt>AMM visée</dt>
            <dd>
              {amm.numero} · {(STATUTS_AUTORISATION[amm.statut as StatutAutorisation] ?? amm.statut).toLowerCase()}
            </dd>
          </>
        ) : null}
        {m.echeance ? (
          <>
            <dt>Échéance</dt>
            <dd>{formatDate(m.echeance)}</dd>
          </>
        ) : null}
        <dt>Décidée</dt>
        <dd>
          {quand(m.decideeLe)}, par {m.decideePar}
        </dd>
        {m.dossier ? (
          <>
            <dt>Homologation</dt>
            <dd>
              <Link href={`/dossiers/${m.dossier.numero}`} className="lien">
                Dossier {m.dossier.numero}
              </Link>
              {m.dossier.statut === "en_cours" ? " · en cours" : ""}
            </dd>
          </>
        ) : null}
      </dl>
      {m.appliqueeLe ? (
        <div className="vig-motif">
          Constatée le {quand(m.appliqueeLe)}
          {m.appliqueePar ? ` par ${m.appliqueePar}` : ""} : {m.bilan}
        </div>
      ) : m.annuleeLe ? (
        <div className="vig-motif">
          Annulée le {quand(m.annuleeLe)} : {m.motifAnnulation}
        </div>
      ) : null}
      {ouverte && m.effet !== "suivi" && !m.dossier ? (
        f.droits.ouvrirMesureAmm && amm ? (
          <div className="cir-p">
            <Link className="v-btn sm" href={`/dossiers/mesure?autorisation=${amm.id}&signal=${m.id}`}>
              <Icone n="tampon" s={15} w={2} />
              Ouvrir la mesure sur l&apos;AMM
            </Link>
          </div>
        ) : (
          <p className="v-help">L&apos;homologation est prévenue : elle ouvre le dossier de la mesure ; l&apos;acte prend effet à sa signature.</p>
        )
      ) : null}
      {ouverte && f.droits.piloter ? (
        <div className="sgn-g">
          {m.effet === "suivi" || m.enPlace ? (
            <Geste
              action={constaterMesureAction}
              cache={cache}
              resume="Constater la mise en œuvre…"
              champs={[{ t: "texte", nom: "bilan", libelle: "Ce qui a été constaté", requis: true, lignes: 2, max: 2000 }]}
              bouton="Constater"
            />
          ) : (
            <p className="v-help">La mise en œuvre se constate quand l&apos;AMM a changé de statut, à la signature de l&apos;acte.</p>
          )}
          <Geste
            action={annulerMesureAction}
            cache={cache}
            resume="Annuler la mesure…"
            champs={[{ t: "texte", nom: "motif", libelle: "Motif", requis: true, lignes: 2, max: 500 }]}
            bouton="Annuler la mesure"
          />
        </div>
      ) : null}
    </article>
  );
}

export default async function Signal({ params, searchParams }: { params: Promise<{ signal: string }>; searchParams: Promise<{ fait?: string }> }) {
  const compte = await exigerCompte("agents");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  let f: FicheSignal;
  try {
    f = await ficheSignal(sql, compte, (await params).signal);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const fait = (await searchParams).fait;
  const jour = aujourdhui(new Date(), infos.fuseau);
  const quand = (d: Date) => formatHorodatage(d, infos.fuseau);
  const d = f.droits;
  const cache = { signal: f.numero };
  const rang = jalonDuSignal(f.etat);
  const pilotes = d.designer ? await pilotesAuChoix(sql, jour) : [];
  const point = prochainPoint(jour, f.parametre.signaux.surveillance_mois);
  const seule = f.instances.length === 1 ? articles(f.instances[0]!) : null;
  const requise = f.parametre.signaux.avis_prealable ? f.instances.find((x) => x.code === f.parametre.signaux.avis_prealable) : undefined;
  const jalonAvis = requise ? `Avis ${articles(requise).de}` : seule ? `Avis ${seule.de}` : JALONS_SIGNAL[3];
  const mesuresOuvertes = f.mesures.filter((m) => !m.appliqueeLe && !m.annuleeLe);
  // Inscrit à une séance, le signal attend l'avis : seul le secrétariat peut le retirer de l'ordre du jour.
  const inscription = f.comite.saisine?.inscription ?? null;
  const cloreEmpeche = inscription
    ? `Le signal est inscrit à la séance du ${formatDate(inscription.date)} : il attend l'avis ${articles(f.comite.saisine!.instance).de}. Pour le clore avant, le secrétariat le retire d'abord de l'ordre du jour.`
    : d.cloreEmpeche;
  const decision = d.valider || d.surveiller || d.reprendre || d.saisir || d.decider || d.clore || d.deciderEmpeche || d.cloreEmpeche;

  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/signaux" groupe="Vigilance" titre={f.numero}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/vigilance/signaux">Signaux et mesures</Link> · {f.numero} · ouvert le {quand(f.ouvertLe)}
          </div>
          <h1 className="titre">{f.titre}</h1>
          <p className="v-help">
            {f.produit}
            {f.titulaire ? ` · ${f.titulaire}` : ""} · {f.effet}
            {f.codeMeddra ? ` (MedDRA ${f.codeMeddra})` : ""}
          </p>
        </div>
        <div className="mis-etat">
          <span className={`v-tag ${TAG_ETAT_SIGNAL[f.etat]}`}>{LIBELLES_ETAT_SIGNAL[f.etat]}</span>
          {f.saisine ? <span className="v-tag t-cours">{f.saisine === "inscrit" ? "Inscrit à une séance" : "Saisine en attente"}</span> : null}
          {f.etat === "surveillance" && f.revoirLe ? (
            <span className={`v-tag ${f.revoirLe <= jour ? "t-alerte" : "t-neutre"}`}>Prochain point le {formatDate(f.revoirLe)}</span>
          ) : null}
          {f.conclusion ? <span className={`v-tag ${f.conclusion === "confirme" ? "t-alerte" : "t-neutre"}`}>{LIBELLES_CONCLUSION_SIGNAL[f.conclusion]}</span> : null}
          {peutRedigerAlerte(compte) ? (
            <Link className="v-btn ghost sm" href={`/vigilance/alertes/nouvelle?signal=${encodeURIComponent(slugSignal(f.numero))}`}>
              <Icone n="alerte" s={15} /> Émettre une alerte qualité
            </Link>
          ) : null}
        </div>
      </div>
      {fait && FAITS[fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[fait]}
        </p>
      ) : null}

      <ol className="ses-e jal sgn-j" aria-label="Avancement">
        {JALONS_SIGNAL.map((t, k) => {
          // Passé sans avis d'aucune instance : l'étape est franchie, mais dite telle quelle.
          const sansAvis = k === 3 && rang > 3 && !f.comite.saisines.some((x) => x.avis);
          const libelle = sansAvis ? "Sans avis d'instance" : k === 3 ? jalonAvis : k === 2 && f.etat === "surveillance" ? "Surveillance" : t;
          const fini = f.etat === "clos" || k < rang;
          return (
            <li key={t} className={fini ? "f" : k === rang ? "c" : ""}>
              <i>{fini ? <Icone n="check" s={12} w={3} /> : k + 1}</i>
              {libelle}
            </li>
          );
        })}
      </ol>

      <div className="mis-g">
        <div className="vig-d">
          <section className="v-card par-s">
            <h2 className="cal-h">Analyse</h2>
            {f.constat ? <div className="vig-motif">{f.constat}</div> : <p className="v-help">Aucun constat encore : le pilote le rédige au fil de l&apos;analyse.</p>}
            {d.constat ? (
              <Geste
                action={constatSignalAction}
                cache={cache}
                resume={f.constat ? "Mettre à jour le constat…" : "Rédiger le constat…"}
                aide="Chaque version reste à l'historique du signal ; les membres de l'instance saisie lisent la dernière."
                champs={[{ t: "texte", nom: "constat", libelle: "Constat", requis: true, lignes: 5, max: 8000, defaut: f.constat ?? "" }]}
                bouton="Enregistrer le constat"
              />
            ) : null}
          </section>

          <section className="v-card par-s">
            <h2 className="cal-h">Cas liés ({f.cas.length})</h2>
            {f.cas.length ? (
              <ul className="vig-pr">
                {f.cas.map((x) => (
                  <li key={x.numero}>
                    <Link href={`/vigilance/cas/${slugCas(x.numero)}`}>
                      <b>{x.numero}</b>
                    </Link>{" "}
                    <span className={`v-tag ${NIVEAU_ETAT_CAS[x.etat]}`}>{LIBELLES_ETAT_CAS[x.etat]}</span>{" "}
                    {x.grave ? <span className="v-tag t-alerte">Grave</span> : null}
                    <div className="vig-ef">{x.effet}</div>
                    <div className="v-help">
                      {x.produit} · reçu le {quand(x.recuLe)} · rattaché le {quand(x.rattacheLe)}
                      {x.rattachePar ? ` par ${x.rattachePar}` : ""}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="v-help">Aucun cas rattaché. Les cas se rattachent ici, ou depuis leur fiche.</p>
            )}
            {d.rattacher ? (
              <div className="sgn-g">
                <Geste
                  action={rattacherCasSignalAction}
                  cache={cache}
                  resume="Rattacher un cas…"
                  aide="Un cas valide (trié), en cours ou clos ; le pilote est prévenu quand un autre agent rattache un cas."
                  champs={[{ t: "texte", nom: "cas", libelle: "Numéro du cas", requis: true, lignes: 1, max: 40, indication: "VIG 2026-0003" }]}
                  bouton="Rattacher"
                />
                {f.cas.length ? (
                  <Geste
                    action={detacherCasSignalAction}
                    cache={cache}
                    resume="Défaire un rattachement…"
                    champs={[
                      { t: "choix", nom: "cas", libelle: "Cas", requis: true, options: f.cas.map((x) => ({ code: x.numero, libelle: x.numero })) },
                      { t: "texte", nom: "motif", libelle: "Motif", requis: true, lignes: 2, max: 500 },
                    ]}
                    bouton="Défaire"
                  />
                ) : null}
              </div>
            ) : null}
          </section>
        </div>

        <div className="vig-d">
          <section className="v-card par-s">
            <h2 className="cal-h">Le signal</h2>
            <dl className="defs">
              <dt>Produit</dt>
              <dd>
                {f.produit}
                {f.autorisations.length ? <div className="v-help">AMM {f.autorisations.map((a) => a.numero).join(", ")}</div> : null}
              </dd>
              {f.titulaire ? (
                <>
                  <dt>Titulaire</dt>
                  <dd>{f.titulaire}</dd>
                </>
              ) : null}
              <dt>Effet</dt>
              <dd>
                {f.effet}
                {f.codeMeddra ? <div className="v-help">MedDRA {f.codeMeddra}</div> : null}
              </dd>
              <dt>Origine</dt>
              <dd>
                {LIBELLES_ORIGINE_SIGNAL[f.origine]}
                {f.precisionOrigine ? <div className="v-help">{f.precisionOrigine}</div> : null}
              </dd>
              <dt>Ouvert</dt>
              <dd>
                {quand(f.ouvertLe)}
                {f.ouvertPar ? `, par ${f.ouvertPar}` : ""}
              </dd>
              {f.valideLe ? (
                <>
                  <dt>Validé</dt>
                  <dd>{quand(f.valideLe)}</dd>
                </>
              ) : null}
              <dt>Pilote</dt>
              <dd>{f.pilote}</dd>
              <dt>Mesure</dt>
              <dd>{f.derniereMesure ?? "aucune encore"}</dd>
              {f.closLe ? (
                <>
                  <dt>Clos</dt>
                  <dd>
                    {quand(f.closLe)}
                    {f.closPar ? `, par ${f.closPar}` : ""}
                  </dd>
                </>
              ) : null}
            </dl>
            {f.motifCloture ? <div className="vig-motif">{f.motifCloture}</div> : null}
            {d.designer && pilotes.filter((x) => x.id !== f.piloteId).length ? (
              <Geste
                action={designerPiloteAction}
                cache={cache}
                resume="Confier à un autre pilote…"
                aide="Le pilote désigné est prévenu ; il mène le signal jusqu'à sa clôture."
                champs={[
                  {
                    t: "choix",
                    nom: "pilote",
                    libelle: "Pilote",
                    requis: true,
                    options: pilotes.filter((x) => x.id !== f.piloteId).map((x) => ({ code: x.id, libelle: x.id === compte.id ? `${x.nom} (moi)` : x.nom })),
                  },
                ]}
                bouton="Confier"
              />
            ) : null}
          </section>
        </div>
      </div>

      {f.comite.saisines.length || d.saisir ? (
        <section className="v-card par-s sgn-s">
          <h2 className="cal-h">Avis {seule ? seule.de : "des instances"}</h2>
          {f.comite.saisines.map((s) => (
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
                  <span className="v-tag t-cours">Inscrit à la séance du {formatDate(s.inscription.date)}</span>
                  <div className="v-help">Rapporteur : {s.inscription.rapporteur ?? "à désigner par le secrétariat"}</div>
                  {!s.avis && !s.retireeLe && d.piloter ? <div className="v-help">Pour retirer la saisine, le secrétariat retire d&apos;abord le signal de l&apos;ordre du jour.</div> : null}
                </div>
              ) : (
                <div className="vig-st">
                  <span className="v-tag t-warn">En attente d&apos;inscription à une séance</span>
                  <div className="v-help">Le secrétariat de l&apos;instance est prévenu.</div>
                </div>
              )}
              {!s.avis && !s.retireeLe && d.retirerSaisine && !s.inscription ? (
                <Geste
                  action={retirerSaisineSignalAction}
                  cache={cache}
                  resume="Retirer la saisine…"
                  champs={[{ t: "texte", nom: "motif", libelle: "Motif", requis: true, lignes: 2, max: 500 }]}
                  bouton="Retirer la saisine"
                />
              ) : null}
            </article>
          ))}
          {!f.comite.saisines.length && !d.saisir ? null : !f.comite.saisines.length ? (
            <p className="v-help">Aucune instance saisie.{requise ? ` Les réglages demandent l'avis ${articles(requise).de} avant toute mesure.` : ""}</p>
          ) : null}
        </section>
      ) : null}

      {f.mesures.length ? (
        <section className="v-card par-s sgn-s">
          <h2 className="cal-h">
            Mesures{mesuresOuvertes.length ? ` · ${mesuresOuvertes.length} à mettre en œuvre` : ""}
          </h2>
          <div className="vig-l">
            {f.mesures.map((m) => (
              <Mesure key={m.id} m={m} f={f} jour={jour} quand={quand} />
            ))}
          </div>
        </section>
      ) : null}

      {decision ? (
        <section className="v-card boite dec sgn-s">
          <div className="v-kicker">Décision du pilote</div>
          <b className="dec-v">{f.etat === "validation" ? "Est-ce bien un signal ?" : "Que faire de ce signal ?"}</b>
          <div className="sgn-g">
            {d.valider ? (
              <Geste
                action={validerSignalAction}
                cache={cache}
                resume="Valider : c'est un signal…"
                aide="Le signal passe à l'analyse : cas rattachés, constat, puis avis d'une instance ou mesures."
                champs={[{ t: "texte", nom: "constat", libelle: "Constat (facultatif)", lignes: 3, max: 8000, defaut: f.constat ?? "" }]}
                bouton="Valider le signal"
              />
            ) : null}
            {d.saisir ? (
              <Geste
                action={saisirInstanceSignalAction}
                cache={f.instances.length === 1 ? { ...cache, instance: f.instances[0]!.code } : cache}
                resume={seule ? `Soumettre ${seule.a}…` : "Soumettre à une instance…"}
                aide={`Le secrétariat ${seule ? seule.de : "de l'instance"} est prévenu et inscrit le signal à une séance. Les membres lisent le produit, l'effet, l'origine, le nombre de cas et votre constat.`}
                champs={[
                  ...(f.instances.length > 1
                    ? [{ t: "choix" as const, nom: "instance", libelle: "Instance", requis: true, options: f.instances.map((x) => ({ code: x.code, libelle: `${x.sigle} · ${x.libelle}` })) }]
                    : []),
                  { t: "texte", nom: "question", libelle: "Question posée à l'instance", requis: true, lignes: 3, max: 2000 },
                ]}
                bouton={seule ? `Soumettre ${seule.a}` : "Soumettre à l'instance"}
              />
            ) : null}
            {d.decider ? (
              <Geste
                action={deciderMesureAction}
                cache={cache}
                resume="Confirmer et décider une mesure…"
                aide="Une suspension ou un retrait vise une AMM du produit : l'homologation est prévenue et ouvre le dossier ; la mise en œuvre se constate une fois l'acte signé."
                champs={[
                  { t: "choix", nom: "type", libelle: "Mesure", requis: true, options: f.parametre.signaux.mesures.map((x) => ({ code: x.code, libelle: x.libelle })) },
                  ...(f.autorisations.length
                    ? [{ t: "choix" as const, nom: "autorisation", libelle: "AMM visée (suspension, retrait)", options: f.autorisations.map((a) => ({ code: a.id, libelle: `${a.numero} · ${(STATUTS_AUTORISATION[a.statut as StatutAutorisation] ?? a.statut).toLowerCase()}` })) }]
                    : []),
                  { t: "date", nom: "echeance", libelle: "À mettre en œuvre avant (facultatif)", min: jour },
                  { t: "texte", nom: "description", libelle: "Description de la mesure", requis: true, lignes: 3, max: 2000 },
                ]}
                bouton="Décider la mesure"
              />
            ) : d.deciderEmpeche ? (
              <p className="v-help">{d.deciderEmpeche}</p>
            ) : null}
            {d.surveiller ? (
              <Geste
                action={surveillerSignalAction}
                cache={cache}
                resume="Poursuivre la surveillance…"
                aide={`Le signal reste ouvert jusqu'au prochain point, proposé à ${f.parametre.signaux.surveillance_mois} mois (réglages) ; vous êtes prévenu ce jour-là.`}
                champs={[
                  { t: "date", nom: "revoir_le", libelle: "Prochain point", requis: true, min: jour, defaut: point },
                  { t: "texte", nom: "motif", libelle: "Pourquoi", requis: true, lignes: 2, max: 2000 },
                ]}
                bouton="Prolonger la surveillance"
              />
            ) : null}
            {d.reprendre ? (
              <Geste
                action={reprendreSignalAction}
                cache={cache}
                resume="Reprendre l'analyse…"
                champs={[{ t: "texte", nom: "motif", libelle: "Pourquoi", requis: true, lignes: 2, max: 500 }]}
                bouton="Reprendre l'analyse"
              />
            ) : null}
            {d.clore ? (
              <Geste
                action={cloreSignalAction}
                cache={d.conclusions.length === 1 ? { ...cache, conclusion: d.conclusions[0]! } : cache}
                resume={d.conclusions.length === 1 ? `Clore : ${LIBELLES_CONCLUSION_SIGNAL[d.conclusions[0]!].toLowerCase()}…` : "Clore le signal…"}
                aide="Un signal clos ne change plus ; une information nouvelle ouvre un autre signal."
                champs={[
                  ...(d.conclusions.length > 1
                    ? [{ t: "choix" as const, nom: "conclusion", libelle: "Conclusion", requis: true, options: d.conclusions.map((x) => ({ code: x, libelle: LIBELLES_CONCLUSION_SIGNAL[x] })) }]
                    : []),
                  { t: "texte", nom: "motif", libelle: "Motif de la clôture", requis: true, lignes: 2, max: 2000 },
                ]}
                bouton="Clore le signal"
              />
            ) : cloreEmpeche ? (
              <p className="v-help">{cloreEmpeche}</p>
            ) : null}
          </div>
        </section>
      ) : f.etat !== "clos" && !d.piloter ? (
        <p className="v-help sgn-s">Seul le pilote ({f.pilote}) fait avancer ce signal.</p>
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
                    <b>{qui}</b> {phrase(g)}
                  </div>
                  {g.motif ? <div className="vig-motif">{g.motif}</div> : null}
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
