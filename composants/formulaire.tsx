"use client";

import Link from "next/link";
import { useActionState, useId, type CSSProperties } from "react";
import type { EtatForm } from "@/lib/etat-form";

// Formulaire de saisie décrit par ses champs. Une saisie refusée revient avec
// ce qui avait été tapé (le formulaire est remonté sur les valeurs renvoyées)
// et la phrase qui dit quoi corriger ; une saisie acceptée mène à la fiche.

/** Une option « retirée » n'est montrée que si c'est la valeur déjà enregistrée. */
export type Option = { code: string; libelle: string; retire?: boolean };

export type Champ =
  | { titre: string; aide?: string }
  | {
      nom: string;
      libelle: string;
      type?: "texte" | "courriel" | "tel" | "date" | "decimal" | "zone" | "choix" | "cases" | "case";
      options?: Option[];
      /** Choix : libellé de l'option vide (absent : un choix est imposé). */
      vide?: string;
      aide?: string;
      exemple?: string;
      requis?: boolean;
      /** Occupe toute la largeur de la grille. */
      large?: boolean;
      /** Colonnes occupées sur douze (six par défaut). */
      span?: number;
      max?: number;
    };

export type Valeurs = Record<string, string | string[] | undefined>;

const liste = (x: string | string[] | undefined) => (Array.isArray(x) ? x : x ? [x] : []);
const un = (x: string | string[] | undefined) => (Array.isArray(x) ? (x[0] ?? "") : (x ?? ""));

export function Formulaire({
  action,
  champs,
  valeurs,
  cache,
  envoyer,
  annuler,
  compact,
}: {
  action: (etat: EtatForm, fd: FormData) => Promise<EtatForm>;
  champs: Champ[];
  valeurs?: Valeurs;
  /** Champs cachés (identifiants). */
  cache?: Record<string, string>;
  envoyer: string;
  annuler?: string;
  compact?: boolean;
}) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  const id = useId();
  const v: Valeurs = etat.valeurs ?? valeurs ?? {};
  return (
    <form action={agir} key={etat.n} className={`frm${compact ? " compact" : ""}`} aria-busy={enCours || undefined}>
      {Object.entries(cache ?? {}).map(([k, x]) => (
        <input key={k} type="hidden" name={k} value={x} />
      ))}
      {etat.erreur ? (
        <p className="frm-e" role="alert">
          {etat.erreur}
        </p>
      ) : etat.ok ? (
        <p className="frm-ok" role="status">
          {etat.ok}
        </p>
      ) : null}
      <div className="frm-g">
        {champs.map((c, k) => {
          if (!("nom" in c)) {
            return (
              <div className="frm-t" key={`t${k}`}>
                <h3>{c.titre}</h3>
                {c.aide ? <p className="v-help">{c.aide}</p> : null}
              </div>
            );
          }
          const cle = `${id}-${c.nom}`;
          const aide = c.aide ? <span className="v-help" id={`${cle}-a`}>{c.aide}</span> : null;
          const commun = {
            id: cle,
            name: c.nom,
            required: c.requis,
            "aria-describedby": c.aide ? `${cle}-a` : undefined,
          };
          const classe = "v-field";
          const span = c.span ?? (c.large || c.type === "zone" || c.type === "cases" ? 12 : 6);
          // Sur téléphone, les petits champs (dosage, unité) restent par deux ; les autres prennent la ligne.
          const style = { "--s": span, "--sm": span <= 4 ? 6 : 12 } as CSSProperties;
          if (c.type === "case") {
            return (
              <label className={`${classe} frm-c`} key={c.nom} style={style}>
                <input type="checkbox" {...commun} defaultChecked={un(v[c.nom]) === "on"} />
                <span>
                  <b>{c.libelle}</b>
                  {aide}
                </span>
              </label>
            );
          }
          if (c.type === "cases") {
            const coches = new Set(liste(v[c.nom]));
            return (
              <fieldset className={classe} key={c.nom} style={style} aria-describedby={c.aide ? `${cle}-a` : undefined}>
                <legend>
                  {c.libelle}
                  {c.requis ? <span className="frm-r" aria-hidden> *</span> : null}
                </legend>
                <div className="frm-cs">
                  {(c.options ?? []).map((o) => (
                    <label key={o.code} className="frm-cc">
                      <input type="checkbox" name={c.nom} value={o.code} defaultChecked={coches.has(o.code)} />
                      <span>{o.libelle}</span>
                    </label>
                  ))}
                </div>
                {aide}
              </fieldset>
            );
          }
          let entree: React.ReactNode;
          if (c.type === "zone") {
            entree = <textarea className="v-input" rows={3} maxLength={c.max} placeholder={c.exemple} defaultValue={un(v[c.nom])} {...commun} />;
          } else if (c.type === "choix") {
            const courant = un(v[c.nom]);
            const options = (c.options ?? [])
              .filter((o) => !o.retire || o.code === courant)
              .map((o) => (o.retire ? { ...o, libelle: `${o.libelle} (retiré de la liste)` } : o));
            // Une valeur enregistrée absente de la liste reste affichée et conservée.
            const hors = courant && !options.some((o) => o.code === courant) ? [{ code: courant, libelle: `${courant} (hors liste)` }] : [];
            entree = (
              <select className="v-input" defaultValue={courant} {...commun}>
                {c.vide !== undefined || !courant ? <option value="">{c.vide ?? "Choisir…"}</option> : null}
                {[...options, ...hors].map((o) => (
                  <option key={o.code} value={o.code}>
                    {o.libelle}
                  </option>
                ))}
              </select>
            );
          } else {
            const type = c.type === "courriel" ? "email" : c.type === "tel" ? "tel" : c.type === "date" ? "date" : "text";
            entree = (
              <input
                className="v-input"
                type={type}
                inputMode={c.type === "decimal" ? "decimal" : undefined}
                maxLength={c.max}
                placeholder={c.exemple}
                defaultValue={un(v[c.nom])}
                autoComplete="off"
                {...commun}
              />
            );
          }
          return (
            <div className={classe} key={c.nom} style={style}>
              <label htmlFor={cle}>
                {c.libelle}
                {c.requis ? <span className="frm-r" aria-hidden> *</span> : null}
              </label>
              {entree}
              {aide}
            </div>
          );
        })}
      </div>
      <div className="frm-a">
        <button type="submit" className="v-btn" disabled={enCours}>
          {enCours ? "Enregistrement…" : envoyer}
        </button>
        {annuler ? (
          <Link className="v-btn ghost" href={annuler} scroll={false}>
            Annuler
          </Link>
        ) : null}
      </div>
    </form>
  );
}

/** Un geste d'un seul bouton (retirer…) ; un refus s'affiche à côté, en une phrase. */
export function BoutonAction({
  action,
  cache,
  libelle,
  titre,
  classe = "v-btn ghost sm",
}: {
  action: (etat: EtatForm, fd: FormData) => Promise<EtatForm>;
  cache: Record<string, string>;
  libelle: string;
  /** Nom complet du geste, lu par les lecteurs d'écran. */
  titre?: string;
  classe?: string;
}) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  return (
    <form action={agir} className="frm-b">
      {Object.entries(cache).map(([k, x]) => (
        <input key={k} type="hidden" name={k} value={x} />
      ))}
      <button type="submit" className={classe} disabled={enCours} aria-label={titre}>
        {enCours ? "…" : libelle}
      </button>
      {etat.erreur ? (
        <span className="frm-be" role="alert">
          {etat.erreur}
        </span>
      ) : null}
    </form>
  );
}
