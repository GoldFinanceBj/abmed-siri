"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import type { EtatDepot, EtatSuivi } from "@/app/actions/signalements";
import { Icone } from "@/composants/icones";
import { formatHorodatage } from "@/lib/format";
import { ETAT_POUR_LE_SIGNALANT, LIBELLES_ORIGINE, ORIGINES_PUBLIQUES } from "@/modules/inspection/signalements-regles";

// Le formulaire public « Signaler » : sans compte. Une saisie refusée revient
// avec ce qui avait été tapé ; un envoi accepté montre, une seule fois, le
// numéro et le code de suivi (seule l'empreinte du code est gardée).

type Action = (etat: EtatDepot, fd: FormData) => Promise<EtatDepot>;

const QUI: Record<(typeof ORIGINES_PUBLIQUES)[number], string> = {
  public: "Un particulier ou un patient",
  professionnel: "Un professionnel de santé",
  operateur: "Un établissement ou un titulaire d'AMM",
  autre: "Autre",
};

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
          <b>Merci, votre signalement est transmis.</b>
          <p>L&apos;inspection de l&apos;{agence} l&apos;examine. Gardez ces deux éléments : ils vous permettent de suivre où il en est.</p>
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
        <Link className="v-btn sm" href={`/signaler/suivi?numero=${encodeURIComponent(numero)}`}>
          Suivre mon signalement
        </Link>
        <button type="button" className="lien" onClick={nouveau}>
          Faire un autre signalement
        </button>
      </div>
    </div>
  );
}

export function FormulaireSignalement({ action, agence, jour }: { action: Action; agence: string; jour: string }) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  const [masque, setMasque] = useState<number | null>(null);
  const v = etat.valeurs ?? {};
  const un = (k: string) => (typeof v[k] === "string" ? (v[k] as string) : "");
  if (etat.numero && etat.code && masque !== etat.n) {
    return <Accuse numero={etat.numero} code={etat.code} agence={agence} nouveau={() => setMasque(etat.n)} />;
  }
  const n = etat.numero ? `${etat.n}-n` : etat.n;
  return (
    <form action={agir} key={n} className="sgn-f" aria-busy={enCours || undefined}>
      {etat.erreur ? (
        <p className="erreur" role="alert">
          {etat.erreur}
        </p>
      ) : null}
      <fieldset className="sgn-o">
        <legend>Vous êtes</legend>
        <div className="chips">
          {ORIGINES_PUBLIQUES.map((o) => (
            <label key={o} className="chip" title={LIBELLES_ORIGINE[o]}>
              <input className="sr" type="radio" name="origine" value={o} required defaultChecked={un("origine") === o} />
              {QUI[o]}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="v-field">
        <span>En quelques mots, que signalez-vous ?</span>
        <input className="v-input" name="objet" required minLength={3} maxLength={200} defaultValue={un("objet")} placeholder="Ex. : médicaments vendus au marché sans pharmacien" />
      </label>
      <div className="sgn-2">
        <label className="v-field">
          <span>Où ?</span>
          <input className="v-input" name="lieu" required minLength={2} maxLength={300} defaultValue={un("lieu")} placeholder="Nom du lieu, rue, repère" />
        </label>
        <label className="v-field">
          <span>Commune</span>
          <input className="v-input" name="commune" maxLength={100} defaultValue={un("commune")} />
        </label>
        <label className="v-field">
          <span>Produit en cause (si vous le connaissez)</span>
          <input className="v-input" name="produit" maxLength={300} defaultValue={un("produit")} placeholder="Nom, lot, boîte" />
        </label>
        <label className="v-field">
          <span>Date des faits</span>
          <input className="v-input" type="date" name="faits_le" max={jour} defaultValue={un("faits_le")} />
        </label>
      </div>
      <label className="v-field">
        <span>Ce qui s&apos;est passé</span>
        <textarea className="v-input" name="description" required minLength={10} maxLength={4000} rows={5} defaultValue={un("description")} placeholder="Ce que vous avez vu ou vécu, quand, qui était présent." />
      </label>
      <fieldset className="sgn-c">
        <legend>Pour vous recontacter (facultatif)</legend>
        <p className="v-help">Seulement si l&apos;inspection a besoin d&apos;un détail. Jamais publié, jamais transmis à l&apos;établissement signalé. Vous pouvez signaler sans laisser votre nom.</p>
        <div className="sgn-2">
          <label className="v-field">
            <span>Nom</span>
            <input className="v-input" name="signalant_nom" maxLength={200} autoComplete="name" defaultValue={un("signalant_nom")} />
          </label>
          <label className="v-field">
            <span>Téléphone ou courriel</span>
            <input className="v-input" name="signalant_contact" maxLength={200} autoComplete="email" defaultValue={un("signalant_contact")} />
          </label>
        </div>
      </fieldset>
      <label className="sgn-piege" aria-hidden="true">
        Ne pas remplir
        <input name="site_web" tabIndex={-1} autoComplete="off" defaultValue="" />
      </label>
      <div className="ses-a">
        <button type="submit" className="v-btn" disabled={enCours}>
          {enCours ? "Envoi…" : "Envoyer le signalement"}
        </button>
        <span className="v-help">Un numéro et un code de suivi vous sont donnés à l&apos;envoi.</span>
      </div>
    </form>
  );
}

type ActionSuivi = (etat: EtatSuivi, fd: FormData) => Promise<EtatSuivi>;

/** Suivi par numéro et code, envoyé en POST : le code ne passe jamais dans l'adresse. */
export function SuiviSignalement({ action, numero, fuseau }: { action: ActionSuivi; numero: string; fuseau: string }) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  return (
    <>
      {etat.etat && etat.numero ? (
        <div className={`verif-r ${etat.etat === "classe" ? "ko" : etat.etat === "transmis" ? "ok" : "cours"}`} role="status">
          <Icone n={etat.etat === "transmis" ? "check" : etat.etat === "classe" ? "croix" : "horloge"} s={22} w={2} />
          <div>
            <b>{etat.numero}</b>
            <p>{ETAT_POUR_LE_SIGNALANT[etat.etat]}</p>
            {etat.recuLe ? <p>Reçu le {formatHorodatage(etat.recuLe, fuseau)}.</p> : null}
          </div>
        </div>
      ) : etat.introuvable ? (
        <p className="erreur" role="alert">
          Aucun signalement ne correspond à ce numéro et à ce code. Vérifiez la saisie : le numéro ressemble à SIG 2026-012, le code à ABCD-EFGH-JKMN.
        </p>
      ) : null}
      <form action={agir} className="sgn-f" aria-busy={enCours || undefined}>
        <div className="sgn-2">
          <label className="v-field">
            <span>Numéro</span>
            <input className="v-input verif-c" name="numero" required maxLength={20} autoComplete="off" placeholder="SIG 2026-012" defaultValue={numero} />
          </label>
          <label className="v-field">
            <span>Code de suivi</span>
            <input className="v-input verif-c" name="code" required maxLength={20} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="XXXX-XXXX-XXXX" />
          </label>
        </div>
        <div className="ses-a">
          <button type="submit" className="v-btn" disabled={enCours}>
            <Icone n="recherche" s={17} w={2} />
            {enCours ? "Recherche…" : "Voir où il en est"}
          </button>
        </div>
      </form>
    </>
  );
}
