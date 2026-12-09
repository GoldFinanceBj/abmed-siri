"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import { annulerDocumentEmis, produireDocumentSurDossier, type EtatAction } from "@/app/actions/dossier";
import { Icone } from "@/composants/icones";

// Gestes sur les documents d'un dossier, côté navigateur. Le contrôle est sur
// le serveur (app/actions/dossier.ts → modules/documents/gestes.ts).

function Retour({ etat }: { etat: EtatAction }) {
  if (etat.erreur) return <p className="bd-msg ko" role="alert">{etat.erreur}</p>;
  if (etat.ok) return <p className="bd-msg ok" role="status">{etat.ok}</p>;
  return null;
}

/** Produire un document depuis un modèle, hors des étapes du circuit. */
export function ProductionDocument({ numero, modeles }: { numero: string; modeles: { code: string; libelle: string }[] }) {
  const [etat, produire, enCours] = useActionState(produireDocumentSurDossier, { n: 0 });
  return (
    <form action={produire} className="ddo-p">
      <input type="hidden" name="numero" value={numero} />
      <label className="ddo-pl">
        <span>Produire un document</span>
        <select name="modele" className="v-input" required defaultValue="">
          <option value="" disabled>
            Choisir un modèle…
          </option>
          {modeles.map((m) => (
            <option key={m.code} value={m.code}>
              {m.libelle}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="v-btn" disabled={enCours}>
        <Icone n="fichier" s={16} w={2} />
        {enCours ? "Demande…" : "Produire"}
      </button>
      <Retour etat={etat} />
    </form>
  );
}

/** Annuler un document émis : motif obligatoire, conservé et journalisé. */
export function AnnulationDocument({ id, numero }: { id: string; numero: string }) {
  const [etat, annuler, enCours] = useActionState(annulerDocumentEmis, { n: 0 });
  return (
    <details className="ddo-x">
      <summary>Annuler…</summary>
      <form action={annuler} className="ddo-f">
        <input type="hidden" name="document" value={id} />
        <p className="v-help">
          Le document {numero} restera consultable, mais la page de vérification le dira annulé. Une annulation ne se défait pas.
        </p>
        <label className="ddo-pl">
          <span>Motif (obligatoire)</span>
          <textarea key={etat.n} name="motif" rows={3} minLength={3} maxLength={2000} required defaultValue={etat.erreur ? etat.texte : ""} className="v-input" />
        </label>
        <button type="submit" className="v-btn crit sm" disabled={enCours}>
          {enCours ? "Enregistrement…" : "Confirmer l'annulation"}
        </button>
        <Retour etat={etat} />
      </form>
    </details>
  );
}

/** Relit la page tant qu'un document est en préparation (deux minutes au plus). */
export function SuiviProduction({ actif }: { actif: boolean }) {
  const router = useRouter();
  const [essais, setEssais] = useState(0);
  useEffect(() => {
    if (!actif || essais >= 40) return;
    const t = setTimeout(() => {
      router.refresh();
      setEssais((n) => n + 1);
    }, 3000);
    return () => clearTimeout(t);
  }, [actif, essais, router]);
  return null;
}
