"use client";

import Link from "next/link";
import { useActionState, useRef, useState } from "react";
import type { EtatDeclaration, EtatSuiviCas } from "@/app/actions/vigilance";
import { Icone } from "@/composants/icones";
import { formatHorodatage } from "@/lib/format";
import {
  CRITERES_GRAVITE,
  DECLARANTS,
  ETAT_POUR_LE_DECLARANT,
  LIBELLES_CRITERE_PUBLIC,
  LIBELLES_DECLARANT,
  NATURES_CAS,
  UNITES_AGE,
  type NatureCas,
} from "@/modules/vigilance/cas-regles";

// Le formulaire public « Déclarer un effet indésirable », en quatre temps
// comme dans la maquette : qui déclare, le médicament, l'effet, comment vous
// recontacter. Sans compte. Chaque temps est vérifié avant le suivant ; une
// déclaration refusée revient avec ce qui avait été tapé, sur le dernier
// temps ; une déclaration acceptée montre, une seule fois, le numéro et le
// code de suivi (seule l'empreinte du code est gardée).

type Action = (etat: EtatDeclaration, fd: FormData) => Promise<EtatDeclaration>;

const ETAPES = ["Vous êtes", "Le médicament", "L'effet", "Vous recontacter"] as const;

const NATURE_PUBLIQUE: Record<NatureCas, string> = {
  effet_indesirable: "Un effet après un médicament",
  mapi: "Une réaction après un vaccin",
  erreur_medicamenteuse: "Une erreur de médicament (dose, produit, personne)",
};

const AGE: Record<(typeof UNITES_AGE)[number], string> = { annee: "ans", mois: "mois", semaine: "semaines", jour: "jours" };

function Accuse({ numero, code, agence, nouveau }: { numero: string; code: string; agence: string; nouveau: () => void }) {
  const [copie, setCopie] = useState(false);
  const copier = async () => {
    try {
      await navigator.clipboard.writeText(`${numero} ${code}`);
      setCopie(true);
    } catch {
      setCopie(false);
    }
  };
  return (
    <div className="sgn-ok" role="status">
      <div className="verif-r ok">
        <Icone n="check" s={22} w={2.4} />
        <div>
          <b>Merci, c&apos;est transmis.</b>
          <p>Un pharmacien de l&apos;{agence} examine votre déclaration ; s&apos;il manque une information et que vous avez laissé vos coordonnées, il vous recontacte.</p>
        </div>
      </div>
      <dl className="sgn-code">
        <div>
          <dt>Numéro</dt>
          <dd className="verif-c">{numero}</dd>
        </div>
        <div>
          <dt>Code de suivi</dt>
          <dd className="verif-c">{code}</dd>
        </div>
      </dl>
      <p className="v-help">Notez-les ou faites une capture d&apos;écran maintenant : le code ne sera plus affiché, et l&apos;agence ne peut pas le retrouver.</p>
      <div className="ses-a">
        <button type="button" className="v-btn ghost sm" onClick={copier}>
          <Icone n={copie ? "check" : "copie"} s={15} w={2} />
          {copie ? "Copié" : "Copier le numéro et le code"}
        </button>
        <Link className="v-btn sm" href={`/declarer/suivi?numero=${encodeURIComponent(numero)}`}>
          Suivre ma déclaration
        </Link>
        <button type="button" className="lien" onClick={nouveau}>
          Nouvelle déclaration
        </button>
      </div>
    </div>
  );
}

export function FormulaireDeclaration({ action, agence, jour }: { action: Action; agence: string; jour: string }) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  const [masque, setMasque] = useState<number | null>(null);
  if (etat.numero && etat.code && masque !== etat.n) {
    return <Accuse numero={etat.numero} code={etat.code} agence={agence} nouveau={() => setMasque(etat.n)} />;
  }
  // Après « Nouvelle déclaration », un formulaire vierge.
  const vierge = Boolean(etat.numero);
  return <Etapes key={vierge ? `${etat.n}-n` : etat.n} etat={vierge ? { n: etat.n } : etat} agir={agir} enCours={enCours} jour={jour} />;
}

