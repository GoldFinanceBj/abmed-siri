"use client";

import { useActionState, useState } from "react";
import type { EtatForm } from "@/lib/etat-form";
import { CRITERES_GRAVITE, LIBELLES_CRITERE, LIBELLES_ROLE_PRODUIT, type Contenu } from "@/modules/vigilance/cas-regles";

// L'évaluation d'un cas, sur la dernière version (son numéro part avec elle et
// le serveur le revérifie) : gravité (critères ICH E2A), codage de chaque effet
// (terme, code MedDRA facultatif tant que la licence n'est pas obtenue),
// imputabilité de chaque couple médicament suspect × effet dans les catégories
// des réglages (OMS-UMC par défaut), avis motivé.

type Action = (etat: EtatForm, fd: FormData) => Promise<EtatForm>;
type Categorie = { code: string; libelle: string };
type Brouillon = { criteres: string[]; codage: { terme: string; code: string }[]; imputabilite: Record<string, string>; avis: string };

const cle = (p: number, e: number) => `${p}:${e}`;

function lire(x: unknown): Brouillon | null {
  if (typeof x !== "string") return null;
  try {
    const e = JSON.parse(x) as { criteres?: string[]; codage?: { effet: number; terme: string; code: string | null }[]; imputabilite?: { produit: number; effet: number; categorie: string }[]; avis?: string };
    return {
      criteres: e.criteres ?? [],
      codage: (e.codage ?? []).map((c) => ({ terme: c.terme, code: c.code ?? "" })),
      imputabilite: Object.fromEntries((e.imputabilite ?? []).map((i) => [cle(i.produit, i.effet), i.categorie])),
      avis: e.avis ?? "",
    };
  } catch {
    return null;
  }
}

export function EvaluationCas({
  action,
  cas,
  version,
  contenu,
  categories,
  methode,
  precedente,
}: {
  action: Action;
  cas: string;
  version: number;
  contenu: Contenu;
  categories: Categorie[];
  methode: string;
  /** La dernière évaluation (d'une version antérieure), pour repartir de son codage et de son imputabilité. */
  precedente?: { criteres: string[]; codage: { effet: number; terme: string; code: string | null }[]; imputabilite: { produit: number; effet: number; categorie: string }[]; avis: string } | null;
}) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  return <Corps key={etat.n} etat={etat} agir={agir} enCours={enCours} cas={cas} version={version} contenu={contenu} categories={categories} methode={methode} precedente={precedente} />;
}

