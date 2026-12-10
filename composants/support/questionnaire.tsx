"use client";

import Link from "next/link";
import { useActionState } from "react";
import { repondreQuestionnaireAction } from "@/app/actions/support";
import type { EtatForm } from "@/lib/etat-form";
import { AFFIRMATIONS_SUS, ECHELLE_SUS } from "@/modules/support/regles";

// Le questionnaire de satisfaction (SUS, OF-11) : dix affirmations, une
// case par ligne. Seuls les totaux de la campagne gardent les notes ; le
// journal dit qui a répondu, jamais quoi.

export function Questionnaire({ campagne }: { campagne: string }) {
  const [etat, agir, enCours] = useActionState<EtatForm, FormData>(repondreQuestionnaireAction, { n: 0 });
  if (etat.ok) {
    return (
      <div className="vide-c">
        <b>Merci</b>
        <span className="v-help">{etat.ok}</span>
        <Link className="v-btn" href="/aujourdhui">
          Retour à mes tâches
        </Link>
      </div>
    );
  }
  const v = etat.valeurs ?? {};
  return (
    <form action={agir} key={etat.n} className="frm sus-f" aria-busy={enCours || undefined}>
      <input type="hidden" name="campagne" value={campagne} />
      {etat.erreur ? (
        <p className="frm-e" role="alert">
          {etat.erreur}
        </p>
      ) : null}
      <ol className="sus-l">
        {AFFIRMATIONS_SUS.map((a, i) => (
          <li key={a}>
            <fieldset>
              <legend>
                <span className="sus-n">{i + 1}</span>
                {a}
              </legend>
              <div className="sus-e">
                {ECHELLE_SUS.map((e, k) => (
                  <label key={e}>
                    <input type="radio" name={`q${i + 1}`} value={k + 1} required defaultChecked={v[`q${i + 1}`] === String(k + 1)} />
                    <span>{e}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </li>
        ))}
      </ol>
      <div className="frm-a">
        <button type="submit" className="v-btn primary" disabled={enCours}>
          {enCours ? "Envoi…" : "Envoyer mes réponses"}
        </button>
        <span className="v-help">Une seule réponse par campagne ; elle ne se modifie pas.</span>
      </div>
    </form>
  );
}
