"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import {
  affectationAction,
  declarationAction,
  examenAction,
  rapportAction,
  receptionAction,
  rendezVousAction,
  repondreAction,
  retraitAction,
  type RetourGeste,
} from "@/app/actions/homologation-instruction";
import { Icone } from "@/composants/icones";
import {
  APPRECIATIONS,
  CONCLUSIONS_EXPERT,
  LIBELLES_APPRECIATION,
  LIBELLES_CONCLUSION_EXPERT,
  LIBELLES_VERDICT,
  type Appreciation,
  type ConclusionExpert,
  type NatureExamen,
  type StatutVerdict,
} from "@/modules/homologation/instruction-regles";

// Gestes de l'instruction d'une demande d'homologation, à l'écran : la
// saisie reste dans le navigateur jusqu'à l'envoi ; le serveur refait tous
// les contrôles et renvoie ses erreurs, point par point. Les classes sont
// celles de la maquette validée (examen, ex-liste, crit-l, conflit, chips).

type Opt = { code: string; libelle: string };
const PLURIEL = (n: number, un: string, plusieurs = `${un}s`) => `${n} ${n > 1 ? plusieurs : un}`;

// Un geste réussi fait souvent changer l'étape : le formulaire disparaît au
// rechargement. Le message de réussite passe donc à <Fait/>, en tête de la
// section, qui reste en place.
const FAIT = "siri:instruction-fait";

export function useGeste() {
  const [envoi, demarrer] = useTransition();
  const [retour, setRetour] = useState<RetourGeste | null>(null);
  const lancer = (f: () => Promise<RetourGeste>) =>
    demarrer(async () => {
      setRetour(null);
      const r = await f();
      setRetour(r);
      if (r.ok) window.dispatchEvent(new CustomEvent(FAIT, { detail: r.ok }));
    });
  return { envoi, retour, erreurs: retour?.erreurs ?? {}, lancer };
}

export function Fait() {
  const [texte, setTexte] = useState<string | null>(null);
  useEffect(() => {
    const ecouter = (e: Event) => setTexte((e as CustomEvent<string>).detail);
    window.addEventListener(FAIT, ecouter);
    return () => window.removeEventListener(FAIT, ecouter);
  }, []);
  return (
    <div role="status" aria-live="polite">
      {texte ? <p className="frm-ok">{texte}</p> : null}
    </div>
  );
}

export function Retour({ r }: { r: RetourGeste | null }) {
  if (!r?.erreurs) return null;
  const general = r.erreurs._ ?? (Object.keys(r.erreurs).length ? "Des points sont à reprendre : ils sont signalés plus haut." : null);
  return general ? (
    <p className="frm-e" role="alert">
      {general}
    </p>
  ) : null;
}

export function Erreur({ e }: { e?: string }) {
  return e ? (
    <span className="hm-err" role="alert">
      {e}
    </span>
  ) : null;
}

function Choix<T extends string>({ v, set, l, label }: { v: T | null; set: (x: T) => void; l: readonly { code: T; libelle: string }[]; label: string }) {
  return (
    <div className="chips" role="group" aria-label={label}>
      {l.map((x) => (
        <button key={x.code} type="button" className="chip" aria-pressed={v === x.code} onClick={() => set(x.code)}>
          {x.libelle}
        </button>
      ))}
    </div>
  );
}

const Vert = ({ t, s }: { t: string; s?: ReactNode }) => (
  <div className="v-card boite hm-vert">
    <b>{t}</b>
    {s ? <div className="v-help">{s}</div> : null}
  </div>
);
const Conflit = ({ t, s }: { t: string; s?: ReactNode }) => (
  <div className="conflit">
    <b>{t}</b>
    {s ? <div className="v-help" style={{ marginTop: 6 }}>{s}</div> : null}
  </div>
);

// ── Examens : complétude, évaluation administrative ─────────────────────

export type PointVu = { code: string; libelle: string; aide: string; version: number | null; lien: string | null };
type VerdictSaisi = { statut: StatutVerdict | null; observation: string };
type QuestionSaisie = { motif: string | null; texte: string };
export type VoieVue = { code: string; libelle: string; aide: string; reference: boolean; evaluation: string };