function Corps({
  etat,
  agir,
  enCours,
  cas,
  version,
  contenu,
  categories,
  methode,
  precedente,
}: {
  etat: EtatForm;
  agir: (fd: FormData) => void;
  enCours: boolean;
  cas: string;
  version: number;
  contenu: Contenu;
  categories: Categorie[];
  methode: string;
  precedente?: Parameters<typeof EvaluationCas>[0]["precedente"];
}) {
  const suspects = contenu.produits.map((p, i) => ({ p, i })).filter((x) => x.p.role !== "concomitant");
  const [b, setB] = useState<Brouillon>(() => {
    const repris = lire(etat.valeurs?.evaluation);
    if (repris) return repris;
    return {
      criteres: precedente?.criteres ?? [...new Set(contenu.effets.flatMap((e) => e.criteres))],
      codage: contenu.effets.map((_, i) => {
        const c = precedente?.codage.find((x) => x.effet === i);
        return { terme: c?.terme ?? "", code: c?.code ?? "" };
      }),
      imputabilite: Object.fromEntries(
        (precedente?.imputabilite ?? []).filter((x) => x.produit < contenu.produits.length && x.effet < contenu.effets.length).map((x) => [cle(x.produit, x.effet), x.categorie]),
      ),
      avis: precedente?.avis ?? "",
    };
  });
  const json = JSON.stringify({
    version,
    criteres: b.criteres,
    codage: b.codage.map((c, effet) => ({ effet, terme: c.terme, code: c.code })),
    imputabilite: suspects.flatMap(({ i: produit }) => contenu.effets.map((_, effet) => ({ produit, effet, categorie: b.imputabilite[cle(produit, effet)] ?? "" }))),
    avis: b.avis,
  });
  const grave = b.criteres.length > 0;
  return (
    <form action={agir} className="vig-ev" aria-busy={enCours || undefined}>
      <input type="hidden" name="cas" value={cas} />
      <input type="hidden" name="evaluation" value={json} />
      {etat.erreur ? (
        <p className="frm-e" role="alert">
          {etat.erreur}
        </p>
      ) : null}

      <fieldset className="vig-cg">
        <legend>Gravité retenue (ICH E2A)</legend>
        <div className="frm-cs">
          {CRITERES_GRAVITE.map((c) => (
            <label key={c} className="frm-cc">
              <input
                type="checkbox"
                checked={b.criteres.includes(c)}
                onChange={(x) => setB((y) => ({ ...y, criteres: x.target.checked ? [...y.criteres, c] : y.criteres.filter((k) => k !== c) }))}
              />
              {LIBELLES_CRITERE[c]}
            </label>
          ))}
        </div>
        <p className="v-help">{grave ? "Cas grave." : "Aucun critère coché : cas non grave."}</p>
      </fieldset>

      <div className="vig-ev-s">
        <h3>Codage des effets</h3>
        <p className="v-help">Un terme par effet. Le code MedDRA (huit chiffres) se saisit dès que la licence est obtenue.</p>
        {contenu.effets.map((e, i) => (
          <div key={i} className="vig-cod">
            <p>
              <b>Effet {i + 1}.</b> {e.description}
            </p>
            <div className="vig-cod-c">
              <label className="v-field">
                <span>Terme</span>
                <input
                  className="v-input"
                  required
                  minLength={2}
                  maxLength={200}
                  value={b.codage[i]?.terme ?? ""}
                  onChange={(x) => setB((y) => ({ ...y, codage: y.codage.map((c, k) => (k === i ? { ...c, terme: x.target.value } : c)) }))}
                  placeholder="Ex. : Éruption cutanée"
                />
              </label>
              <label className="v-field">
                <span>Code MedDRA</span>
                <input
                  className="v-input verif-c"
                  inputMode="numeric"
                  pattern="\d{8}"
                  maxLength={8}
                  value={b.codage[i]?.code ?? ""}
                  onChange={(x) => setB((y) => ({ ...y, codage: y.codage.map((c, k) => (k === i ? { ...c, code: x.target.value.replace(/\D/g, "") } : c)) }))}
                  placeholder="facultatif"
                />
              </label>
            </div>
          </div>
        ))}
      </div>

      <div className="vig-ev-s">
        <h3>Imputabilité ({methode})</h3>
        <div className="tab-w">
          <table className="t vig-imp">
            <thead>
              <tr>
                <th>Médicament</th>
                {contenu.effets.map((_, i) => (
                  <th key={i}>Effet {i + 1}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {suspects.map(({ p, i: pi }) => (
                <tr key={pi}>
                  <td>
                    <b>{p.nom}</b>
                    <div className="v-help">{LIBELLES_ROLE_PRODUIT[p.role]}</div>
                  </td>
                  {contenu.effets.map((_, ei) => (
                    <td key={ei}>
                      <select
                        className="v-input"
                        required
                        aria-label={`Imputabilité de ${p.nom} pour l'effet ${ei + 1}`}
                        value={b.imputabilite[cle(pi, ei)] ?? ""}
                        onChange={(x) => setB((y) => ({ ...y, imputabilite: { ...y.imputabilite, [cle(pi, ei)]: x.target.value } }))}
                      >
                        <option value="">Choisir…</option>
                        {categories.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.libelle}
                          </option>
                        ))}
                      </select>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {contenu.produits.some((p) => p.role === "concomitant") ? <p className="v-help">Les médicaments concomitants ne s&apos;imputent pas.</p> : null}
      </div>

      <label className="v-field">
        <span>Avis motivé</span>
        <textarea className="v-input" required minLength={3} maxLength={4000} rows={4} value={b.avis} onChange={(x) => setB((y) => ({ ...y, avis: x.target.value }))} placeholder="Chronologie, évolution à l'arrêt, autres causes possibles, conclusion." />
      </label>
      <div className="ses-a">
        <button type="submit" className="v-btn" disabled={enCours}>
          {enCours ? "Enregistrement…" : `Enregistrer l'évaluation de la version ${version}`}
        </button>
        <span className="v-help">L&apos;évaluation ne se modifie plus ; une information nouvelle appelle une nouvelle évaluation.</span>
      </div>
    </form>
  );
}
