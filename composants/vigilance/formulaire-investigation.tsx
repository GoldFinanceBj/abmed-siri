"use client";

import { useActionState, useState } from "react";
import type { EtatForm } from "@/lib/etat-form";
import {
  CADRES_VACCINATION,
  CONSTATS,
  HYPOTHESES,
  LIBELLES_CADRE_VACCINATION,
  LIBELLES_CONSTAT,
  LIBELLES_HYPOTHESE,
} from "@/modules/vigilance/comites-regles";

// Le rapport d'investigation d'une MAPI (formulaire d'investigation de l'OMS,
// en plus court) : équipe, vaccination, vaccins et lots, chaîne du froid,
// pratiques, cas groupés, prélèvements, constats, hypothèse. Le serveur le
// relit (schemaRapportInvestigation, controlerRapport) ; rendu, il ne change
// plus. La saisie reste dans le navigateur : une erreur ne la vide pas.

type Action = (etat: EtatForm, fd: FormData) => Promise<EtatForm>;
type Vaccin = { nom: string; lot: string; fabricant: string; peremption: string; diluant_lot: string };
type Brouillon = {
  equipe: string;
  debut: string;
  date: string;
  lieu: string;
  cadre: string;
  vaccins: Vaccin[];
  chaine_froid: string;
  chaine_froid_constat: string;
  pratiques: string;
  pratiques_constat: string;
  vaccines_meme_lot: string;
  autres_cas: string;
  prelevements: string;
  constats: string;
  hypothese: string;
  recommandations: string;
};

const VIDE: Vaccin = { nom: "", lot: "", fabricant: "", peremption: "", diluant_lot: "" };

function repris(x: unknown): Brouillon | null {
  if (typeof x !== "string") return null;
  try {
    const r = JSON.parse(x) as Record<string, unknown> & { vaccination?: Record<string, string>; vaccins?: Record<string, string | null>[] };
    const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));
    return {
      equipe: s(r.equipe),
      debut: s(r.debut),
      date: s(r.vaccination?.date),
      lieu: s(r.vaccination?.lieu),
      cadre: s(r.vaccination?.cadre),
      vaccins: (r.vaccins ?? []).map((v) => ({ nom: s(v.nom), lot: s(v.lot), fabricant: s(v.fabricant), peremption: s(v.peremption), diluant_lot: s(v.diluant_lot) })),
      chaine_froid: s(r.chaine_froid),
      chaine_froid_constat: s(r.chaine_froid_constat),
      pratiques: s(r.pratiques),
      pratiques_constat: s(r.pratiques_constat),
      vaccines_meme_lot: s(r.vaccines_meme_lot),
      autres_cas: s(r.autres_cas),
      prelevements: s(r.prelevements),
      constats: s(r.constats),
      hypothese: s(r.hypothese),
      recommandations: s(r.recommandations),
    };
  } catch {
    return null;
  }
}

export function FormulaireInvestigation({
  action,
  cas,
  jour,
  initial,
}: {
  action: Action;
  cas: string;
  jour: string;
  /** Repris du cas : vaccins suspects et leurs lots, date et lieu de la vaccination. */
  initial: { vaccins: Vaccin[]; date: string; lieu: string };
}) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  return <Corps key={etat.n} etat={etat} agir={agir} enCours={enCours} cas={cas} jour={jour} initial={initial} />;
}

