"use client";

import { useActionState, useId, useState } from "react";
import { Icone } from "@/composants/icones";
import type { EtatForm } from "@/lib/etat-form";
import {
  ACTIONS_PRODUIT,
  CANAUX_SAISIE,
  CRITERES_GRAVITE,
  DECLARANTS,
  ISSUES,
  LIBELLES_ACTION_PRODUIT,
  LIBELLES_CANAL_CAS,
  LIBELLES_CRITERE,
  LIBELLES_DECLARANT,
  LIBELLES_ISSUE,
  LIBELLES_NATURE_CAS,
  LIBELLES_ROLE_PRODUIT,
  LIBELLES_UNITE_AGE,
  NATURES_CAS,
  ROLES_PRODUIT,
  UNITES_AGE,
  type Contenu,
} from "@/modules/vigilance/cas-regles";

// Saisie structurée d'un cas (éléments ICH E2B) : le patient, les
// médicaments (suspects, concomitants, en interaction), les effets avec leur
// gravité et leur issue, le récit. Sert à l'agent qui enregistre un cas reçu
// autrement qu'en ligne, à l'agent qui ajoute une information (nouvelle
// version, partie de la dernière), au titulaire depuis son portail. Le
// contenu part en JSON ; le serveur le relit par son schéma. Une saisie
// refusée revient telle quelle.

type Action = (etat: EtatForm, fd: FormData) => Promise<EtatForm>;
export type Choix = { id: string; libelle: string };

type Txt = string;
type ProduitS = { k: number; role: string; nom: Txt; autorisation_id: string; substance: Txt; lot: Txt; voie: Txt; posologie: Txt; debut: Txt; fin: Txt; indication: Txt; action: Txt; dose: Txt };
type EffetS = { k: number; description: Txt; debut: Txt; fin: Txt; issue: string; criteres: string[] };
type PatientS = { initiales: Txt; sexe: Txt; age: Txt; unite_age: Txt; naissance: Txt; poids_kg: Txt; grossesse: Txt; antecedents: Txt };
type Etat = { patient: PatientS; produits: ProduitS[]; effets: EffetS[]; recit: Txt; lieu: Txt };

let cle = 0;
const s = (x: unknown) => (x === null || x === undefined ? "" : String(x));
const produitVide = (role = "suspect"): ProduitS => ({ k: ++cle, role, nom: "", autorisation_id: "", substance: "", lot: "", voie: "", posologie: "", debut: "", fin: "", indication: "", action: "", dose: "" });
const effetVide = (): EffetS => ({ k: ++cle, description: "", debut: "", fin: "", issue: "inconnue", criteres: [] });

function depuis(c: Partial<Contenu> | null | undefined): Etat {
  const p = c?.patient;
  return {
    patient: {
      initiales: s(p?.initiales), sexe: s(p?.sexe), age: s(p?.age), unite_age: s(p?.unite_age) || "annee", naissance: s(p?.naissance),
      poids_kg: s(p?.poids_kg), grossesse: p?.grossesse === true ? "oui" : p?.grossesse === false ? "non" : "", antecedents: s(p?.antecedents),
    },
    produits: c?.produits?.length
      ? c.produits.map((x) => ({
          k: ++cle, role: x.role, nom: x.nom, autorisation_id: s(x.autorisation_id), substance: s(x.substance), lot: s(x.lot), voie: s(x.voie),
          posologie: s(x.posologie), debut: s(x.debut), fin: s(x.fin), indication: s(x.indication), action: s(x.action), dose: s(x.dose),
        }))
      : [produitVide()],
    effets: c?.effets?.length
      ? c.effets.map((x) => ({ k: ++cle, description: x.description, debut: s(x.debut), fin: s(x.fin), issue: x.issue, criteres: [...x.criteres] }))
      : [effetVide()],
    recit: s(c?.recit),
    lieu: s(c?.lieu),
  };
}

