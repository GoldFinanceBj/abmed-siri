"use client";

import { useActionState, useState } from "react";
import { agirSurEtape, attribuerEtape, envoyerMessage, type EtatAction } from "@/app/actions/dossier";
import { Icone } from "@/composants/icones";

// Les gestes d'une fiche dossier, côté navigateur : choisir une issue puis la
// confirmer (motif si le circuit l'exige), attribuer l'étape, écrire un
// message. Tout le contrôle est sur le serveur (app/actions/dossier.ts).

type Issue = { action: string; libelle: string; motif: "interdit" | "facultatif" | "obligatoire"; vers: string; documents: string[] };

function Retour({ etat }: { etat: EtatAction }) {
  if (etat.erreur) return <p className="bd-msg ko" role="alert">{etat.erreur}</p>;
  return null;
}

export function IssuesEtape({ dossier, etape, issues }: { dossier: string; etape: string; issues: Issue[] }) {
  const [etat, agir, enCours] = useActionState(agirSurEtape, { n: 0 });
  // Le choix tient jusqu'à une réponse favorable : après un refus, la saisie reste.
  const [ouvert, setOuvert] = useState<{ issue: Issue; depuis: number } | null>(null);
  const choix = ouvert && (!etat.ok || (etat.n ?? 0) <= ouvert.depuis) ? ouvert.issue : null;
  const setChoix = (issue: Issue | null) => setOuvert(issue ? { issue, depuis: etat.n ?? 0 } : null);
  if (!issues.length) return null;
  const [premiere, ...autres] = issues;
  return (
    <div className="bd-gestes">
      {!choix ? (
        <div className="bd-btn">
          <button type="button" className="v-btn" onClick={() => setChoix(premiere!)}>
            <Icone n="jouer" s={17} w={2} />
            {premiere!.libelle}
          </button>
          {autres.map((x) => (
            <button key={x.action} type="button" className="v-btn ghost" onClick={() => setChoix(x)}>
              {x.libelle}
            </button>
          ))}
        </div>
      ) : (
        <form action={agir} className="bd-conf">
          <input type="hidden" name="dossier" value={dossier} />
          <input type="hidden" name="etape" value={etape} />
          <input type="hidden" name="action" value={choix.action} />
          <div className="bd-conf-t">
            <b>{choix.libelle}</b>
            <span>Le dossier passera à « {choix.vers} ». Une étape franchie ne se défait pas.</span>
            {choix.documents.length ? (
              <span>
                {choix.documents.length > 1 ? "Documents produits : " : "Document produit : "}
                {choix.documents.join(", ")} (le motif y figurera s&apos;il est prévu par le modèle).
              </span>
            ) : null}
          </div>
          {choix.motif !== "interdit" ? (
            <label className="bd-motif">
              <span>{choix.motif === "obligatoire" ? "Motif (obligatoire)" : "Motif (facultatif)"}</span>
              <textarea
                key={etat.n}
                name="motif"
                rows={3}
                maxLength={2000}
                required={choix.motif === "obligatoire"}
                defaultValue={etat.erreur ? etat.texte : ""}
                className="v-input"
              />
            </label>
          ) : null}
          <div className="bd-btn">
            <button type="submit" className="v-btn" disabled={enCours}>
              <Icone n="check" s={17} w={2} />
              {enCours ? "Enregistrement…" : "Confirmer"}
            </button>
            <button type="button" className="v-btn ghost" onClick={() => setChoix(null)} disabled={enCours}>
              Annuler
            </button>
          </div>
        </form>
      )}
      <Retour etat={etat} />
    </div>
  );
}

export function AttributionEtape({
  dossier,
  etape,
  actuel,
  choix,
  libre,
}: {
  dossier: string;
  etape: string;
  actuel: string | null;
  /** Agents à qui l'on peut attribuer (droit d'attribuer) ; vide : seulement prendre ou rendre. */
  choix: { id: string; nom: string }[];
  /** Prendre (étape libre) ou rendre (étape à soi) ; null si rien de tel. */
  libre: { a: string | null; libelle: string } | null;
}) {
  const [etat, agir, enCours] = useActionState(attribuerEtape, { n: 0 });
  return (
    <div className="attr">
      {choix.length ? (
        <form action={agir} className="attr-f">
          <input type="hidden" name="dossier" value={dossier} />
          <input type="hidden" name="etape" value={etape} />
          <label className="v-help" htmlFor={`attr-${etape}`}>
            Attribuer à
          </label>
          <select id={`attr-${etape}`} name="a" defaultValue={actuel ?? ""} className="v-input" disabled={enCours}>
            <option value="">Personne (toute l&apos;équipe du rôle)</option>
            {choix.map((x) => (
              <option key={x.id} value={x.id}>
                {x.nom}
              </option>
            ))}
          </select>
          <button type="submit" className="v-btn sm" disabled={enCours}>
            Attribuer
          </button>
        </form>
      ) : null}
      {libre ? (
        <form action={agir}>
          <input type="hidden" name="dossier" value={dossier} />
          <input type="hidden" name="etape" value={etape} />
          <input type="hidden" name="a" value={libre.a ?? ""} />
          <button type="submit" className="v-btn sm ghost" disabled={enCours}>
            <Icone n="utilisateur" s={15} w={2} />
            {libre.libelle}
          </button>
        </form>
      ) : null}
      {etat.erreur ? (
        <p className="v-help c-crit" role="alert">
          {etat.erreur}
        </p>
      ) : null}
    </div>
  );
}

export function FormulaireMessage({ numero, placeholder }: { numero: string; placeholder: string }) {
  const [etat, envoyer, enCours] = useActionState(envoyerMessage, { n: 0 });
  return (
    <>
      {etat.erreur ? (
        <p className="v-help c-crit ech-err" role="alert">
          {etat.erreur}
        </p>
      ) : null}
      <form className="ech-f" action={envoyer}>
        <input type="hidden" name="numero" value={numero} />
        <input
          key={etat.n}
          className="v-input"
          name="texte"
          defaultValue={etat.erreur ? etat.texte : ""}
          placeholder={placeholder}
          aria-label="Message"
          maxLength={4000}
          autoComplete="off"
          autoFocus={!!etat.n}
          required
        />
        <button type="submit" className="v-btn envoi" disabled={enCours} aria-label="Envoyer">
          <Icone n="envoi" s={17} />
        </button>
      </form>
    </>
  );
}
