"use client";

import { useActionState, useState } from "react";
import type { EtatForm } from "@/lib/etat-form";
import { exclues, incompatibilites } from "@/modules/inspection/decisions-regles";
import { LIBELLES_FAMILLE_SUITE, FAMILLES_SUITE, type TypeSuite } from "@/modules/inspection/regles";

// Proposition d'une décision du directeur général (maquette : Conclue, cas
// « Non conforme ») : fondement et motivation, suites cochées famille par
// famille ; une suite qui ne se cumule pas avec une suite cochée se grise.
// Le serveur refait tous les contrôles ; une saisie refusée revient telle
// quelle.

type Action = (etat: EtatForm, fd: FormData) => Promise<EtatForm>;

const un = (v: string | string[] | undefined) => (Array.isArray(v) ? (v[0] ?? "") : (v ?? ""));

export function FormulaireDecision({
  action,
  cache,
  catalogue,
  incompatibles,
  penal,
}: {
  action: Action;
  cache: Record<string, string>;
  catalogue: TypeSuite[];
  incompatibles: [string, string][];
  /** Habilitation aux suites pénales : sans elle, elles ne se cochent pas. */
  penal: boolean;
}) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  const v = etat.valeurs;
  const [choisies, setChoisies] = useState<string[]>(() => (v ? [v.suite ?? []].flat() : []));
  const p = { suites: { catalogue, incompatibles } };
  const off = exclues(p, choisies);
  const conflits = incompatibilites(p, choisies);
  const basculer = (code: string) => setChoisies((l) => (l.includes(code) ? l.filter((x) => x !== code) : [...l, code]));
  return (
    <form action={agir} className="ddo-f" aria-busy={enCours || undefined} key={etat.n}>
      {Object.entries(cache).map(([k, x]) => (
        <input key={k} type="hidden" name={k} value={x} />
      ))}
      <label className="ddo-pl">
        <span>Fondement et motivation</span>
        <textarea
          name="motivation"
          className="v-input"
          rows={3}
          minLength={10}
          maxLength={4000}
          required
          placeholder="Textes applicables, écarts retenus, proportionnalité de la mesure…"
          defaultValue={un(v?.motivation)}
        />
      </label>
      <div className="su-l">
        {FAMILLES_SUITE.map((f) => {
          const l = catalogue.filter((t) => t.famille === f);
          if (!l.length) return null;
          return (
            <div key={f}>
              <small>
                {LIBELLES_FAMILLE_SUITE[f]}
                {f === "penale" ? " · accès restreint" : f === "disciplinaire" ? " · transmis à l'ordre" : ""}
              </small>
              {l.map((t) => {
                const pris = choisies.includes(t.code);
                const grise = (!pris && off.has(t.code)) || (f === "penale" && !penal);
                return (
                  <div key={t.code} className="su-c">
                    <label className={`check${grise ? " off" : ""}`}>
                      <input type="checkbox" name="suite" value={t.code} checked={pris} disabled={grise} onChange={() => basculer(t.code)} />
                      <span>
                        {t.libelle}
                        <small className="v-help">
                          {t.destinataire ? `Transmise à : ${t.destinataire}` : `Contrôle sous ${t.controle_jours} jours après notification`}
                          {t.verification ? " · vérification sur place" : ""}
                        </small>
                      </span>
                    </label>
                    {pris && t.duree ? (
                      <label className="ddo-pl su-p">
                        <span>Durée (jours)</span>
                        <input type="number" name={`${t.code}.duree`} className="v-input" min={1} max={3650} step={1} required defaultValue={un(v?.[`${t.code}.duree`])} />
                      </label>
                    ) : null}
                    {pris && t.montant ? (
                      <label className="ddo-pl su-p">
                        <span>Montant (F CFA)</span>
                        <input type="number" name={`${t.code}.montant`} className="v-input" min={1} step={1} required defaultValue={un(v?.[`${t.code}.montant`])} />
                      </label>
                    ) : null}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {conflits.length ? (
        <p className="v-help">
          {conflits.map(([a, b]) => `« ${a} » ne se cumule pas avec « ${b} ».`).join(" ")}
        </p>
      ) : incompatibles.length ? (
        <p className="v-help">
          {incompatibles
            .map(([a, b]) => {
              const nom = (c: string) => catalogue.find((t) => t.code === c)?.libelle ?? c;
              return `« ${nom(a)} » ne se cumule pas avec « ${nom(b)} ».`;
            })
            .join(" ")}
        </p>
      ) : null}
      <div className="rp-a">
        <button type="submit" className="v-btn sm" disabled={enCours || !choisies.length || conflits.length > 0}>
          {enCours ? "Enregistrement…" : "Proposer au directeur général"}
        </button>
      </div>
      {etat.erreur ? (
        <p className="frm-e" role="alert">
          {etat.erreur}
        </p>
      ) : null}
    </form>
  );
}
