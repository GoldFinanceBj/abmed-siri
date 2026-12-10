import Link from "next/link";
import { notFound } from "next/navigation";
import { preparerEnvoiAction } from "@/app/actions/vigilance-e2b";
import { rattacherCasASignalAction } from "@/app/actions/vigilance-signaux";
import {
  cloreCasAction,
  demanderComplementAction,
  designerEvaluateurAction,
  evaluerCasAction,
  fusionnerCasAction,
  prendreCasAction,
  trierCasAction,
} from "@/app/actions/vigilance";
import { Avatar } from "@/composants/avatar";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { Geste } from "@/composants/inspection/suites";
import { ComiteCas } from "@/composants/vigilance/comite-cas";
import { EvaluationCas } from "@/composants/vigilance/evaluation-cas";
import { exigerCompte, peutOuvrirSignal, peutRattacherCas, peutTrierCas, peutVoirFonction } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { evaluateursAuChoix, ficheCas, type FicheCas, type GesteLu } from "@/modules/vigilance/cas";
import {
  ageEnClair,
  echeanceCas,
  JALONS_CAS,
  jalonCas,
  LIBELLES_ACTION_PRODUIT,
  LIBELLES_CANAL_CAS,
  LIBELLES_CRITERE,
  LIBELLES_DECLARANT,
  LIBELLES_ETAT_CAS,
  LIBELLES_ISSUE,
  LIBELLES_NATURE_CAS,
  LIBELLES_ROLE_PRODUIT,
  LIBELLES_SEXE,
  NATURES_CAS,
  NIVEAU_ETAT_CAS,
  slugCas,
  type Contenu,
  type CritereGravite,
} from "@/modules/vigilance/cas-regles";
import { articles } from "@/modules/homologation/commission-regles";
import { comiteDuCas } from "@/modules/vigilance/comites";
import { e2bDuCas, LIBELLES_RESULTAT, lienMessage } from "@/modules/vigilance/e2b";
import { essaiDuCas } from "@/modules/demarches/essais";
import { LIBELLES_STATUT_ESSAI } from "@/modules/demarches/essais-regles";
import { signauxDuCas } from "@/modules/vigilance/signaux";
import { LIBELLES_ETAT_SIGNAL, slugSignal, TAG_ETAT_SIGNAL } from "@/modules/vigilance/signaux-regles";
import { empecheClore, LIBELLES_ATTENTE, LIBELLES_HYPOTHESE, type Hypothese } from "@/modules/vigilance/comites-regles";

export const metadata = { title: "Cas de vigilance · SIRI" };

const FAITS: Record<string, string> = {
  enregistre: "Cas enregistré et numéroté, inscrit au journal : les responsables du tri sont prévenus.",
  trie: "Cas trié et parti à l'évaluation, inscrit au journal : l'évaluateur désigné est prévenu.",
  complement: "Information demandée, inscrite au journal : contactez le déclarant ; le cas revient dès qu'une version nouvelle est saisie.",
  non_retenu: "Cas non retenu, avec votre motif, inscrit au journal. Le déclarant lit seulement que sa déclaration a été examinée.",
  designation: "Évaluateur désigné, inscrit au journal : il est prévenu.",
  pris: "Vous évaluez ce cas.",
  fusionne: "Déclaration rattachée au cas principal : elle ne change plus.",
  version: "Information enregistrée comme nouvelle version, inscrite au journal.",
  evalue: "Évaluation enregistrée, inscrite au journal. Vous pouvez clore le cas.",
  clos: "Cas clos, inscrit au journal. Une information nouvelle le rouvrira.",
  investigation: "Investigation ouverte, inscrite au journal : l'enquêteur est prévenu.",
  enqueteur: "Investigation confiée à un autre enquêteur, inscrite au journal : il est prévenu.",
  investigation_rendue: "Rapport d'investigation rendu, inscrit au journal : il ne change plus ; l'évaluateur est prévenu.",
  investigation_annulee: "Investigation annulée, avec votre motif, inscrite au journal.",
  saisine: "Cas soumis à l'instance, inscrit au journal : son secrétariat l'inscrira à une séance.",
  saisine_retiree: "Saisine retirée, avec votre motif, inscrite au journal.",
  signal: "Cas rattaché au signal, inscrit au journal : son pilote est prévenu.",
};