function Etapes({ etat, agir, enCours, jour }: { etat: EtatDeclaration; agir: (fd: FormData) => void; enCours: boolean; jour: string }) {
  const [i, setI] = useState(etat.erreur ? ETAPES.length - 1 : 0);
  const form = useRef<HTMLFormElement>(null);
  const titre = useRef<HTMLHeadingElement>(null);
  const v = etat.valeurs ?? {};
  const un = (k: string) => (typeof v[k] === "string" ? (v[k] as string) : "");
  const plusieurs = (k: string) => (Array.isArray(v[k]) ? (v[k] as string[]) : typeof v[k] === "string" ? [v[k] as string] : []);
  const aller = (k: number) => {
    setI(k);
    requestAnimationFrame(() => titre.current?.focus());
  };
  const suivant = () => {
    const champs = form.current?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`[data-etape="${i}"] :is(input, textarea, select)`) ?? [];
    for (const c of champs) {
      if (!c.checkValidity()) {
        c.reportValidity();
        return;
      }
    }
    aller(i + 1);
  };
  const nature = un("nature") || "effet_indesirable";
  return (
    <form ref={form} action={agir} className="sgn-f" aria-busy={enCours || undefined} onKeyDown={(e) => {
      // Entrée dans un champ : temps suivant, pas d'envoi avant le dernier.
      if (e.key === "Enter" && i < ETAPES.length - 1 && (e.target as HTMLElement).tagName === "INPUT") {
        e.preventDefault();
        suivant();
      }
    }}>
      <ol className="pas pas-p" aria-label="Étapes de la déclaration">
        {ETAPES.map((x, k) => (
          <li key={x} className={k < i ? "f" : k === i ? "c" : undefined} aria-current={k === i ? "step" : undefined}>
            <span>{k < i ? <Icone n="check" s={12} w={3} /> : k + 1}</span>
            {x}
          </li>
        ))}
      </ol>
      <h2 className="vig-t" ref={titre} tabIndex={-1}>
        {ETAPES[i]}
      </h2>
      {etat.erreur ? (
        <p className="erreur" role="alert">
          {etat.erreur}
        </p>
      ) : null}

      <div data-etape={0} hidden={i !== 0} className="sgn-f">
        <fieldset className="sgn-o">
          <legend>Qui déclare ?</legend>
          <div className="chips">
            {DECLARANTS.map((d) => (
              <label key={d} className="chip">
                <input className="sr" type="radio" name="declarant" value={d} required defaultChecked={un("declarant") === d} />
                {LIBELLES_DECLARANT[d]}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="sgn-o">
          <legend>De quoi s&apos;agit-il ?</legend>
          <div className="chips">
            {NATURES_CAS.map((n) => (
              <label key={n} className="chip">
                <input className="sr" type="radio" name="nature" value={n} defaultChecked={nature === n} />
                {NATURE_PUBLIQUE[n]}
              </label>
            ))}
          </div>
        </fieldset>
      </div>

      <div data-etape={1} hidden={i !== 1} className="sgn-f">
        <label className="v-field">
          <span>Nom du médicament ou du vaccin</span>
          <input className="v-input" name="produit" required minLength={2} maxLength={200} defaultValue={un("produit")} placeholder="Comme sur la boîte, avec le dosage : Amoxicilline 500 mg" />
        </label>
        <label className="v-field">
          <span>Numéro de lot (si vous l&apos;avez)</span>
          <input className="v-input" name="lot" maxLength={60} defaultValue={un("lot")} placeholder="Imprimé sur la boîte, après « Lot »" />
        </label>
        <p className="v-help">Gardez la boîte et la notice : l&apos;agence peut vous les demander.</p>
      </div>

      <div data-etape={2} hidden={i !== 2} className="sgn-f">
        <label className="v-field">
          <span>Ce qui s&apos;est passé</span>
          <textarea className="v-input" name="effet" required minLength={3} maxLength={2000} rows={4} defaultValue={un("effet")} placeholder="Les signes, combien de temps après la prise, ce qui a été fait." />
        </label>
        <label className="v-field">
          <span>Depuis quand ? (si vous le savez)</span>
          <input className="v-input" type="date" name="debut" max={jour} defaultValue={un("debut")} />
        </label>
        <fieldset className="sgn-c">
          <legend>Est-ce grave ?</legend>
          <p className="v-help">Cochez ce qui s&apos;applique ; sinon, ne cochez rien.</p>
          <div className="frm-cs">
            {CRITERES_GRAVITE.map((c) => (
              <label key={c} className="frm-cc">
                <input type="checkbox" name="criteres" value={c} defaultChecked={plusieurs("criteres").includes(c)} />
                {LIBELLES_CRITERE_PUBLIC[c]}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="sgn-c">
          <legend>La personne concernée (facultatif)</legend>
          <div className="sgn-2">
            <label className="v-field">
              <span>Sexe</span>
              <select className="v-input" name="sexe" defaultValue={un("sexe")}>
                <option value="">Non précisé</option>
                <option value="F">Femme ou fille</option>
                <option value="M">Homme ou garçon</option>
              </select>
            </label>
            <div className="v-field">
              <span id="vig-age">Âge</span>
              <div className="vig-age" role="group" aria-labelledby="vig-age">
                <input className="v-input" name="age" type="number" inputMode="numeric" min={0} max={150} defaultValue={un("age")} aria-label="Âge" />
                <select className="v-input" name="unite_age" defaultValue={un("unite_age") || "annee"} aria-label="Unité de l'âge">
                  {UNITES_AGE.map((u) => (
                    <option key={u} value={u}>
                      {AGE[u]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </fieldset>
      </div>

      <div data-etape={3} hidden={i !== 3} className="sgn-f">
        <p className="v-help">
          Seulement pour compléter la déclaration. Jamais publié, jamais transmis au fabricant ni à l&apos;étranger. Vous pouvez déclarer sans laisser votre nom.
        </p>
        <div className="sgn-2">
          <label className="v-field">
            <span>Nom (facultatif)</span>
            <input className="v-input" name="declarant_nom" maxLength={200} autoComplete="name" defaultValue={un("declarant_nom")} />
          </label>
          <label className="v-field">
            <span>Téléphone ou courriel (facultatif)</span>
            <input className="v-input" name="declarant_contact" maxLength={200} autoComplete="email" defaultValue={un("declarant_contact")} />
          </label>
        </div>
        <label className="v-field">
          <span>Commune (facultatif)</span>
          <input className="v-input" name="lieu" maxLength={200} defaultValue={un("lieu")} placeholder="Où cela s'est passé" />
        </label>
      </div>

      <label className="sgn-piege" aria-hidden="true">
        Ne pas remplir
        <input name="site_web" tabIndex={-1} autoComplete="off" defaultValue="" />
      </label>
      <div className="vig-nav">
        {i > 0 ? (
          <button type="button" className="v-btn ghost" onClick={() => aller(i - 1)}>
            Retour
          </button>
        ) : (
          <span />
        )}
        {i < ETAPES.length - 1 ? (
          // Clés distinctes : le bouton « Continuer » ne doit pas devenir, pendant son propre clic, le bouton d'envoi.
          <button key="suivant" type="button" className="v-btn" onClick={suivant}>
            Continuer
          </button>
        ) : (
          <button key="envoyer" type="submit" className="v-btn" disabled={enCours}>
            {enCours ? "Envoi…" : "Envoyer la déclaration"}
          </button>
        )}
      </div>
    </form>
  );
}

type ActionSuivi = (etat: EtatSuiviCas, fd: FormData) => Promise<EtatSuiviCas>;

/** Suivi par numéro et code, envoyé en POST : le code ne passe jamais dans l'adresse. */
export function SuiviDeclaration({ action, numero, fuseau }: { action: ActionSuivi; numero: string; fuseau: string }) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  const fini = etat.etat === "clos" || etat.etat === "fusionne";
  return (
    <>
      {etat.etat && etat.numero ? (
        <div className={`verif-r ${etat.etat === "non_retenu" ? "ko" : fini ? "ok" : "cours"}`} role="status">
          <Icone n={fini ? "check" : etat.etat === "non_retenu" ? "croix" : "horloge"} s={22} w={2} />
          <div>
            <b>{etat.numero}</b>
            <p>{ETAT_POUR_LE_DECLARANT[etat.etat]}</p>
            {etat.recuLe ? <p>Reçue le {formatHorodatage(etat.recuLe, fuseau)}.</p> : null}
          </div>
        </div>
      ) : etat.introuvable ? (
        <p className="erreur" role="alert">
          Aucune déclaration ne correspond à ce numéro et à ce code. Vérifiez la saisie : le numéro ressemble à VIG 2026-0412, le code à ABCD-EFGH-JKMN.
        </p>
      ) : null}
      <form action={agir} className="sgn-f" aria-busy={enCours || undefined}>
        <div className="sgn-2">
          <label className="v-field">
            <span>Numéro</span>
            <input className="v-input verif-c" name="numero" required maxLength={20} autoComplete="off" placeholder="VIG 2026-0412" defaultValue={numero} />
          </label>
          <label className="v-field">
            <span>Code de suivi</span>
            <input className="v-input verif-c" name="code" required maxLength={20} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="XXXX-XXXX-XXXX" />
          </label>
        </div>
        <div className="ses-a">
          <button type="submit" className="v-btn" disabled={enCours}>
            <Icone n="recherche" s={17} w={2} />
            {enCours ? "Recherche…" : "Voir où elle en est"}
          </button>
        </div>
      </form>
    </>
  );
}
