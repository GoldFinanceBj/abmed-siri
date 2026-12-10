"use client";

import Link from "next/link";
import { useActionState } from "react";
import { creerDemandeAction } from "@/app/actions/support";
import type { EtatForm } from "@/lib/etat-form";
import { IMPACTS, LIBELLES_PRIORITE, PRIORITES } from "@/modules/support/regles";

// Écrire au support : un titre, l'effet sur le travail (qui fixe la
// priorité et les délais), ce qui se passe. L'écran d'où part la demande
// est joint sous forme de gabarit, sans identifiant.

const TAG = { bloquant: "t-alerte", majeur: "t-warn", mineur: "t-neutre" } as const;

export function NouvelleDemande({ depuis, depuisLibelle, retour }: { depuis: string | null; depuisLibelle: string | null; retour: string }) {
  const [etat, agir, enCours] = useActionState<EtatForm, FormData>(creerDemandeAction, { n: 0 });
  const v = etat.valeurs ?? {};
  const un = (k: string) => (typeof v[k] === "string" ? (v[k] as string) : "");
  return (
    <form action={agir} key={etat.n} className="frm sup-f" aria-busy={enCours || undefined}>
      {depuis ? <input type="hidden" name="ecran" value={depuis} /> : null}
      {etat.erreur ? (
        <p className="frm-e" role="alert">
          {etat.erreur}
        </p>
      ) : null}
      <div className="v-field">
        <label htmlFor="sup-titre">
          En quelques mots <span className="frm-r" aria-hidden>*</span>
        </label>
        <input id="sup-titre" name="titre" className="v-input" required minLength={3} maxLength={200} defaultValue={un("titre")} placeholder="Par exemple : la signature d'une AMM reste bloquée" />
      </div>
      <fieldset className="v-field sup-imp">
        <legend>
          Qu&apos;est-ce que cela vous empêche de faire ? <span className="frm-r" aria-hidden>*</span>
        </legend>
        {PRIORITES.map((p) => (
          <label key={p}>
            <input type="radio" name="priorite" value={p} required defaultChecked={un("priorite") === p} />
            <span>
              <b>{IMPACTS[p]}</b>
              <span className={`v-tag ${TAG[p]}`}>{LIBELLES_PRIORITE[p]}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="v-field">
        <label htmlFor="sup-desc">
          Ce qui se passe <span className="frm-r" aria-hidden>*</span>
        </label>
        <textarea
          id="sup-desc"
          name="description"
          className="v-input"
          rows={6}
          required
          maxLength={4000}
          defaultValue={un("description")}
          placeholder="Ce que vous faisiez, ce qui s'est affiché, ce que vous attendiez. Pas de donnée de santé ni de mot de passe."
          aria-describedby="sup-desc-a"
        />
        <span className="v-help" id="sup-desc-a">
          {depuisLibelle ? `L'écran « ${depuisLibelle} » est joint à la demande, sans le numéro du dossier ouvert. ` : ""}
          Ne collez ni donnée de santé, ni mot de passe : le support n&apos;en a pas besoin.
        </span>
      </div>
      <div className="frm-a">
        <Link href={retour} className="v-btn ghost">
          Annuler
        </Link>
        <button type="submit" className="v-btn primary" disabled={enCours}>
          {enCours ? "Envoi…" : "Envoyer au support"}
        </button>
      </div>
    </form>
  );
}
