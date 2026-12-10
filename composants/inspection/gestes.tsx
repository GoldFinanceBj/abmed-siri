"use client";

import { useActionState } from "react";
import type { EtatForm } from "@/lib/etat-form";

// Gestes de l'inspection qui portent une saisie : motif (renvoi, annulation),
// format de la mission. Le serveur relit le droit à chaque geste.

type Action = (etat: EtatForm, fd: FormData) => Promise<EtatForm>;

function Caches({ cache }: { cache: Record<string, string> }) {
  return (
    <>
      {Object.entries(cache).map(([k, x]) => (
        <input key={k} type="hidden" name={k} value={x} />
      ))}
    </>
  );
}

/** Un geste à motif obligatoire, replié derrière son libellé. */
export function GesteMotif({
  action,
  cache,
  resume,
  aide,
  bouton,
  danger = false,
}: {
  action: Action;
  cache: Record<string, string>;
  resume: string;
  aide: string;
  bouton: string;
  danger?: boolean;
}) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  const saisi = typeof etat.valeurs?.motif === "string" ? etat.valeurs.motif : "";
  return (
    <details className="ddo-x" open={Boolean(etat.erreur)}>
      <summary>{resume}</summary>
      <form action={agir} className="ddo-f">
        <Caches cache={cache} />
        <p className="v-help">{aide}</p>
        <label className="ddo-pl">
          <span>Motif (obligatoire)</span>
          <textarea key={etat.n} name="motif" rows={3} minLength={3} maxLength={2000} required defaultValue={saisi} className="v-input" />
        </label>
        <button type="submit" className={`v-btn sm${danger ? " crit" : ""}`} disabled={enCours}>
          {enCours ? "Enregistrement…" : bouton}
        </button>
        {etat.erreur ? (
          <p className="frm-e" role="alert">
            {etat.erreur}
          </p>
        ) : null}
      </form>
    </details>
  );
}

/** Choix du format de la mission. */
export function ChoixFormat({ action, reference, actuel, formats }: { action: Action; reference: string; actuel: string | null; formats: { code: string; libelle: string }[] }) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  return (
    <form action={agir} className="mis-format">
      <input type="hidden" name="reference" value={reference} />
      <label className="v-field">
        <span>Format</span>
        <select name="format" defaultValue={actuel ?? ""} className="v-input" required>
          <option value="" disabled>
            Choisir…
          </option>
          {formats.map((f) => (
            <option key={f.code} value={f.code}>
              {f.libelle}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="v-btn ghost sm" disabled={enCours}>
        {enCours ? "…" : actuel ? "Changer" : "Choisir"}
      </button>
      {etat.erreur ? (
        <span className="frm-be" role="alert">
          {etat.erreur}
        </span>
      ) : null}
    </form>
  );
}