/** Ce qui part au serveur : sans les clés d'affichage ; l'âge sans valeur n'a pas d'unité. */
function versJson(e: Etat): string {
  return JSON.stringify({
    patient: { ...e.patient, unite_age: e.patient.age.trim() ? e.patient.unite_age : "" },
    produits: e.produits.map(({ k: _k, ...x }) => x),
    effets: e.effets.map(({ k: _k, ...x }) => x),
    recit: e.recit,
    lieu: e.lieu,
  });
}

function lireJson(x: unknown): Partial<Contenu> | null {
  if (typeof x !== "string") return null;
  try {
    return JSON.parse(x) as Partial<Contenu>;
  } catch {
    return null;
  }
}

export type Mode =
  | { t: "agent" }
  | { t: "portail"; organisations: Choix[] }
  | { t: "complement"; cas: string; origine: string };

export function SaisieCas({
  action,
  mode,
  initial,
  medicaments,
  jour,
  bouton,
}: {
  action: Action;
  mode: Mode;
  initial?: Contenu | null;
  medicaments: Choix[];
  jour: string;
  bouton: string;
}) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  return <Corps key={etat.n} etat={etat} agir={agir} enCours={enCours} mode={mode} initial={initial} medicaments={medicaments} jour={jour} bouton={bouton} />;
}

