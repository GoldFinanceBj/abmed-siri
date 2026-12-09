"use client";

import { useActionState, useId, useState } from "react";
import type { EtatForm } from "@/lib/etat-form";
import { GRAVITES, LIBELLES_GRAVITE, graviteProposee, type Arbre, type Gravite } from "@/modules/inspection/regles";

// Formulaires du rapport d'inspection : un écart (arbre de gravité, référence,
// constat, discussion avec l'établissement), la conclusion, la discussion au
// retour du jour. Le serveur refait tous les contrôles ; ici, la gravité
// proposée se calcule à mesure qu'on répond à l'arbre.

type Action = (etat: EtatForm, fd: FormData) => Promise<EtatForm>;
export type Option = { code: string; libelle: string };

function Caches({ cache }: { cache: Record<string, string> }) {
  return (
    <>
      {Object.entries(cache).map(([k, x]) => (
        <input key={k} type="hidden" name={k} value={x} />
      ))}
    </>
  );
}

function Erreur({ etat }: { etat: EtatForm }) {
  return etat.erreur ? (
    <p className="frm-e" role="alert">
      {etat.erreur}
    </p>
  ) : null;
}

const un = (v: string | string[] | undefined) => (Array.isArray(v) ? (v[0] ?? "") : (v ?? ""));
const liste = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []);

export type InitialEcart = {
  texte?: string;
  article?: string;
  constat?: string;
  reponses?: string[];
  gravite?: Gravite;
  motif_gravite?: string;
  discute?: boolean;
  discute_le?: string;
  discute_avec?: string;
};

/** Un écart : gravité (arbre), référence opposable, constat, discussion avec l'établissement. */
export function FormulaireEcart(props: {
  action: Action;
  cache: Record<string, string>;
  arbre: Arbre;
  textes: Option[];
  initial: InitialEcart;
  /** Gravité relevée sur le terrain : proposée tant qu'on ne répond pas à l'arbre. */
  graviteTerrain: Gravite | null;
  jour: string;
  inscriptionSansDiscussion: boolean;
  bouton: string;
}) {
  const [etat, agir, enCours] = useActionState(props.action, { n: 0 });
  const v = etat.valeurs;
  const initial: InitialEcart = v
    ? {
        texte: un(v.texte),
        article: un(v.article),
        constat: un(v.constat),
        reponses: liste(v.reponses),
        gravite: (un(v.gravite) || undefined) as Gravite | undefined,
        motif_gravite: un(v.motif_gravite),
        discute: un(v.discute) === "on",
        discute_le: un(v.discute_le),
        discute_avec: un(v.discute_avec),
      }
    : props.initial;
  return (
    <form action={agir} className="rp-f" aria-busy={enCours || undefined}>
      <Caches cache={props.cache} />
      <Erreur etat={etat} />
      <CorpsEcart key={etat.n} {...props} initial={initial} />
      <div className="rp-a">
        <button type="submit" className="v-btn sm" disabled={enCours}>
          {enCours ? "Enregistrement…" : props.bouton}
        </button>
      </div>
    </form>
  );
}