const ORIGINES: Record<string, string> = {
  declaration: "déclaration",
  complement_declarant: "complément du déclarant",
  complement_agence: "information recueillie par l'agence",
  e2b: "échange E2B",
};

const i = (k: number) => ({ "--i": k }) as React.CSSProperties;

function phrase(g: GesteLu, f: FicheCas): string {
  const d = g.details;
  switch (g.nature) {
    case "recu":
      return f.canal === "formulaire" ? "a déclaré en ligne" : f.canal === "portail" ? "a déclaré depuis le portail du titulaire" : `a enregistré la déclaration (${LIBELLES_CANAL_CAS[f.canal].toLowerCase()})`;
    case "designation":
      return d.pris ? "a pris l'évaluation du cas" : `a confié l'évaluation à ${g.cible ?? "un évaluateur"}`;
    case "tri":
      return d.decision === "valide" ? `a trié le cas : valide, ${d.grave ? "grave" : "non grave"}` : "n'a pas retenu le cas";
    case "complement_demande":
      return `a demandé une information${d.avant ? ` (réponse attendue le ${formatDate(String(d.avant))})` : ""}`;
    case "complement_recu":
      return `a ajouté la version ${String(d.version)} (${ORIGINES[String(d.origine)] ?? String(d.origine)})`;
    case "reouverture":
      return "a rouvert le cas sur information nouvelle";
    case "fusion":
      return d.absorbe ? `a rattaché la déclaration ${String(d.absorbe)} à ce cas` : `a rattaché cette déclaration au cas ${String(d.principal ?? "")}`;
    case "evaluation":
      return `a évalué la version ${String(d.version)} : ${d.grave ? "grave" : "non grave"}`;
    case "cloture":
      return "a clos le cas";
    case "escalade":
      return d.delai === "tri"
        ? "a signalé le dépassement du délai de tri"
        : d.delai === "investigation"
          ? "a signalé le dépassement du délai de l'investigation"
          : "a signalé le dépassement du délai d'évaluation";
    case "investigation":
      return d.changement ? "a confié l'investigation à un autre enquêteur" : `a ouvert l'investigation de la MAPI${d.avant ? ` (rapport attendu le ${formatDate(String(d.avant))})` : ""}`;
    case "investigation_rendue":
      return `a rendu le rapport d'investigation${d.hypothese ? ` : ${(LIBELLES_HYPOTHESE[d.hypothese as Hypothese] ?? String(d.hypothese)).toLowerCase()}` : ""}`;
    case "investigation_annulee":
      return "a annulé l'investigation";
    case "saisine":
      return `a soumis le cas ${instanceDe(d).a}`;
    case "saisine_retiree":
      return `a retiré la saisine ${instanceDe(d).de}`;
    case "inscription":
      return `a inscrit le cas à la séance ${instanceDe(d).de} du ${formatDate(String(d.date ?? ""))}`;
    case "report":
      return `a retiré le cas de l'ordre du jour ${instanceDe(d).de}${d.date ? ` du ${formatDate(String(d.date))}` : ""}`;
    case "avis_comite":
      return `a transmis l'avis ${instanceDe(d).de} du ${formatDate(String(d.date ?? ""))} : ${String(d.libelle ?? d.classification ?? "")}`;
    case "e2b":
      return phraseE2B(d);
    default:
      return g.nature;
  }
}