function Corps({
  etat,
  agir,
  enCours,
  mode,
  initial,
  medicaments,
  jour,
  bouton,
}: {
  etat: EtatForm;
  agir: (fd: FormData) => void;
  enCours: boolean;
  mode: Mode;
  initial?: Contenu | null;
  medicaments: Choix[];
  jour: string;
  bouton: string;
}) {
  const v = etat.valeurs ?? {};
  const un = (k: string) => (typeof v[k] === "string" ? (v[k] as string) : "");
  const [e, setE] = useState<Etat>(() => depuis(lireJson(v.contenu) ?? initial));
  const liste = `vig-med-${useId()}`;
  const parLibelle = new Map(medicaments.map((m) => [m.libelle, m.id]));
  const pat = (p: Partial<PatientS>) => setE((x) => ({ ...x, patient: { ...x.patient, ...p } }));
  const prod = (k: number, p: Partial<ProduitS>) => setE((x) => ({ ...x, produits: x.produits.map((y) => (y.k === k ? { ...y, ...p } : y)) }));
  const eff = (k: number, p: Partial<EffetS>) => setE((x) => ({ ...x, effets: x.effets.map((y) => (y.k === k ? { ...y, ...p } : y)) }));
  const nomProduit = (k: number, nom: string) => {
    // Un médicament choisi dans la liste du référentiel est rattaché à son AMM ; le nom gardé est celui du produit.
    const id = parLibelle.get(nom);
    prod(k, id ? { nom: nom.split(" · ")[0]!, autorisation_id: id } : { nom, autorisation_id: "" });
  };
  const amm = (id: string) => medicaments.find((m) => m.id === id)?.libelle.split(" · ").slice(1).join(" · ");

  return (
    <form action={agir} className="vig-s" aria-busy={enCours || undefined}>
      <input type="hidden" name="contenu" value={versJson(e)} />
      {mode.t === "complement" ? <input type="hidden" name="cas" value={mode.cas} /> : null}
      {etat.erreur ? (
        <p className="frm-e" role="alert">
          {etat.erreur}
        </p>
      ) : null}

      {mode.t === "agent" ? (
        <section className="v-card par-s">
          <h2 className="cal-h">Réception</h2>
          <div className="vig-g3">
            <label className="v-field">
              <span>Reçu par</span>
              <select className="v-input" name="canal" required defaultValue={un("canal")}>
                <option value="">Choisir…</option>
                {CANAUX_SAISIE.map((c) => (
                  <option key={c} value={c}>
                    {LIBELLES_CANAL_CAS[c]}
                  </option>
                ))}
              </select>
            </label>
            <label className="v-field">
              <span>Déclarant</span>
              <select className="v-input" name="declarant" required defaultValue={un("declarant")}>
                <option value="">Choisir…</option>
                {DECLARANTS.map((d) => (
                  <option key={d} value={d}>
                    {LIBELLES_DECLARANT[d]}
                  </option>
                ))}
              </select>
            </label>
            <label className="v-field">
              <span>Nature</span>
              <select className="v-input" name="nature" required defaultValue={un("nature") || "effet_indesirable"}>
                {NATURES_CAS.map((n) => (
                  <option key={n} value={n}>
                    {LIBELLES_NATURE_CAS[n]}
                  </option>
                ))}
              </select>
            </label>
            <label className="v-field">
              <span>Nom du déclarant (facultatif)</span>
              <input className="v-input" name="declarant_nom" maxLength={200} defaultValue={un("declarant_nom")} />
            </label>
            <label className="v-field">
              <span>Téléphone ou courriel (facultatif)</span>
              <input className="v-input" name="declarant_contact" maxLength={200} defaultValue={un("declarant_contact")} />
            </label>
          </div>
          <p className="v-help">Les coordonnées ne sont lues que par qui trie ou évalue ; elles n&apos;entrent ni au journal, ni dans les notifications, ni dans un échange E2B.</p>
        </section>
      ) : mode.t === "portail" ? (
        <section className="v-card par-s">
          <h2 className="cal-h">Déclaration</h2>
          <div className="vig-g3">
            <label className="v-field">
              <span>Au nom de</span>
              <select className="v-input" name="organisation" required defaultValue={un("organisation") || (mode.organisations.length === 1 ? mode.organisations[0]!.id : "")}>
                {mode.organisations.length > 1 ? <option value="">Choisir…</option> : null}
                {mode.organisations.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.libelle}
                  </option>
                ))}
              </select>
            </label>
            <label className="v-field">
              <span>Nature</span>
              <select className="v-input" name="nature" required defaultValue={un("nature") || "effet_indesirable"}>
                {NATURES_CAS.map((n) => (
                  <option key={n} value={n}>
                    {LIBELLES_NATURE_CAS[n]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </section>
      ) : (
        <p className="v-help">
          Repartez de la dernière version : corrigez, complétez, ajoutez un médicament ou un effet. Elle devient la version suivante ({mode.origine}) ; les
          précédentes restent lisibles.
        </p>
      )}

      <section className="v-card par-s">
        <h2 className="cal-h">Patient</h2>
        <div className="vig-g3">
          <label className="v-field">
            <span>Initiales</span>
            <input className="v-input" value={e.patient.initiales} maxLength={10} onChange={(x) => pat({ initiales: x.target.value })} placeholder="K. A." />
          </label>
          <label className="v-field">
            <span>Sexe</span>
            <select className="v-input" value={e.patient.sexe} onChange={(x) => pat({ sexe: x.target.value })}>
              <option value="">Non précisé</option>
              <option value="F">Féminin</option>
              <option value="M">Masculin</option>
            </select>
          </label>
          <div className="v-field">
            <span>Âge</span>
            <div className="vig-age">
              <input className="v-input" type="number" min={0} max={150} value={e.patient.age} onChange={(x) => pat({ age: x.target.value })} aria-label="Âge" />
              <select className="v-input" value={e.patient.unite_age} onChange={(x) => pat({ unite_age: x.target.value })} aria-label="Unité de l'âge">
                {UNITES_AGE.map((u) => (
                  <option key={u} value={u}>
                    {LIBELLES_UNITE_AGE[u][1]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <label className="v-field">
            <span>Date de naissance</span>
            <input className="v-input" type="date" max={jour} value={e.patient.naissance} onChange={(x) => pat({ naissance: x.target.value })} />
          </label>
          <label className="v-field">
            <span>Poids (kg)</span>
            <input className="v-input" type="number" min={0.2} max={400} step="0.1" value={e.patient.poids_kg} onChange={(x) => pat({ poids_kg: x.target.value })} />
          </label>
          <label className="v-field">
            <span>Grossesse</span>
            <select className="v-input" value={e.patient.grossesse} onChange={(x) => pat({ grossesse: x.target.value })}>
              <option value="">Non précisé</option>
              <option value="oui">Oui</option>
              <option value="non">Non</option>
            </select>
          </label>
        </div>
        <label className="v-field">
          <span>Antécédents utiles</span>
          <textarea className="v-input" rows={2} maxLength={2000} value={e.patient.antecedents} onChange={(x) => pat({ antecedents: x.target.value })} />
        </label>
      </section>

      <section className="v-card par-s">
        <h2 className="cal-h">Médicaments et vaccins</h2>
        <datalist id={liste}>
          {medicaments.map((m) => (
            <option key={m.id} value={m.libelle} />
          ))}
        </datalist>
        <ol className="vig-l">
          {e.produits.map((p, i) => (
            <li key={p.k} className="vig-i">
              <div className="vig-ih">
                <b>Médicament {i + 1}</b>
                {e.produits.length > 1 ? (
                  <button type="button" className="lien" onClick={() => setE((x) => ({ ...x, produits: x.produits.filter((y) => y.k !== p.k) }))}>
                    Retirer
                  </button>
                ) : null}
              </div>
              <div className="vig-g3">
                <label className="v-field">
                  <span>Rôle</span>
                  <select className="v-input" value={p.role} onChange={(x) => prod(p.k, { role: x.target.value })}>
                    {ROLES_PRODUIT.map((r) => (
                      <option key={r} value={r}>
                        {LIBELLES_ROLE_PRODUIT[r]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="v-field vig-l2">
                  <span>Nom</span>
                  <input className="v-input" required minLength={2} maxLength={200} list={liste} value={p.autorisation_id ? `${p.nom} · ${amm(p.autorisation_id) ?? ""}` : p.nom} onChange={(x) => nomProduit(p.k, x.target.value)} placeholder="Tapez pour chercher au référentiel" />
                  {p.autorisation_id ? <small className="v-help">Rattaché au référentiel.</small> : null}
                </label>
                <label className="v-field">
                  <span>Lot</span>
                  <input className="v-input" maxLength={60} value={p.lot} onChange={(x) => prod(p.k, { lot: x.target.value })} />
                </label>
                <label className="v-field">
                  <span>Posologie</span>
                  <input className="v-input" maxLength={200} value={p.posologie} onChange={(x) => prod(p.k, { posologie: x.target.value })} placeholder="500 mg trois fois par jour" />
                </label>
                <label className="v-field">
                  <span>Mesure prise</span>
                  <select className="v-input" value={p.action} onChange={(x) => prod(p.k, { action: x.target.value })}>
                    <option value="">Non précisée</option>
                    {ACTIONS_PRODUIT.map((a) => (
                      <option key={a} value={a}>
                        {LIBELLES_ACTION_PRODUIT[a]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <details className="vig-plus">
                <summary>Plus de détails (substance, voie, dates, indication, dose)</summary>
                <div className="vig-g3">
                  <label className="v-field">
                    <span>Substance active</span>
                    <input className="v-input" maxLength={300} value={p.substance} onChange={(x) => prod(p.k, { substance: x.target.value })} />
                  </label>
                  <label className="v-field">
                    <span>Voie</span>
                    <input className="v-input" maxLength={80} value={p.voie} onChange={(x) => prod(p.k, { voie: x.target.value })} placeholder="orale, intramusculaire…" />
                  </label>
                  <label className="v-field">
                    <span>Indication</span>
                    <input className="v-input" maxLength={300} value={p.indication} onChange={(x) => prod(p.k, { indication: x.target.value })} />
                  </label>
                  <label className="v-field">
                    <span>Début</span>
                    <input className="v-input" type="date" max={jour} value={p.debut} onChange={(x) => prod(p.k, { debut: x.target.value })} />
                  </label>
                  <label className="v-field">
                    <span>Fin</span>
                    <input className="v-input" type="date" max={jour} value={p.fin} onChange={(x) => prod(p.k, { fin: x.target.value })} />
                  </label>
                  <label className="v-field">
                    <span>Rang de la dose (vaccin)</span>
                    <input className="v-input" type="number" min={1} max={20} value={p.dose} onChange={(x) => prod(p.k, { dose: x.target.value })} />
                  </label>
                </div>
              </details>
            </li>
          ))}
        </ol>
        {e.produits.length < 20 ? (
          <button type="button" className="v-btn ghost sm" onClick={() => setE((x) => ({ ...x, produits: [...x.produits, produitVide("concomitant")] }))}>
            <Icone n="plus" s={15} w={2} />
            Ajouter un médicament
          </button>
        ) : null}
      </section>

      <section className="v-card par-s">
        <h2 className="cal-h">Effets</h2>
        <ol className="vig-l">
          {e.effets.map((f, i) => (
            <li key={f.k} className="vig-i">
              <div className="vig-ih">
                <b>Effet {i + 1}</b>
                {e.effets.length > 1 ? (
                  <button type="button" className="lien" onClick={() => setE((x) => ({ ...x, effets: x.effets.filter((y) => y.k !== f.k) }))}>
                    Retirer
                  </button>
                ) : null}
              </div>
              <label className="v-field">
                <span>Description</span>
                <textarea className="v-input" rows={2} required minLength={3} maxLength={2000} value={f.description} onChange={(x) => eff(f.k, { description: x.target.value })} />
              </label>
              <div className="vig-g3">
                <label className="v-field">
                  <span>Début</span>
                  <input className="v-input" type="date" max={jour} value={f.debut} onChange={(x) => eff(f.k, { debut: x.target.value })} />
                </label>
                <label className="v-field">
                  <span>Fin</span>
                  <input className="v-input" type="date" max={jour} value={f.fin} onChange={(x) => eff(f.k, { fin: x.target.value })} />
                </label>
                <label className="v-field">
                  <span>Issue</span>
                  <select className="v-input" value={f.issue} onChange={(x) => eff(f.k, { issue: x.target.value })}>
                    {ISSUES.map((k) => (
                      <option key={k} value={k}>
                        {LIBELLES_ISSUE[k]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <fieldset className="vig-cg">
                <legend>Gravité (ICH E2A) : cochez ce qui s&apos;applique</legend>
                <div className="frm-cs">
                  {CRITERES_GRAVITE.map((c) => (
                    <label key={c} className="frm-cc">
                      <input
                        type="checkbox"
                        checked={f.criteres.includes(c)}
                        onChange={(x) => eff(f.k, { criteres: x.target.checked ? [...f.criteres, c] : f.criteres.filter((y) => y !== c) })}
                      />
                      {LIBELLES_CRITERE[c]}
                    </label>
                  ))}
                </div>
              </fieldset>
            </li>
          ))}
        </ol>
        {e.effets.length < 20 ? (
          <button type="button" className="v-btn ghost sm" onClick={() => setE((x) => ({ ...x, effets: [...x.effets, effetVide()] }))}>
            <Icone n="plus" s={15} w={2} />
            Ajouter un effet
          </button>
        ) : null}
      </section>

      <section className="v-card par-s">
        <h2 className="cal-h">Récit</h2>
        <div className="vig-rc">
          <label className="v-field">
            <span>Ce qui s&apos;est passé, dans l&apos;ordre (facultatif)</span>
            <textarea className="v-input" rows={4} maxLength={8000} value={e.recit} onChange={(x) => setE((y) => ({ ...y, recit: x.target.value }))} />
          </label>
          <label className="v-field">
            <span>Lieu (commune, établissement)</span>
            <input className="v-input" maxLength={200} value={e.lieu} onChange={(x) => setE((y) => ({ ...y, lieu: x.target.value }))} />
          </label>
        </div>
      </section>

      <div className="ses-a">
        <button type="submit" className="v-btn" disabled={enCours}>
          {enCours ? "Enregistrement…" : bouton}
        </button>
      </div>
    </form>
  );
}