function CorpsEcart({ arbre, textes, initial, graviteTerrain, jour, inscriptionSansDiscussion }: Parameters<typeof FormulaireEcart>[0]) {
  const id = useId();
  const [oui, setOui] = useState<Set<string>>(new Set(initial.reponses ?? []));
  const parArbre = oui.size > 0 || graviteTerrain === null;
  const proposee = parArbre ? graviteProposee(arbre, oui) : graviteTerrain!;
  const [choix, setChoix] = useState<Gravite | null>(initial.gravite && initial.gravite !== proposee ? initial.gravite : null);
  const retenue = choix ?? proposee;
  const [discute, setDiscute] = useState(initial.discute ?? false);
  const basculer = (q: string, on: boolean) =>
    setOui((x) => {
      const y = new Set(x);
      if (on) y.add(q);
      else y.delete(q);
      return y;
    });
  return (
    <>
      <fieldset className="rp-s">
        <legend>Gravité</legend>
        {arbre.definition ? <p className="v-help">{arbre.definition}</p> : null}
        <div className="rp-arbre">
          {arbre.etapes.map((e, i) => (
            <div key={i} className="rp-et">
              <b>
                {i + 1}. {e.libelle}
              </b>
              {e.questions.map((q) => (
                <label key={q.code} className="rp-q">
                  <input type="checkbox" name="reponses" value={q.code} checked={oui.has(q.code)} onChange={(ev) => basculer(q.code, ev.target.checked)} />
                  <span>{q.libelle}</span>
                </label>
              ))}
            </div>
          ))}
        </div>
        <p className="rp-prop">
          Gravité proposée : <span className={`v-tag ${CLASSE_GRAVITE[proposee]}`}>{LIBELLES_GRAVITE[proposee]}</span>
          <span className="v-help">{parArbre ? "par l'arbre" : "relevée sur le terrain ; répondez à l'arbre pour la revoir"}</span>
        </p>
        <label className="v-field">
          <span>Gravité retenue</span>
          <select name="gravite" className="v-input" value={retenue} onChange={(e) => setChoix(e.target.value === proposee ? null : (e.target.value as Gravite))}>
            {GRAVITES.map((g) => (
              <option key={g} value={g}>
                {LIBELLES_GRAVITE[g]}
              </option>
            ))}
          </select>
        </label>
        {retenue !== proposee ? (
          <label className="v-field">
            <span>Pourquoi changer la gravité ? (obligatoire)</span>
            <textarea name="motif_gravite" className="v-input" rows={2} minLength={3} maxLength={2000} required defaultValue={initial.motif_gravite ?? ""} placeholder="Facteur aggravant ou atténuant…" />
          </label>
        ) : null}
      </fieldset>
      <fieldset className="rp-s">
        <legend>Référence opposable</legend>
        <div className="rp-2">
          <label className="v-field">
            <span>Texte de référence (obligatoire)</span>
            <select name="texte" className="v-input" required defaultValue={initial.texte ?? ""}>
              <option value="" disabled>
                Choisir…
              </option>
              {textes.map((t) => (
                <option key={t.code} value={t.code}>
                  {t.libelle} ({t.code})
                </option>
              ))}
            </select>
          </label>
          <label className="v-field">
            <span>Article ou chapitre</span>
            <input name="article" className="v-input" maxLength={200} defaultValue={initial.article ?? ""} placeholder="art. 42, chap. 3.1…" />
          </label>
        </div>
        <p className="v-help">Sans référence opposable, pas d&apos;écart.</p>
      </fieldset>
      <fieldset className="rp-s">
        <legend>Constat</legend>
        <label className="v-field">
          <span>Ce qui a été constaté (obligatoire)</span>
          <textarea name="constat" className="v-input" rows={3} minLength={3} maxLength={4000} required defaultValue={initial.constat ?? ""} />
        </label>
        <label className="frm-cc rp-disc">
          <input type="checkbox" name="discute" checked={discute} onChange={(e) => setDiscute(e.target.checked)} />
          <span>Discuté avec l&apos;établissement</span>
        </label>
        {discute ? (
          <div className="rp-2">
            <label className="v-field">
              <span>Le</span>
              <input type="date" name="discute_le" className="v-input" max={jour} required defaultValue={initial.discute_le || jour} />
            </label>
            <label className="v-field">
              <span>Avec (nom et qualité)</span>
              <input name="discute_avec" className="v-input" minLength={2} maxLength={200} required defaultValue={initial.discute_avec ?? ""} id={`${id}-avec`} />
            </label>
          </div>
        ) : (
          <p className="v-help">
            {inscriptionSansDiscussion
              ? "Un écart non discuté peut être inscrit, mais le rapport ne pourra pas être soumis tant qu'il ne l'est pas."
              : "Un écart non discuté avec l'établissement ne peut pas être inscrit (réglages)."}
          </p>
        )}
      </fieldset>
    </>
  );
}

export const CLASSE_GRAVITE: Record<Gravite, string> = { critique: "t-alerte", majeur: "t-warn", mineur: "t-neutre" };

/** « Discuté au retour du jour » : marque les écarts non discutés, avec qui et quand. */
export function GesteDiscussion({ action, cache, jour, avec }: { action: Action; cache: Record<string, string>; jour: string; avec: string }) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  return (
    <details className="ddo-x" open={Boolean(etat.erreur)}>
      <summary>Discutés au retour du jour…</summary>
      <form action={agir} className="ddo-f">
        <Caches cache={cache} />
        <p className="v-help">Les écarts non discutés le sont, à la date et avec l&apos;interlocuteur indiqués. Inscrit au journal.</p>
        <div className="rp-2">
          <label className="ddo-pl">
            <span>Le</span>
            <input type="date" name="le" className="v-input" max={jour} required defaultValue={un(etat.valeurs?.le) || jour} />
          </label>
          <label className="ddo-pl">
            <span>Avec (nom et qualité)</span>
            <input name="avec" className="v-input" minLength={2} maxLength={200} required defaultValue={un(etat.valeurs?.avec) || avec} />
          </label>
        </div>
        <button type="submit" className="v-btn sm" disabled={enCours}>
          {enCours ? "Enregistrement…" : "Marquer comme discutés"}
        </button>
        <Erreur etat={etat} />
      </form>
    </details>
  );
}

