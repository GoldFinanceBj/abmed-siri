"use client";

import { useActionState, useState } from "react";
import type { EtatForm } from "@/lib/etat-form";

// Formulaires des suites du rapport : un geste replié derrière son libellé
// (signature, envoi, relance, délai, avis, clôture…) et la saisie d'une
// réponse de l'établissement, écart par écart. Le serveur refait tous les
// contrôles ; une saisie refusée revient avec ce qui avait été tapé.

type Action = (etat: EtatForm, fd: FormData) => Promise<EtatForm>;
export type Option = { code: string; libelle: string };

export type ChampGeste =
  | { t: "date"; nom: string; libelle: string; requis?: boolean; min?: string; max?: string; defaut?: string }
  | { t: "choix"; nom: string; libelle: string; options: Option[]; requis?: boolean; defaut?: string }
  | { t: "nombre"; nom: string; libelle: string; min: number; max: number; defaut?: string; requis?: boolean }
  | { t: "texte"; nom: string; libelle: string; requis?: boolean; lignes?: number; max?: number; defaut?: string; indication?: string }
  | { t: "case"; nom: string; libelle: string; defaut?: boolean }
  | { t: "cases"; nom: string; libelle: string; options: Option[]; defaut?: string[] };

const un = (v: string | string[] | undefined) => (Array.isArray(v) ? (v[0] ?? "") : (v ?? ""));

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

function Champ({ c, v }: { c: ChampGeste; v: Record<string, string | string[]> | undefined }) {
  const saisi = v ? un(v[c.nom]) : undefined;
  switch (c.t) {
    case "date":
      return (
        <label className="ddo-pl">
          <span>{c.libelle}</span>
          <input type="date" name={c.nom} className="v-input" required={c.requis} min={c.min} max={c.max} defaultValue={saisi ?? c.defaut ?? ""} />
        </label>
      );
    case "choix":
      return (
        <label className="ddo-pl">
          <span>{c.libelle}</span>
          <select name={c.nom} className="v-input" required={c.requis} defaultValue={saisi ?? c.defaut ?? ""}>
            <option value="" disabled>
              Choisir…
            </option>
            {c.options.map((o) => (
              <option key={o.code} value={o.code}>
                {o.libelle}
              </option>
            ))}
          </select>
        </label>
      );
    case "nombre":
      return (
        <label className="ddo-pl">
          <span>{c.libelle}</span>
          <input type="number" name={c.nom} className="v-input" min={c.min} max={c.max} step={1} required={c.requis ?? true} defaultValue={saisi ?? c.defaut ?? ""} />
        </label>
      );
    case "texte":
      return (
        <label className="ddo-pl">
          <span>{c.libelle}</span>
          <textarea
            name={c.nom}
            className="v-input"
            rows={c.lignes ?? 2}
            maxLength={c.max ?? 2000}
            minLength={c.requis ? 3 : undefined}
            required={c.requis}
            placeholder={c.indication}
            defaultValue={saisi ?? c.defaut ?? ""}
          />
        </label>
      );
    case "case":
      return (
        <label className="frm-cc">
          <input type="checkbox" name={c.nom} defaultChecked={v ? un(v[c.nom]) === "on" : c.defaut} />
          <span>{c.libelle}</span>
        </label>
      );
    case "cases": {
      const pris = v ? [v[c.nom] ?? []].flat() : (c.defaut ?? []);
      return (
        <fieldset className="sui-cs">
          <legend>{c.libelle}</legend>
          {c.options.map((o) => (
            <label key={o.code} className="frm-cc">
              <input type="checkbox" name={c.nom} value={o.code} defaultChecked={pris.includes(o.code)} />
              <span>{o.libelle}</span>
            </label>
          ))}
        </fieldset>
      );
    }
  }
}

/** Un geste à saisie : replié derrière son libellé (`resume`), ou ouvert quand il n'en a pas. */
export function Geste({
  action,
  cache,
  resume,
  aide,
  champs,
  bouton,
  ouvert = false,
}: {
  action: Action;
  cache: Record<string, string>;
  resume?: string;
  aide?: string;
  champs: ChampGeste[];
  bouton: string;
  ouvert?: boolean;
}) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  const courts = champs.filter((c) => c.t !== "texte" && c.t !== "case" && c.t !== "cases");
  const autres = champs.filter((c) => c.t === "texte" || c.t === "case" || c.t === "cases");
  const formulaire = (
    <form action={agir} className="ddo-f" aria-busy={enCours || undefined} key={etat.n}>
      <Caches cache={cache} />
      {aide ? <p className="v-help">{aide}</p> : null}
      {courts.length ? (
        <div className="rp-2">
          {courts.map((c) => (
            <Champ key={c.nom} c={c} v={etat.valeurs} />
          ))}
        </div>
      ) : null}
      {autres.map((c) => (
        <Champ key={c.nom} c={c} v={etat.valeurs} />
      ))}
      <div className="rp-a">
        <button type="submit" className="v-btn sm" disabled={enCours}>
          {enCours ? "Enregistrement…" : bouton}
        </button>
      </div>
      <Erreur etat={etat} />
    </form>
  );
  if (!resume) return formulaire;
  return (
    <details className="ddo-x" open={ouvert || Boolean(etat.erreur)}>
      <summary>{resume}</summary>
      {formulaire}
    </details>
  );
}