function Corps({
  etat,
  agir,
  enCours,
  cas,
  jour,
  initial,
}: {
  etat: EtatForm;
  agir: (fd: FormData) => void;
  enCours: boolean;
  cas: string;
  jour: string;
  initial: { vaccins: Vaccin[]; date: string; lieu: string };
}) {
  const [b, setB] = useState<Brouillon>(
    () =>
      repris(etat.valeurs?.rapport) ?? {
        equipe: "",
        debut: "",
        date: initial.date,
        lieu: initial.lieu,
        cadre: "",
        vaccins: initial.vaccins.length ? initial.vaccins : [{ ...VIDE }],
        chaine_froid: "",
        chaine_froid_constat: "",
        pratiques: "",
        pratiques_constat: "",
        vaccines_meme_lot: "",
        autres_cas: "",
        prelevements: "",
        constats: "",
        hypothese: "",
        recommandations: "",
      },
  );
  const maj = (k: keyof Brouillon) => (x: { target: { value: string } }) => setB((y) => ({ ...y, [k]: x.target.value }));
  const majVaccin = (i: number, k: keyof Vaccin) => (x: { target: { value: string } }) =>
    setB((y) => ({ ...y, vaccins: y.vaccins.map((v, j) => (j === i ? { ...v, [k]: x.target.value } : v)) }));
  const nul = (v: string) => (v.trim() === "" ? null : v);
  const json = JSON.stringify({
    equipe: b.equipe,
    debut: b.debut,
    vaccination: { date: b.date, lieu: b.lieu, cadre: b.cadre || undefined },
    vaccins: b.vaccins.map((v) => ({ nom: v.nom, lot: v.lot, fabricant: nul(v.fabricant), peremption: nul(v.peremption), diluant_lot: nul(v.diluant_lot) })),
    chaine_froid: b.chaine_froid || undefined,
    chaine_froid_constat: nul(b.chaine_froid_constat),
    pratiques: b.pratiques || undefined,
    pratiques_constat: nul(b.pratiques_constat),
    vaccines_meme_lot: nul(b.vaccines_meme_lot),
    autres_cas: nul(b.autres_cas),
    prelevements: nul(b.prelevements),
    constats: b.constats,
    hypothese: b.hypothese || undefined,
    recommandations: nul(b.recommandations),
  });

  return (
    <form action={agir} className="vig-ev vig-if" aria-busy={enCours || undefined}>
      <input type="hidden" name="cas" value={cas} />
      <input type="hidden" name="rapport" value={json} />
      {etat.erreur ? (
        <p className="frm-e" role="alert">
          {etat.erreur}
        </p>
      ) : null}

      <section className="v-card par-s">
        <h2 className="cal-h">L&apos;enquête</h2>
        <div className="vig-if-g">
          <label className="v-field">
            <span>Équipe d&apos;investigation</span>
            <input className="v-input" required minLength={2} maxLength={300} value={b.equipe} onChange={maj("equipe")} placeholder="Ex. : équipe de zone sanitaire, agent de l'agence" />
          </label>
          <label className="v-field">
            <span>Début de l&apos;investigation</span>
            <input className="v-input" type="date" required max={jour} value={b.debut} onChange={maj("debut")} />
          </label>
        </div>
      </section>

      <section className="v-card par-s">
        <h2 className="cal-h">La vaccination</h2>
        <div className="vig-if-g">
          <label className="v-field">
            <span>Date</span>
            <input className="v-input" type="date" required max={jour} value={b.date} onChange={maj("date")} />
          </label>
          <label className="v-field">
            <span>Lieu (formation sanitaire, site de campagne)</span>
            <input className="v-input" required minLength={2} maxLength={200} value={b.lieu} onChange={maj("lieu")} />
          </label>
          <label className="v-field">
            <span>Cadre</span>
            <select className="v-input" required value={b.cadre} onChange={maj("cadre")}>
              <option value="">Choisir…</option>
              {CADRES_VACCINATION.map((c) => (
                <option key={c} value={c}>
                  {LIBELLES_CADRE_VACCINATION[c]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <h3 className="vig-h3">Vaccins administrés</h3>
        {b.vaccins.map((v, i) => (
          <fieldset key={i} className="vig-if-v">
            <legend>Vaccin {i + 1}</legend>
            <label className="v-field">
              <span>Vaccin</span>
              <input className="v-input" required minLength={2} maxLength={200} value={v.nom} onChange={majVaccin(i, "nom")} />
            </label>
            <label className="v-field">
              <span>Lot</span>
              <input className="v-input" required maxLength={60} value={v.lot} onChange={majVaccin(i, "lot")} />
            </label>
            <label className="v-field">
              <span>Fabricant</span>
              <input className="v-input" maxLength={200} value={v.fabricant} onChange={majVaccin(i, "fabricant")} placeholder="facultatif" />
            </label>
            <label className="v-field">
              <span>Péremption</span>
              <input className="v-input" type="date" value={v.peremption} onChange={majVaccin(i, "peremption")} />
            </label>
            <label className="v-field">
              <span>Lot du diluant</span>
              <input className="v-input" maxLength={60} value={v.diluant_lot} onChange={majVaccin(i, "diluant_lot")} placeholder="si à reconstituer" />
            </label>
            {b.vaccins.length > 1 ? (
              <button type="button" className="v-btn ghost sm" onClick={() => setB((y) => ({ ...y, vaccins: y.vaccins.filter((_, j) => j !== i) }))}>
                Retirer
              </button>
            ) : null}
          </fieldset>
        ))}
        {b.vaccins.length < 10 ? (
          <button type="button" className="v-btn ghost sm" onClick={() => setB((y) => ({ ...y, vaccins: [...y.vaccins, { ...VIDE }] }))}>
            Ajouter un vaccin
          </button>
        ) : null}
      </section>

      <section className="v-card par-s">
        <h2 className="cal-h">Constats sur place</h2>
        <div className="vig-if-g">
          <label className="v-field">
            <span>Chaîne du froid</span>
            <select className="v-input" required value={b.chaine_froid} onChange={maj("chaine_froid")}>
              <option value="">Choisir…</option>
              {CONSTATS.map((c) => (
                <option key={c} value={c}>
                  {LIBELLES_CONSTAT[c]}
                </option>
              ))}
            </select>
          </label>
          <label className="v-field">
            <span>Pratiques (conservation, reconstitution, injection)</span>
            <select className="v-input" required value={b.pratiques} onChange={maj("pratiques")}>
              <option value="">Choisir…</option>
              {CONSTATS.map((c) => (
                <option key={c} value={c}>
                  {LIBELLES_CONSTAT[c]}
                </option>
              ))}
            </select>
          </label>
        </div>
        {b.chaine_froid === "non_conforme" ? (
          <label className="v-field">
            <span>Ce qui n&apos;est pas conforme dans la chaîne du froid</span>
            <textarea className="v-input" required minLength={3} maxLength={2000} rows={2} value={b.chaine_froid_constat} onChange={maj("chaine_froid_constat")} />
          </label>
        ) : null}
        {b.pratiques === "non_conforme" ? (
          <label className="v-field">
            <span>Ce qui n&apos;est pas conforme dans les pratiques</span>
            <textarea className="v-input" required minLength={3} maxLength={2000} rows={2} value={b.pratiques_constat} onChange={maj("pratiques_constat")} />
          </label>
        ) : null}
        <div className="vig-if-g">
          <label className="v-field">
            <span>Personnes vaccinées avec le même lot (même lieu, même jour)</span>
            <input className="v-input" type="number" min={0} max={1000000} value={b.vaccines_meme_lot} onChange={maj("vaccines_meme_lot")} placeholder="si connu" />
          </label>
          <label className="v-field">
            <span>Dont cas semblables</span>
            <input className="v-input" type="number" min={0} max={100000} value={b.autres_cas} onChange={maj("autres_cas")} placeholder="si connu" />
          </label>
        </div>
        <label className="v-field">
          <span>Prélèvements (flacons, échantillons, analyses demandées)</span>
          <textarea className="v-input" maxLength={2000} rows={2} value={b.prelevements} onChange={maj("prelevements")} placeholder="facultatif" />
        </label>
      </section>

      <section className="v-card par-s">
        <h2 className="cal-h">Conclusion de l&apos;enquêteur</h2>
        <label className="v-field">
          <span>Constats</span>
          <textarea
            className="v-input"
            required
            minLength={3}
            maxLength={8000}
            rows={5}
            value={b.constats}
            onChange={maj("constats")}
            placeholder="Chronologie, examen du patient, état des vaccins et du matériel, autres causes possibles."
          />
        </label>
        <label className="v-field">
          <span>Hypothèse</span>
          <select className="v-input" required value={b.hypothese} onChange={maj("hypothese")}>
            <option value="">Choisir…</option>
            {HYPOTHESES.map((h) => (
              <option key={h} value={h}>
                {LIBELLES_HYPOTHESE[h]}
              </option>
            ))}
          </select>
        </label>
        <label className="v-field">
          <span>Recommandations</span>
          <textarea className="v-input" maxLength={4000} rows={3} value={b.recommandations} onChange={maj("recommandations")} placeholder="facultatif : mise en quarantaine d'un lot, formation, rappel des bonnes pratiques…" />
        </label>
        <p className="v-help">L&apos;hypothèse éclaire l&apos;instance ; la classification de la MAPI revient à l&apos;instance saisie.</p>
      </section>

      <div className="ses-a">
        <button type="submit" className="v-btn" disabled={enCours}>
          {enCours ? "Envoi…" : "Rendre le rapport"}
        </button>
        <span className="v-help">Rendu, le rapport ne change plus : l&apos;évaluateur est prévenu.</span>
      </div>
    </form>
  );
}