/** Conclusion : niveau de risque, diffusion, conclusion (mode « motivée »), motivation ; enregistrer ou soumettre. */
export function FormulaireConclusion({
  action,
  cache,
  mode,
  conclusions,
  calculee,
  niveaux,
  diffusions,
  initial,
  soumettre,
  bloquants,
}: {
  action: Action;
  cache: Record<string, string>;
  mode: "calculee" | "motivee";
  conclusions: Option[];
  calculee: string;
  niveaux: Option[];
  diffusions: Option[];
  initial: { observations: string; niveau_risque: string; diffusion: string; conclusion: string; motivation: string };
  /** L'inspecteur principal peut soumettre. */
  soumettre: boolean;
  /** Ce qui bloque la soumission hors de ce formulaire (écarts non discutés). */
  bloquants: string[];
}) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  const v = etat.valeurs;
  const depart = v
    ? { observations: un(v.observations), niveau_risque: un(v.niveau_risque), diffusion: un(v.diffusion), conclusion: un(v.conclusion), motivation: un(v.motivation) }
    : initial;
  const [conclusion, setConclusion] = useState(depart.conclusion || calculee);
  const [motivation, setMotivation] = useState(depart.motivation);
  const [risque, setRisque] = useState(depart.niveau_risque);
  const retenue = mode === "calculee" ? calculee : conclusion;
  const exigee = mode === "calculee" || retenue !== calculee;
  const manque = [
    ...bloquants,
    ...(!risque ? ["Choisissez le niveau de risque."] : []),
    ...(exigee && motivation.trim().length < 3 ? ["Motivez la conclusion."] : []),
  ];
  return (
    <form action={agir} className="rp-c" key={etat.n}>
      <Caches cache={cache} />
      {mode === "motivee" ? (
        <label className="v-field">
          <span>Conclusion retenue</span>
          <select name="conclusion" className="v-input" value={conclusion} onChange={(e) => setConclusion(e.target.value)}>
            {conclusions.map((c) => (
              <option key={c.code} value={c.code}>
                {c.libelle}
                {c.code === calculee ? " (calculée)" : ""}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="v-field">
        <span>Niveau de risque (huis clos)</span>
        <select name="niveau_risque" className="v-input" value={risque} onChange={(e) => setRisque(e.target.value)}>
          <option value="">Choisir…</option>
          {niveaux.map((n) => (
            <option key={n.code} value={n.code}>
              {n.libelle}
            </option>
          ))}
        </select>
      </label>
      <label className="v-field">
        <span>Diffusion</span>
        <select name="diffusion" className="v-input" defaultValue={depart.diffusion}>
          {diffusions.map((d) => (
            <option key={d.code} value={d.code}>
              {d.libelle}
            </option>
          ))}
        </select>
      </label>
      <label className="v-field">
        <span>Motivation de l&apos;inspecteur{exigee ? " (obligatoire)" : ""}</span>
        <textarea name="motivation" className="v-input" rows={3} maxLength={4000} value={motivation} onChange={(e) => setMotivation(e.target.value)} placeholder="Pourquoi cette conclusion…" />
      </label>
      <label className="v-field">
        <span>Observations générales</span>
        <textarea name="observations" className="v-input" rows={3} maxLength={8000} defaultValue={depart.observations} placeholder="Contexte, points forts, documents consultés…" />
      </label>
      <Erreur etat={etat} />
      {etat.ok ? (
        <p className="frm-ok" role="status">
          {etat.ok}
        </p>
      ) : null}
      <div className="rp-a">
        {soumettre ? (
          <button type="submit" name="geste" value="soumettre" className="v-btn" disabled={enCours || manque.length > 0}>
            {enCours ? "…" : "Soumettre le rapport"}
          </button>
        ) : null}
        <button type="submit" name="geste" value="enregistrer" className="v-btn ghost" disabled={enCours}>
          Enregistrer
        </button>
      </div>
      {soumettre && manque.length ? (
        <ul className="rp-manque">
          {manque.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      ) : null}
    </form>
  );
}