function phraseE2B(d: Record<string, unknown>): string {
  const m = String(d.message ?? "");
  switch (d.operation) {
    case "envoi":
      return `a transmis la version ${String(d.version)} à VigiFlow (${m})`;
    case "accuse":
      return `a importé l'accusé de VigiFlow : rapport ${d.code === "CR" ? "refusé" : "accepté"} (${m})`;
    case "import":
      return d.resultat === "cree"
        ? `a importé le cas d'un lot E2B (${m})`
        : d.resultat === "complete"
          ? `a importé une information nouvelle, version ${String(d.version)} (${m})`
          : `a importé un rapport déjà connu, sans rien de nouveau (${m})`;
    case "annulation":
      return `a importé l'annulation du rapport par son expéditeur (${m})${d.motif ? ` : « ${String(d.motif)} »` : ""}`;
    default:
      return `échange E2B (${m})`;
  }
}

/** « du CTVPS », « à la CNHPS » : d'après le sigle et le nom inscrits avec le geste. */
function instanceDe(d: Record<string, unknown>): { de: string; a: string } {
  return d.instance ? articles({ sigle: String(d.instance), libelle: d.nom ? String(d.nom) : null }) : { de: "de l'instance", a: "à l'instance" };
}

function Contenu({ c, dernier }: { c: Contenu; dernier?: boolean }) {
  const p = c.patient;
  const age = ageEnClair(p);
  const patient = [p.initiales, p.sexe ? LIBELLES_SEXE[p.sexe] : null, age, p.poids_kg ? `${p.poids_kg} kg` : null, p.grossesse ? "enceinte" : null].filter(Boolean).join(" · ");
  return (
    <div className={`vig-c${dernier ? "" : " vig-c-a"}`}>
      <dl className="defs">
        <dt>Patient</dt>
        <dd>{patient || <span className="v-help">non précisé</span>}</dd>
        {p.antecedents ? (
          <>
            <dt>Antécédents</dt>
            <dd>{p.antecedents}</dd>
          </>
        ) : null}
        {c.lieu ? (
          <>
            <dt>Lieu</dt>
            <dd>{c.lieu}</dd>
          </>
        ) : null}
      </dl>
      <h3>Médicaments</h3>
      <ul className="vig-p">
        {c.produits.map((x, k) => (
          <li key={k}>
            <span className={`v-tag ${x.role === "concomitant" ? "t-neutre" : "t-warn"}`}>{LIBELLES_ROLE_PRODUIT[x.role]}</span>
            <div>
              <b>{x.nom}</b>
              {x.autorisation_id ? <small className="v-help"> · au référentiel</small> : null}
              <div className="v-help">
                {[
                  x.substance,
                  x.lot ? `lot ${x.lot}` : null,
                  x.posologie,
                  x.voie,
                  x.dose ? `dose ${x.dose}` : null,
                  x.debut ? `du ${formatDate(x.debut)}` : null,
                  x.fin ? `au ${formatDate(x.fin)}` : null,
                  x.indication ? `pour ${x.indication}` : null,
                  x.action ? LIBELLES_ACTION_PRODUIT[x.action].toLowerCase() : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
          </li>
        ))}
      </ul>
      <h3>Effets</h3>
      <ol className="vig-e">
        {c.effets.map((e, k) => (
          <li key={k}>
            <p>{e.description}</p>
            <div className="v-help">
              {[e.debut ? `depuis le ${formatDate(e.debut)}` : null, e.fin ? `jusqu'au ${formatDate(e.fin)}` : null, `issue : ${LIBELLES_ISSUE[e.issue].toLowerCase()}`].filter(Boolean).join(" · ")}
            </div>
            {e.criteres.length ? (
              <div className="chips">
                {e.criteres.map((x) => (
                  <span key={x} className="v-tag t-alerte">
                    {LIBELLES_CRITERE[x]}
                  </span>
                ))}
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      {c.recit ? <p className="sgn-d">{c.recit}</p> : null}
    </div>
  );
}

export default async function Cas({ params, searchParams }: { params: Promise<{ cas: string }>; searchParams: Promise<{ fait?: string }> }) {
  const compte = await exigerCompte("agents");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  let f: FicheCas;
  try {
    f = await ficheCas(sql, compte, (await params).cas);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const fait = (await searchParams).fait;
  const maintenant = new Date();
  const jour = aujourdhui(maintenant, infos.fuseau);
  const quand = (d: Date) => formatHorodatage(d, infos.fuseau);
  const ouvert = ["a_trier", "complement", "evaluation"].includes(f.etat);
  const trieur = peutTrierCas(compte);
  const evaluateurs = trieur && ouvert ? await evaluateursAuChoix(sql, jour) : [];
  const ech = echeanceCas(f, maintenant, jour);
  const cache = { cas: f.numero };
  const rang = jalonCas(f.etat);
  const derniere = f.versionsLues.at(-1)!;
  const evaluee = f.evaluations.find((e) => e.version === derniere.numero);
  const grave = f.grave ?? f.graveDeclare;
  const k = await comiteDuCas(sql, compte, f, jour);
  const signaux = await signauxDuCas(sql, compte, f.id);
  const e2b = await e2bDuCas(sql, compte, f.id);
  // Événement indésirable grave survenu dans un essai clinique (rattaché depuis le registre des essais).
  const essai = await essaiDuCas(sql, f.id);
  const rattachable = Boolean(f.validele) && peutRattacherCas(compte, f.evaluateurId);
  const ouvrirSignal = Boolean(f.validele) && peutOuvrirSignal(compte);
  const empeche = empecheClore({ investigation: Boolean(k.etat.investigation), saisine: Boolean(k.etat.saisine) });
  const libelleCategorie = (code: string) => f.parametre.imputabilite.categories.find((x) => x.code === code)?.libelle ?? code;
  const minimaux = [
    ["patient", "Un patient identifiable"],
    ["declarant", "Un déclarant identifiable"],
    ["produit", "Un médicament suspect"],
    ["effet", "Un effet"],
  ] as const;

  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/cas" groupe="Vigilance" titre={f.numero}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/vigilance/cas">Cas de vigilance</Link> · {f.numero} · {LIBELLES_NATURE_CAS[f.nature]}
          </div>
          <h1 className="titre">{f.produit}</h1>
          <p className="v-help">
            {f.effet} · {LIBELLES_DECLARANT[f.declarant]}
            {f.organisation ? ` (${f.organisation})` : ""} · reçu le {quand(f.recuLe)}, {LIBELLES_CANAL_CAS[f.canal].toLowerCase()}
          </p>
          {essai ? (
            <p className="v-help">
              Survenu dans l&apos;essai{" "}
              {peutVoirFonction(compte, "ct") ? (
                <Link className="lien nw" href={`/dossiers/${essai.dossier}`}>
                  {essai.numero}
                </Link>
              ) : (
                <span className="nw">{essai.numero}</span>
              )}{" "}
              · {essai.titre} ({LIBELLES_STATUT_ESSAI[essai.statut].toLowerCase()})
            </p>
          ) : null}
        </div>
        <div className="mis-etat">
          <span className={`v-tag ${grave ? "t-alerte" : "t-neutre"}`}>{grave ? "Grave" : "Non grave"}{f.grave === null ? " (déclaré)" : ""}</span>
          <span className={`v-tag ${NIVEAU_ETAT_CAS[f.etat]}`}>{LIBELLES_ETAT_CAS[f.etat]}</span>
          {ech ? <span className={`v-tag ${ech.niveau}`}>{ech.texte}</span> : null}
          {f.attente ? <span className="v-tag t-cours">{LIBELLES_ATTENTE[f.attente]}</span> : null}
        </div>
      </div>
      {fait && FAITS[fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[fait]}
        </p>
      ) : null}

      <ol className="ses-e jal sgn-j" aria-label="Avancement">
        {JALONS_CAS.map((t, k) => {
          const libelle = k === 1 && f.etat === "non_retenu" ? "Non retenu" : k === 1 && f.etat === "fusionne" ? "Fusionné" : k === 1 && f.etat === "complement" ? "Information demandée" : t;
          const fini = f.etat === "clos" || k < rang || (k === 2 && Boolean(evaluee));
          return (
            <li key={t} className={fini ? "f" : k === rang ? "c" : ""}>
              <i>{fini ? <Icone n="check" s={12} w={3} /> : k + 1}</i>
              {libelle}
            </li>
          );
        })}
      </ol>

      {f.doublonDe ? (
        <section className="v-card boite dec fait sgn-s">
          <div className="v-kicker">Doublon</div>
          <b className="dec-v">
            Rattachée au cas <Link href={`/vigilance/cas/${slugCas(f.doublonDe)}`}>{f.doublonDe}</Link>
          </b>
          <div className="v-help">Cette déclaration ne change plus ; le cas principal en tient compte.</div>
        </section>
      ) : null}

      <div className="mis-g">
        <section className="v-card par-s">
          <div className="vig-vh">
            <h2 className="cal-h">Le cas · version {derniere.numero}</h2>
            {f.droits.saisir ? (
              <Link className="v-btn ghost sm" href={`/vigilance/cas/${slugCas(f.numero)}/information`}>
                <Icone n="plus" s={15} w={2} />
                Ajouter une information
              </Link>
            ) : null}
          </div>
          <p className="v-help">
            {ORIGINES[derniere.origine] ?? derniere.origine}, reçue le {quand(derniere.recuLe)}
            {derniere.saisiPar ? `, saisie par ${derniere.saisiPar}` : ""}
          </p>
          <Contenu c={derniere.contenu} dernier />
          {f.versionsLues.length > 1 ? (
            <details className="vig-plus">
              <summary>Versions précédentes ({f.versionsLues.length - 1})</summary>
              {f.versionsLues
                .slice(0, -1)
                .reverse()
                .map((v) => (
                  <div key={v.numero} className="vig-va">
                    <h3>
                      Version {v.numero} · {ORIGINES[v.origine] ?? v.origine}, {quand(v.recuLe)}
                    </h3>
                    <Contenu c={v.contenu} />
                  </div>
                ))}
            </details>
          ) : null}
        </section>

        <div className="vig-d">
          <section className="v-card par-s">
            <h2 className="cal-h">Déclarant</h2>
            <dl className="defs">
              <dt>Qualité</dt>
              <dd>
                {LIBELLES_DECLARANT[f.declarant]}
                {f.organisation ? ` · ${f.organisation}` : ""}
              </dd>
              {f.contact && (f.contact.nom || f.contact.contact) ? (
                <>
                  <dt>Nom</dt>
                  <dd>{f.contact.nom ?? "non donné"}</dd>
                  <dt>Contact</dt>
                  <dd>{f.contact.contact ?? "non donné"}</dd>
                </>
              ) : f.contact ? (
                <>
                  <dt>Coordonnées</dt>
                  <dd>{f.canal === "portail" ? "son compte au portail, où il lit vos demandes d'information" : "aucune"}</dd>
                </>
              ) : null}
            </dl>
            <p className="v-help">
              {f.contact
                ? "Coordonnées lues par qui trie ou évalue seulement ; jamais au journal, dans une notification ni dans un échange E2B."
                : "Les coordonnées du déclarant ne sont lues que par qui trie ou évalue."}
            </p>
            <h3 className="vig-h3">Critères minimaux (ICH E2D)</h3>
            <ul className="vig-min">
              {minimaux.map(([k, t]) => (
                <li key={k} className={f.criteres[k] ? "ok" : "ko"}>
                  <Icone n={f.criteres[k] ? "check" : "croix"} s={14} w={2.4} />
                  {t}
                </li>
              ))}
            </ul>
          </section>

          <section className="v-card par-s">
            <h2 className="cal-h">Évaluation</h2>
            <dl className="defs">
              <dt>Évaluateur</dt>
              <dd>{f.evaluateur ?? "personne encore"}</dd>
              {f.evaluerAvant ? (
                <>
                  <dt>À évaluer avant</dt>
                  <dd>{quand(f.evaluerAvant)}</dd>
                </>
              ) : null}
              <dt>Imputabilité</dt>
              <dd>{f.imputabilite ?? "à établir"}</dd>
            </dl>
            {f.droits.prendre ? <Geste action={prendreCasAction} cache={cache} champs={[]} bouton="Je l'évalue" /> : null}
            {trieur && ouvert && evaluateurs.length ? (
              <Geste
                action={designerEvaluateurAction}
                cache={cache}
                resume={f.evaluateurId ? "Confier à un autre évaluateur…" : "Désigner l'évaluateur…"}
                aide="L'évaluateur désigné est prévenu ; il code, impute et clôt."
                champs={[
                  {
                    t: "choix",
                    nom: "evaluateur",
                    libelle: "Évaluateur",
                    requis: true,
                    options: evaluateurs.filter((x) => x.id !== f.evaluateurId).map((x) => ({ code: x.id, libelle: x.nom })),
                  },
                ]}
                bouton="Désigner"
              />
            ) : null}
          </section>
        </div>
      </div>

      {f.droits.trier && f.proches.length ? (
        <section className="v-card par-s sgn-s vig-dbl">
          <h2 className="cal-h">Doublons possibles</h2>
          <ul className="vig-pr">
            {f.proches.map((x) => (
              <li key={x.numero}>
                <Link href={`/vigilance/cas/${slugCas(x.numero)}`}>
                  <b>{x.numero}</b>
                </Link>{" "}
                <span className={`v-tag ${NIVEAU_ETAT_CAS[x.etat]}`}>{LIBELLES_ETAT_CAS[x.etat]}</span>
                <div className="v-help">
                  Reçu le {quand(x.recuLe)} · {x.raisons.join(", ")}
                </div>
              </li>
            ))}
          </ul>
          <Geste
            action={fusionnerCasAction}
            cache={cache}
            resume="C'est le même cas : rattacher cette déclaration…"
            aide="La déclaration rejoint le cas principal et ne change plus ; ses informations restent lisibles. Sinon, triez-la comme un cas distinct."
            champs={[
              { t: "choix", nom: "principal", libelle: "Cas principal", requis: true, options: f.proches.filter((x) => x.etat !== "non_retenu").map((x) => ({ code: x.numero, libelle: x.numero })) },
              { t: "texte", nom: "motif", libelle: "Pourquoi (facultatif)", lignes: 2, max: 4000 },
            ]}
            bouton="Rattacher"
          />
        </section>
      ) : null}

      {f.droits.trier ? (
        <section className="v-card boite dec sgn-s">
          <div className="v-kicker">Tri</div>
          <b className="dec-v">{f.etat === "complement" ? "Information demandée : trier quand même ?" : "Ce cas est-il valide ?"}</b>
          <Geste
            action={trierCasAction}
            cache={cache}
            aide="Valide : il part à l'évaluation, sous un délai qui dépend de sa gravité. Information demandée : il attend une version nouvelle. Non retenu : il est clos avec un motif ; le déclarant lit seulement qu'il a été examiné."
            champs={[
              {
                t: "choix",
                nom: "decision",
                libelle: "Décision",
                requis: true,
                options: [
                  { code: "valide", libelle: "Valide : à évaluer" },
                  ...(f.etat === "a_trier" ? [{ code: "complement", libelle: "Information demandée" }] : []),
                  { code: "non_retenu", libelle: "Non retenu" },
                ],
              },
              { t: "choix", nom: "nature", libelle: "Nature", requis: true, defaut: f.nature, options: NATURES_CAS.map((n) => ({ code: n, libelle: LIBELLES_NATURE_CAS[n] })) },
              { t: "choix", nom: "grave", libelle: "Gravité (si valide)", defaut: f.graveDeclare ? "oui" : "", options: [{ code: "oui", libelle: "Grave" }, { code: "non", libelle: "Non grave" }] },
              ...(evaluateurs.length
                ? [{ t: "choix" as const, nom: "evaluateur", libelle: "Évaluateur (facultatif)", defaut: f.evaluateurId ?? "", options: evaluateurs.map((x) => ({ code: x.id, libelle: x.nom })) }]
                : []),
              {
                t: "texte",
                nom: "motif",
                libelle: f.canal === "portail" ? "Motif (information manquante, lue par le titulaire ; ou pourquoi le cas n'est pas retenu)" : "Motif (information manquante, ou pourquoi le cas n'est pas retenu)",
                lignes: 2,
                max: 4000,
              },
            ]}
            bouton="Enregistrer le tri"
          />
        </section>
      ) : null}

      {f.droits.evaluer && !evaluee ? (
        <section className="v-card par-s sgn-s">
          <h2 className="cal-h">Évaluer la version {derniere.numero}</h2>
          <EvaluationCas
            action={evaluerCasAction}
            cas={f.numero}
            version={derniere.numero}
            contenu={derniere.contenu}
            categories={f.parametre.imputabilite.categories}
            methode={f.parametre.imputabilite.methode}
            precedente={f.evaluations[0] ?? null}
          />
        </section>
      ) : null}

      <ComiteCas k={k} numero={f.numero} nature={f.nature} delaiInvestigation={f.parametre.delais.investigation_jours} jour={jour} quand={quand} />

      {signaux.lies.length || rattachable || ouvrirSignal ? (
        <section className="v-card par-s sgn-s">
          <h2 className="cal-h">Signaux</h2>
          {signaux.lies.length ? (
            <ul className="vig-pr">
              {signaux.lies.map((x) => (
                <li key={x.numero}>
                  <Link href={`/vigilance/signaux/${slugSignal(x.numero)}`}>
                    <b>{x.numero}</b>
                  </Link>{" "}
                  <span className={`v-tag ${TAG_ETAT_SIGNAL[x.etat]}`}>{LIBELLES_ETAT_SIGNAL[x.etat]}</span>
                  <div className="vig-ef">{x.titre}</div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="v-help">Ce cas ne fonde encore aucun signal.</p>
          )}
          {rattachable && signaux.ouverts.length ? (
            <div className="sgn-g">
              <Geste
                action={rattacherCasASignalAction}
                cache={cache}
                resume="Rattacher à un signal ouvert…"
                aide="Le pilote du signal est prévenu ; il peut défaire le rattachement, avec un motif."
                champs={[{ t: "choix", nom: "signal", libelle: "Signal", requis: true, options: signaux.ouverts.map((x) => ({ code: x.numero, libelle: `${x.numero} · ${x.titre}` })) }]}
                bouton="Rattacher"
              />
            </div>
          ) : null}
          {ouvrirSignal ? (
            <div className="cir-p">
              <Link className="v-btn sm" href={`/vigilance/signaux/nouveau?cas=${encodeURIComponent(f.numero)}`}>
                <Icone n="cible" s={15} w={2} />
                Ouvrir un signal à partir de ce cas
              </Link>
            </div>
          ) : null}
          {!f.validele ? <p className="v-help">Un cas se rattache à un signal une fois trié.</p> : null}
        </section>
      ) : null}

      {f.droits.evaluer ? (
        <section className="v-card par-s sgn-s">
          <h2 className="cal-h">Suite de l&apos;évaluation</h2>
          <div className="sgn-g">
            <Geste
              action={demanderComplementAction}
              cache={cache}
              resume="Demander une information au déclarant…"
              aide={`Le cas attend une version nouvelle ; réponse attendue sous ${f.parametre.delais.complement_jours} jours.${f.canal === "portail" ? " Le titulaire lit votre demande dans son espace et en est prévenu." : ""}`}
              champs={[{ t: "texte", nom: "motif", libelle: "Information demandée", requis: true, lignes: 2, max: 4000 }]}
              bouton="Demander"
            />
            {empeche ? (
              <p className="v-help">{empeche}</p>
            ) : evaluee ? (
              <Geste action={cloreCasAction} cache={cache} aide="L'évaluation de la dernière version est faite : le cas peut être clos. Une information nouvelle le rouvrira." champs={[]} bouton="Clore le cas" />
            ) : (
              <p className="v-help">La clôture viendra une fois la dernière version évaluée.</p>
            )}
          </div>
        </section>
      ) : null}

      {f.evaluations.length ? (
        <section className="sec sgn-s">
          <div className="sec-h">
            <h2>Évaluations</h2>
          </div>
          <div className="vig-evl">
            {f.evaluations.map((e) => (
              <article key={e.id} className={`v-card boite dec fait${e.version === derniere.numero ? "" : " vig-old"}`}>
                <div className="v-kicker">
                  Version {e.version} · {e.methode}
                  {e.version === derniere.numero ? "" : " · une version plus récente existe"}
                </div>
                <b className="dec-v">{e.grave ? `Grave : ${e.criteres.map((x) => LIBELLES_CRITERE[x as CritereGravite]?.toLowerCase() ?? x).join(", ")}` : "Non grave"}</b>
                <div className="tab-w">
                  <table className="t vig-imp">
                    <thead>
                      <tr>
                        <th>Effet</th>
                        <th>Terme</th>
                        <th>Imputabilité</th>
                      </tr>
                    </thead>
                    <tbody>
                      {e.codage.map((c) => (
                        <tr key={c.effet}>
                          <td>Effet {c.effet + 1}</td>
                          <td>
                            {c.terme}
                            {c.code ? <small className="v-help"> · MedDRA {c.code}</small> : null}
                          </td>
                          <td>
                            {e.imputabilite
                              .filter((x) => x.effet === c.effet)
                              .map((x) => `${derniere.contenu.produits[x.produit]?.nom ?? `médicament ${x.produit + 1}`} : ${libelleCategorie(x.categorie)}`)
                              .join(" · ")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="dec-c">{e.avis}</p>
                <div className="v-help">
                  {e.par} · {quand(e.le)}
                </div>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {e2b.echanges.length || e2b.envoi ? (
        <section className="v-card par-s sgn-s">
          <h2 className="cal-h">Échanges VigiFlow (E2B)</h2>
          {e2b.echanges.length ? (
            <ul className="vig-pr">
              {e2b.echanges.map((x, k) => (
                <li key={k}>
                  <Link href={lienMessage(x.message)}>{x.message}</Link>{" "}
                  <span className="v-help">
                    · {x.sens === "envoi" ? `version ${x.version} envoyée` : LIBELLES_RESULTAT[x.resultat].toLowerCase()} · {quand(x.le)}
                  </span>{" "}
                  {x.sens === "envoi" ? (
                    <span className={`v-tag ${x.accuse === "CA" ? "t-fait" : x.accuse === "CR" ? "t-alerte" : "t-warn"}`}>
                      {x.accuse === "CA" ? "Accepté" : x.accuse === "CR" ? "Refusé" : "Accusé attendu"}
                    </span>
                  ) : null}
                  {x.erreur ? <div className="e2b-err">{x.erreur}</div> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="v-help">Pas encore transmis à VigiFlow.</p>
          )}
          {e2b.envoi ? (
            e2b.envoi.possible ? (
              <Geste
                action={preparerEnvoiAction}
                cache={cache}
                resume="Envoyer à VigiFlow…"
                aide={`La version ${e2b.envoi.version} et sa dernière évaluation s'écrivent au format E2B(R3), sans le nom ni les coordonnées du déclarant. Téléchargez le lot, déposez-le dans VigiFlow, puis importez l'accusé.`}
                champs={[]}
                bouton="Préparer le lot"
              />
            ) : (
              <p className="v-help">{e2b.envoi.blocages[0]}</p>
            )
          ) : null}
        </section>
      ) : null}

      {f.fusionnes.length ? (
        <section className="sec sgn-s">
          <div className="sec-h">
            <h2>Déclarations rattachées</h2>
          </div>
          <div className="chips">
            {f.fusionnes.map((n) => (
              <Link key={n} className="chip" href={`/vigilance/cas/${slugCas(n)}`}>
                {n}
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      <section className="sec">
        <div className="sec-h">
          <h2>Historique</h2>
        </div>
        <ol className="journal">
          {[...f.gestes].reverse().map((g, k) => {
            const qui = g.par ?? (g.nature === "recu" ? "Déclarant" : "SIRI");
            return (
              <li key={k} style={i(Math.min(k, 14))}>
                <Avatar nom={qui} s={28} />
                <div>
                  <div>
                    <b>{qui}</b> {phrase(g, f)}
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