export type EcartAReponse = {
  id: string;
  code: string;
  gravite: string;
  graviteLibelle: string;
  constat: string;
  /** L'écart appelle une action (sinon, une correction suffit). */
  actionRequise: boolean;
  /** Ce qui reste à faire, en clair (sans réponse, information complémentaire…). */
  etat: string;
};

const CHAMPS_ACTION = [
  ["cause", "Cause identifiée", 2, 2000],
  ["correction", "Correction immédiate", 2, 2000],
  ["action", "Action corrective ou préventive", 3, 4000],
  ["preuve", "Preuve attendue ou fournie", 2, 2000],
] as const;

/**
 * Réponse de l'établissement, reçue hors plateforme (courrier, courriel…) :
 * date, canal, puis une ligne par écart encore ouvert. Un écart laissé vide
 * reste « sans réponse ».
 */
export function FormulaireReponse({
  action,
  cache,
  ecarts,
  canaux,
  jour,
  depuis,
  echeance,
}: {
  action: Action;
  cache: Record<string, string>;
  ecarts: EcartAReponse[];
  canaux: Option[];
  jour: string;
  depuis: string;
  echeance: string | null;
}) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  const v = etat.valeurs;
  const [ouverts, setOuverts] = useState<Set<string>>(() => new Set(ecarts.map((e) => e.id)));
  const basculer = (id: string) =>
    setOuverts((x) => {
      const y = new Set(x);
      if (y.has(id)) y.delete(id);
      else y.add(id);
      return y;
    });
  return (
    <form action={agir} className="rp-f sui-r" aria-busy={enCours || undefined} key={etat.n}>
      <Caches cache={cache} />
      <fieldset className="rp-s">
        <legend>Réception</legend>
        <div className="rp-2">
          <label className="ddo-pl">
            <span>Reçue le</span>
            <input type="date" name="recue_le" className="v-input" required min={depuis} max={jour} defaultValue={v ? un(v.recue_le) : jour} />
          </label>
          <label className="ddo-pl">
            <span>Par</span>
            <select name="canal" className="v-input" required defaultValue={v ? un(v.canal) : ""}>
              <option value="" disabled>
                Choisir…
              </option>
              {canaux.map((o) => (
                <option key={o.code} value={o.code}>
                  {o.libelle}
                </option>
              ))}
            </select>
          </label>
        </div>
        {echeance ? <p className="v-help">Réponse attendue au plus tard le {echeance} : une réponse reçue après est inscrite hors délai.</p> : null}
      </fieldset>
      {ecarts.map((e) => (
        <fieldset key={e.id} className="rp-s sui-e">
          <legend>
            <button type="button" className="lien" aria-expanded={ouverts.has(e.id)} onClick={() => basculer(e.id)}>
              <span className={`ec-k ${e.graviteLibelle}`}>{e.code}</span> {e.graviteLibelle} · {e.etat}
            </button>
          </legend>
          <input type="hidden" name="ecart" value={e.id} />
          {ouverts.has(e.id) ? (
            <>
              <p className="v-help sui-c">{e.constat}</p>
              {e.actionRequise ? null : <p className="v-help">Écart mineur : une correction suffit, sans plan d&apos;action.</p>}
              <div className="rp-2">
                {CHAMPS_ACTION.filter(([k]) => e.actionRequise || k === "correction" || k === "preuve").map(([k, l, lignes, max]) => (
                  <label key={k} className="ddo-pl">
                    <span>
                      {l}
                      {k === "action" && e.actionRequise ? " (obligatoire)" : ""}
                      {k === "correction" && !e.actionRequise ? " (obligatoire)" : ""}
                    </span>
                    <textarea name={`${e.id}.${k}`} className="v-input" rows={lignes} maxLength={max} defaultValue={v ? un(v[`${e.id}.${k}`]) : ""} />
                  </label>
                ))}
              </div>
              {e.actionRequise ? (
                <div className="rp-2">
                  <label className="ddo-pl">
                    <span>Responsable (obligatoire)</span>
                    <input name={`${e.id}.responsable`} className="v-input" maxLength={200} defaultValue={v ? un(v[`${e.id}.responsable`]) : ""} placeholder="Fonction ou nom" />
                  </label>
                  <label className="ddo-pl">
                    <span>Échéance (obligatoire)</span>
                    <input type="date" name={`${e.id}.echeance`} className="v-input" defaultValue={v ? un(v[`${e.id}.echeance`]) : ""} />
                  </label>
                </div>
              ) : null}
            </>
          ) : (
            <p className="v-help">Pas de réponse sur cet écart dans ce courrier.</p>
          )}
        </fieldset>
      ))}
      <div className="rp-a">
        <button type="submit" className="v-btn sm" disabled={enCours}>
          {enCours ? "Enregistrement…" : "Enregistrer la réponse"}
        </button>
        <span className="v-help">L&apos;évaluation commence : l&apos;évaluateur donne son avis action par action.</span>
      </div>
      <Erreur etat={etat} />
    </form>
  );
}