function Questions({ l, set, motifs, erreurs }: { l: QuestionSaisie[]; set: (l: QuestionSaisie[]) => void; motifs: Opt[]; erreurs: Record<string, string> }) {
  return (
    <div className="hm-qs">
      <div className="v-kicker">Autres questions au demandeur</div>
      {l.map((q, i) => (
        <div key={i} className="hm-ql">
          <select
            className="v-input"
            aria-label={`Motif de la question ${i + 1}`}
            value={q.motif ?? ""}
            onChange={(e) => {
              const motif = e.target.value || null;
              const m = motifs.find((x) => x.code === motif);
              set(l.map((y, k) => (k === i ? { motif, texte: y.texte || m?.libelle || "" } : y)));
            }}
          >
            <option value="">Sans motif type</option>
            {motifs.map((m) => (
              <option key={m.code} value={m.code}>
                {m.libelle}
              </option>
            ))}
          </select>
          <textarea className="v-input" rows={2} aria-label={`Question ${i + 1}`} value={q.texte} maxLength={2000} onChange={(e) => set(l.map((y, k) => (k === i ? { ...y, texte: e.target.value } : y)))} />
          <button type="button" className="mv" aria-label={`Retirer la question ${i + 1}`} onClick={() => set(l.filter((_, k) => k !== i))}>
            <Icone n="croix" s={13} />
          </button>
          <Erreur e={erreurs[`question_${i}`]} />
        </div>
      ))}
      {l.length < 30 ? (
        <div>
          <button type="button" className="v-btn ghost sm" onClick={() => set([...l, { motif: null, texte: "" }])}>
            <Icone n="plus" s={16} /> Question
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function Examen({
  numero,
  etape,
  nature,
  points,
  initial,
  motifs,
  voies,
  autorites,
  passage,
  passagesMax,
  jour,
  ensuite,
}: {
  numero: string;
  etape: string;
  nature: NatureExamen;
  points: PointVu[];
  initial: { verdicts: Record<string, VerdictSaisi>; questions: QuestionSaisie[]; voie: string | null };
  motifs: Opt[];
  voies: VoieVue[];
  autorites: Opt[];
  passage: number;
  passagesMax: number;
  jour: string;
  /** L'étape qui suit un examen conforme, pour l'annoncer. */
  ensuite: string | null;
}) {
  const [v, setV] = useState<Record<string, VerdictSaisi>>(initial.verdicts);
  const [questions, setQuestions] = useState<QuestionSaisie[]>(initial.questions);
  const [voie, setVoie] = useState<string | null>(initial.voie);
  const [ref, setRef] = useState({ autorite: "", numero: "", date: "" });
  const [sel, setSel] = useState(Math.max(0, points.findIndex((p) => !initial.verdicts[p.code]?.statut)));
  const g = useGeste();
  const lib = LIBELLES_VERDICT[nature];

  const statuer = (code: string, statut: StatutVerdict) => {
    const nv = { ...v, [code]: { statut, observation: v[code]?.observation ?? "" } };
    setV(nv);
    if (nature === "completude" && statut === "conforme") {
      const suivant = points.findIndex((p, k) => k > sel && !nv[p.code]?.statut);
      if (suivant >= 0) setSel(suivant);
    }
  };
  const observer = (code: string, observation: string) => setV({ ...v, [code]: { statut: v[code]?.statut ?? "a_completer", observation } });

  const restants = points.filter((p) => !v[p.code]?.statut);
  const aCompleter = points.filter((p) => v[p.code]?.statut === "a_completer");
  const libres = questions.filter((q) => q.texte.trim() || q.motif);
  const nbQuestions = aCompleter.length + libres.length;
  const dernier = passage >= passagesMax;
  const voieVue = voies.find((x) => x.code === voie) ?? null;
  const saisie = () => JSON.stringify({ verdicts: v, questions: libres, voie, reference: voieVue?.reference ? ref : null });
  const envoyer = (conclure: boolean) => g.lancer(() => examenAction(numero, etape, saisie(), conclure));

  const p = points[sel];
  const decision = (pt: PointVu) => (
    <>
      <Choix<StatutVerdict>
        label={`Verdict : ${pt.libelle}`}
        v={v[pt.code]?.statut ?? null}
        set={(s) => statuer(pt.code, s)}
        l={[
          { code: "conforme", libelle: lib.conforme },
          { code: "a_completer", libelle: lib.a_completer },
        ]}
      />
      {v[pt.code]?.statut === "a_completer" ? (
        <textarea
          className="v-input"
          rows={2}
          aria-label={`Ce qui manque : ${pt.libelle}`}
          placeholder="Ce que le demandeur doit compléter ou corriger (repris dans sa question)"
          value={v[pt.code]?.observation ?? ""}
          maxLength={2000}
          onChange={(e) => observer(pt.code, e.target.value)}
        />
      ) : null}
      <Erreur e={g.erreurs[pt.code]} />
    </>
  );

  return (
    <div className="hm-ex">
      {nature === "completude" ? (
        <div className="examen">
          <div className="ex-liste" role="list" aria-label="Pièces examinées">
            {points.map((q, k) => {
              const s = v[q.code]?.statut;
              return (
                <button key={q.code} type="button" role="listitem" className={`ex-p${k === sel ? " sel" : ""}`} onClick={() => setSel(k)}>
                  <span className={`ex-i ${s === "conforme" ? "ok" : s ? "ko" : ""}`}>{s === "conforme" ? "✓" : s ? "!" : k + 1}</span>
                  <span>
                    <span className="ex-n">{q.libelle}</span>
                    <span className="v-help">{q.version ? `version ${q.version}` : "non déposée"}</span>
                  </span>
                </button>
              );
            })}
          </div>
          {p ? (
            <div className="v-card boite hm-piece">
              <div className="v-kicker">
                Pièce {sel + 1} sur {points.length}
              </div>
              <b>{p.libelle}</b>
              {p.aide ? <p className="v-help" style={{ margin: 0 }}>{p.aide}</p> : null}
              {p.version ? (
                p.lien ? (
                  <p style={{ margin: 0 }}>
                    <a className="v-btn ghost sm" href={p.lien} rel="noopener">
                      <Icone n="telecharger" s={15} w={2} /> Ouvrir la version {p.version}
                    </a>
                  </p>
                ) : (
                  <p className="v-help" style={{ margin: 0 }}>Version {p.version} : en attente de l&apos;antivirus.</p>
                )
              ) : (
                <p className="v-help" style={{ margin: 0 }}>Pièce non déposée : à demander au demandeur.</p>
              )}
              <div className="ex-dec">
                <span className="v-help">Cette pièce est-elle présente et recevable ?</span>
              </div>
              {decision(p)}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="hm-crit">
          {points.map((pt) => (
            <div key={pt.code} className="crit-l hm-cl">
              <span>
                {pt.libelle}
                {pt.aide ? <small className="v-help">{pt.aide}</small> : null}
              </span>
              <div className="hm-cd">{decision(pt)}</div>
            </div>
          ))}
        </div>
      )}

      <Questions l={questions} set={setQuestions} motifs={motifs} erreurs={g.erreurs} />

      <div className="hm-concl">
        {restants.length ? (
          <p className="v-help" style={{ margin: 0 }}>
            Encore {PLURIEL(restants.length, nature === "completude" ? "pièce" : "critère")} à statuer : {restants.map((x) => x.libelle).join(", ")}.
          </p>
        ) : nbQuestions ? (
          dernier ? (
            <Conflit
              t={`Rejet : passage ${passage} sur ${passagesMax}`}
              s={`${PLURIEL(nbQuestions, "insuffisance")} au dernier passage permis : la demande sera rejetée, et le demandeur informé.`}
            />
          ) : (
            <Conflit
              t={nature === "completude" ? `Incomplet : ${PLURIEL(nbQuestions, "question")} au demandeur` : `Non recevable en l'état : ${PLURIEL(nbQuestions, "question")} au demandeur`}
              s={`${aCompleter.map((x) => x.libelle).join(", ")}${aCompleter.length && libres.length ? ", et " : ""}${libres.length ? PLURIEL(libres.length, "autre question") : ""}. L'horloge s'arrête jusqu'à sa réponse. Passage ${passage} sur ${passagesMax}.`}
            />
          )
        ) : nature === "completude" ? (
          <Vert t="Complet" s={ensuite ? `Ensuite : ${ensuite}` : undefined} />
        ) : (
          <>
            <Vert t="Recevable" s="Choisissez la voie d'évaluation." />
            <div className="v-field">
              <span>Voie d&apos;évaluation</span>
              <Choix label="Voie d'évaluation" v={voie} set={setVoie} l={voies} />
              {voieVue ? (
                <small className="v-help">
                  Évaluation technique : {voieVue.evaluation}
                  {voieVue.aide ? ` · ${voieVue.aide}` : ""}
                </small>
              ) : null}
              <Erreur e={g.erreurs.voie} />
            </div>
            {voieVue?.reference ? (
              <div className="hm-ref">
                <label className="v-field">
                  <span>Autorité de référence</span>
                  <select className="v-input" value={ref.autorite} onChange={(e) => setRef({ ...ref, autorite: e.target.value })}>
                    <option value="">Choisir dans la liste de reconnaissance…</option>
                    {autorites.map((a) => (
                      <option key={a.code} value={a.code}>
                        {a.libelle}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="v-field">
                  <span>Décision de référence</span>
                  <input className="v-input" value={ref.numero} maxLength={120} placeholder="Numéro ou intitulé" onChange={(e) => setRef({ ...ref, numero: e.target.value })} />
                </label>
                <label className="v-field">
                  <span>Date de la décision</span>
                  <input className="v-input" type="date" max={jour} value={ref.date} onChange={(e) => setRef({ ...ref, date: e.target.value })} />
                </label>
                <Erreur e={g.erreurs.reference} />
              </div>
            ) : null}
          </>
        )}
      </div>

      <Retour r={g.retour} />
      <div className="hm-act">
        <button type="button" className="v-btn ghost sm" disabled={g.envoi} onClick={() => envoyer(false)}>
          Enregistrer le brouillon
        </button>
        <button type="button" className="v-btn sm" disabled={g.envoi || restants.length > 0} onClick={() => envoyer(true)}>
          {g.envoi ? "…" : nbQuestions ? (dernier ? "Prononcer le rejet" : "Envoyer les questions") : nature === "completude" ? "Déclarer le dossier complet" : "Déclarer recevable"}
        </button>
      </div>
    </div>
  );
}

// ── Réponse du demandeur ────────────────────────────────────────────────

export function Reponse({ numero, etape, attendues, lienPieces }: { numero: string; etape: string; attendues: string[]; lienPieces: string }) {
  const [texte, setTexte] = useState("");
  const g = useGeste();
  return (
    <div className="hm-rep">
      {attendues.length ? (
        <Conflit
          t={`Avant de répondre : ${PLURIEL(attendues.length, "nouvelle version", "nouvelles versions")} à déposer`}
          s={
            <>
              {attendues.join(", ")}.{" "}
              <a className="lien" href={lienPieces}>
                Déposer dans l&apos;onglet Pièces
              </a>
            </>
          }
        />
      ) : null}
      <label className="v-field">
        <span>Votre réponse</span>
        <textarea className="v-input" rows={4} maxLength={8000} value={texte} onChange={(e) => setTexte(e.target.value)} placeholder="Répondez à chaque question ; les pièces jointes au dossier sont lues avec votre réponse." />
        <Erreur e={g.erreurs.reponse ?? g.erreurs.pieces} />
      </label>
      <Retour r={g.retour && !g.retour.erreurs?.reponse && !g.retour.erreurs?.pieces ? g.retour : null} />
      <div className="hm-act">
        <button type="button" className="v-btn sm" disabled={g.envoi || texte.trim().length < 3} onClick={() => g.lancer(() => repondreAction(numero, etape, texte))}>
          {g.envoi ? "…" : "Transmettre la réponse"}
        </button>
      </div>
    </div>
  );
}

// ── Échantillons ────────────────────────────────────────────────────────

export function RendezVous({ numero, etape, jour }: { numero: string; etape: string; jour: string }) {
  const [date, setDate] = useState("");
  const [lots, setLots] = useState("");
  const g = useGeste();
  return (
    <div className="hm-rep">
      <div className="hm-2c">
        <label className="v-field">
          <span>Jour du dépôt</span>
          <input className="v-input" type="date" min={jour} value={date} onChange={(e) => setDate(e.target.value)} />
          <Erreur e={g.erreurs.rendez_vous} />
        </label>
        <label className="v-field">
          <span>Numéros des lots apportés</span>
          <input className="v-input" value={lots} maxLength={500} placeholder="Ex. : LS2411, LS2412, LS2413" onChange={(e) => setLots(e.target.value)} />
          <small className="v-help">Dans le conditionnement de vente, en quantité suffisante pour chaque lot.</small>
          <Erreur e={g.erreurs.lots} />
        </label>
      </div>
      <Retour r={g.retour} />
      <div className="hm-act">
        <button type="button" className="v-btn sm" disabled={g.envoi || !date || !lots.trim()} onClick={() => g.lancer(() => rendezVousAction(numero, etape, date, lots))}>
          {g.envoi ? "…" : "Confirmer le rendez-vous"}
        </button>
      </div>
    </div>
  );
}

export function Reception({
  numero,
  etape,
  controles,
  rendezVous,
  jour,
}: {
  numero: string;
  etape: string;
  controles: { code: string; libelle: string; aide: string }[];
  rendezVous: { date: string; lots: string; prisLe: string };
  jour: string;
}) {
  const [ok, setOk] = useState<Record<string, boolean>>({});
  const [recu, setRecu] = useState(jour < rendezVous.date ? jour : rendezVous.date);
  const [emplacement, setEmplacement] = useState("");
  const [observation, setObservation] = useState("");
  const g = useGeste();
  const conformes = controles.every((c) => ok[c.code]);
  return (
    <div className="hm-rep">
      <p className="v-help" style={{ margin: 0 }}>
        Lots annoncés : {rendezVous.lots}
      </p>
      <div>
        {controles.map((c) => (
          <label key={c.code} className="check">
            <input type="checkbox" checked={!!ok[c.code]} onChange={(e) => setOk({ ...ok, [c.code]: e.target.checked })} />
            <span>
              {c.libelle}
              {c.aide ? <small className="v-help"> · {c.aide}</small> : null}
            </span>
          </label>
        ))}
      </div>
      <div className="hm-2c">
        <label className="v-field">
          <span>Reçus le</span>
          <input className="v-input" type="date" min={rendezVous.prisLe} max={jour} value={recu} onChange={(e) => setRecu(e.target.value)} />
        </label>
        {conformes ? (
          <label className="v-field">
            <span>Emplacement</span>
            <input className="v-input" value={emplacement} maxLength={120} placeholder="Ex. : armoire B2, chambre froide" onChange={(e) => setEmplacement(e.target.value)} />
          </label>
        ) : null}
      </div>
      {conformes ? (
        <Vert t="Conformes" s="Ensuite : évaluation administrative." />
      ) : (
        <>
          <Conflit t="Non conformes" s="Retour au demandeur pour un nouveau dépôt : dites-lui ce qui ne va pas." />
          <textarea className="v-input" rows={2} aria-label="Ce qui ne va pas" maxLength={2000} value={observation} onChange={(e) => setObservation(e.target.value)} />
        </>
      )}
      <Retour r={g.retour} />
      <div className="hm-act">
        <button
          type="button"
          className="v-btn sm"
          disabled={g.envoi}
          onClick={() => g.lancer(() => receptionAction(numero, etape, JSON.stringify({ recu_le: recu, controles: ok, emplacement, observation })))}
        >
          {g.envoi ? "…" : conformes ? "Enregistrer les échantillons" : "Refuser les échantillons"}
        </button>
      </div>
    </div>
  );
}

// ── Experts ─────────────────────────────────────────────────────────────

export function Affectation({
  numero,
  etape,
  candidats,
  max,
  delai,
}: {
  numero: string;
  etape: string;
  candidats: { id: string; nom: string; charge: number; liens: number }[];
  max: number;
  /** Délai des rapports, en clair (« 60 jours, voie normale »). */
  delai: string;
}) {
  const [choisis, setChoisis] = useState<string[]>([]);
  const g = useGeste();
  if (!candidats.length) return <p className="v-help">Aucun expert ne tient le rôle de l&apos;évaluation technique : l&apos;administration doit en affecter.</p>;
  return (
    <div className="hm-rep">
      <p className="v-help" style={{ margin: 0 }}>
        {PLURIEL(max, "expert")} au plus · rapports attendus sous {delai}. Les experts ayant déjà déclaré un lien avec ce titulaire sont signalés.
      </p>
      <div>
        {candidats.map((x) => {
          const pris = choisis.includes(x.id);
          return (
            <label key={x.id} className="check">
              <input
                type="checkbox"
                checked={pris}
                disabled={!pris && choisis.length >= max}
                onChange={(e) => setChoisis(e.target.checked ? [...choisis, x.id] : choisis.filter((y) => y !== x.id))}
              />
              <span style={{ flex: 1 }}>
                <b>{x.nom}</b>
                <span className="v-help"> · {PLURIEL(x.charge, "évaluation en cours", "évaluations en cours")}</span>
              </span>
              {x.liens ? <span className="v-tag t-alerte">Lien déclaré avec ce titulaire</span> : null}
            </label>
          );
        })}
      </div>
      <Erreur e={g.erreurs.experts} />
      <Retour r={g.retour && !g.retour.erreurs?.experts ? g.retour : null} />
      <div className="hm-act">
        <button type="button" className="v-btn sm" disabled={g.envoi || !choisis.length} onClick={() => g.lancer(() => affectationAction(numero, etape, choisis))}>
          {g.envoi ? "…" : `Affecter ${choisis.length > 1 ? `les ${choisis.length} experts` : "l'expert"}`}
        </button>
      </div>
    </div>
  );
}

export function Retrait({ numero, expertise, nom }: { numero: string; expertise: string; nom: string }) {
  const [motif, setMotif] = useState("");
  const g = useGeste();
  return (
    <details className="ddo-x">
      <summary>Retirer</summary>
      <div className="hm-rep" style={{ marginTop: 8 }}>
        <label className="v-field">
          <span>Motif du retrait de {nom}</span>
          <input className="v-input" value={motif} maxLength={500} placeholder="Indisponibilité, délai dépassé…" onChange={(e) => setMotif(e.target.value)} />
          <Erreur e={g.erreurs.motif} />
        </label>
        <Retour r={g.retour && !g.retour.erreurs?.motif ? g.retour : null} />
        <div className="hm-act">
          <button type="button" className="v-btn ghost sm" disabled={g.envoi || motif.trim().length < 3} onClick={() => g.lancer(() => retraitAction(numero, expertise, motif))}>
            {g.envoi ? "…" : "Retirer l'expert"}
          </button>
        </div>
      </div>
    </details>
  );
}

export function Declaration({ numero, titulaire }: { numero: string; titulaire: string }) {
  const [lien, setLien] = useState<boolean | null>(null);
  const [texte, setTexte] = useState("");
  const g = useGeste();
  return (
    <div className="hm-rep">
      <label className="check">
        <input type="radio" name="lien" checked={lien === false} onChange={() => setLien(false)} />
        <span>Je n&apos;ai aucun lien d&apos;intérêts avec {titulaire} ni avec le fabricant du produit.</span>
      </label>
      <label className="check">
        <input type="radio" name="lien" checked={lien === true} onChange={() => setLien(true)} />
        <span>J&apos;ai un lien d&apos;intérêts : je ne peux pas évaluer ce dossier.</span>
      </label>
      {lien ? (
        <label className="v-field">
          <span>Nature du lien</span>
          <textarea className="v-input" rows={2} maxLength={2000} value={texte} placeholder="Avec qui, de quelle nature, depuis quand" onChange={(e) => setTexte(e.target.value)} />
          <Erreur e={g.erreurs.declaration} />
        </label>
      ) : null}
      <Retour r={g.retour && !g.retour.erreurs?.declaration ? g.retour : null} />
      <div className="hm-act">
        <button type="button" className="v-btn sm" disabled={g.envoi || lien === null} onClick={() => g.lancer(() => declarationAction(numero, lien === true, texte))}>
          {g.envoi ? "…" : "Signer la déclaration"}
        </button>
      </div>
    </div>
  );
}

export function Rapport({
  numero,
  sections,
  initial,
}: {
  numero: string;
  sections: { code: string; libelle: string; aide: string }[];
  initial: { sections: Record<string, { appreciation: Appreciation | null; observation: string }>; conclusion: ConclusionExpert | null; synthese: string };
}) {
  const [s, setS] = useState(initial.sections);
  const [conclusion, setConclusion] = useState<ConclusionExpert | null>(initial.conclusion);
  const [synthese, setSynthese] = useState(initial.synthese);
  const g = useGeste();
  const appreciees = sections.filter((x) => s[x.code]?.appreciation).length;
  const maj = (code: string, x: Partial<{ appreciation: Appreciation | null; observation: string }>) =>
    setS({ ...s, [code]: { appreciation: s[code]?.appreciation ?? null, observation: s[code]?.observation ?? "", ...x } });
  const envoyer = (transmettre: boolean) => g.lancer(() => rapportAction(numero, JSON.stringify({ sections: s, conclusion, synthese }), transmettre));
  return (
    <div className="hm-rep">
      <div className="grille2">
        {sections.map((x) => (
          <div key={x.code} className="v-card boite hm-sec">
            <div className="v-kicker">{x.libelle}</div>
            {x.aide ? <small className="v-help">{x.aide}</small> : null}
            <Choix<Appreciation> label={`Appréciation : ${x.libelle}`} v={s[x.code]?.appreciation ?? null} set={(a) => maj(x.code, { appreciation: a })} l={APPRECIATIONS.map((a) => ({ code: a, libelle: LIBELLES_APPRECIATION[a] }))} />
            <textarea className="v-input" rows={2} aria-label={`Observations : ${x.libelle}`} placeholder="Observations" maxLength={2000} value={s[x.code]?.observation ?? ""} onChange={(e) => maj(x.code, { observation: e.target.value })} />
            <Erreur e={g.erreurs[x.code]} />
          </div>
        ))}
      </div>
      <div className="v-card boite hm-rep">
        <div className="v-field">
          <span>Conclusion proposée</span>
          <Choix<ConclusionExpert> label="Conclusion proposée" v={conclusion} set={setConclusion} l={CONCLUSIONS_EXPERT.map((c) => ({ code: c, libelle: LIBELLES_CONCLUSION_EXPERT[c] }))} />
          <Erreur e={g.erreurs.conclusion} />
        </div>
        <label className="v-field">
          <span>Synthèse</span>
          <textarea className="v-input" rows={4} maxLength={8000} value={synthese} placeholder="Ce que la commission doit retenir de votre évaluation" onChange={(e) => setSynthese(e.target.value)} />
          <Erreur e={g.erreurs.synthese} />
        </label>
        <Retour r={g.retour} />
        <div className="hm-act">
          <button type="button" className="v-btn ghost sm" disabled={g.envoi} onClick={() => envoyer(false)}>
            Enregistrer le brouillon
          </button>
          <button type="button" className="v-btn sm" disabled={g.envoi || !conclusion || appreciees < sections.length} onClick={() => envoyer(true)}>
            {g.envoi ? "…" : "Signer et transmettre le rapport"}
          </button>
        </div>
      </div>
    </div>
  );
}
