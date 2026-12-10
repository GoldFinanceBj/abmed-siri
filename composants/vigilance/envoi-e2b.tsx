"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import type { EtatForm } from "@/lib/etat-form";

// « À transmettre » : les cas évalués dont la dernière version n'est pas
// encore partie vers VigiFlow (ou a été refusée). Les cas cochés forment un
// lot, écrit puis téléchargé ; un cas bloqué dit ce qui manque.

export type LigneEnvoi = {
  numero: string;
  lien: string;
  produit: string | null;
  effet: string | null;
  version: number;
  evalue: string | null;
  precedent: string | null;
  blocages: string[];
};

export function EnvoiE2B({ action, lignes }: { action: (e: EtatForm, fd: FormData) => Promise<EtatForm>; lignes: LigneEnvoi[] }) {
  const [etat, agir, enCours] = useActionState(action, { n: 0 });
  const prets = lignes.filter((l) => !l.blocages.length).map((l) => l.numero);
  const [coches, setCoches] = useState<Set<string>>(() => new Set(prets));
  const basculer = (n: string) =>
    setCoches((s) => {
      const t = new Set(s);
      if (t.has(n)) t.delete(n);
      else t.add(n);
      return t;
    });
  const tous = prets.length > 0 && prets.every((n) => coches.has(n));
  return (
    <form action={agir} aria-busy={enCours || undefined}>
      <div className="tab-w">
        <table className="t e2b-t">
          <thead>
            <tr>
              <th className="e2b-c">
                <input
                  type="checkbox"
                  aria-label="Tout cocher"
                  checked={tous}
                  disabled={!prets.length}
                  onChange={() => setCoches(tous ? new Set() : new Set(prets))}
                />
              </th>
              <th>Cas</th>
              <th>Évaluation</th>
              <th>État</th>
            </tr>
          </thead>
          <tbody>
            {lignes.map((l) => (
              <tr key={l.numero}>
                <td className="e2b-c">
                  <input
                    type="checkbox"
                    name="cas"
                    value={l.numero}
                    aria-label={`Transmettre ${l.numero}`}
                    checked={coches.has(l.numero)}
                    disabled={l.blocages.length > 0}
                    onChange={() => basculer(l.numero)}
                  />
                </td>
                <td className="e2b-d">
                  <Link href={l.lien} className="t-dos t-lien">
                    <b>{l.numero}</b>
                    <span>{[l.produit, l.effet].filter(Boolean).join(" · ") || "—"}</span>
                  </Link>
                </td>
                <td className="e2b-v" data-l="Évaluation">
                  Version {l.version}
                  <div className="v-help">{l.evalue ? `évaluée le ${l.evalue}` : "—"}</div>
                </td>
                <td className="e2b-e" data-l="État">
                  {l.blocages.length ? (
                    <>
                      <span className="v-tag t-warn">Bloqué</span>
                      <div className="v-help vig-retard">{l.blocages[0]}</div>
                    </>
                  ) : (
                    <span className="v-tag t-cours">Prêt</span>
                  )}
                  {l.precedent ? <div className="v-help">{l.precedent}</div> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="rp-a e2b-a">
        <span className="v-help">
          {coches.size ? `${coches.size} cas dans le lot.` : "Cochez les cas à transmettre."} Le lot s&apos;écrit au format E2B(R3) ; téléchargez-le, puis déposez-le
          dans VigiFlow.
        </span>
        <button type="submit" className="v-btn sm" disabled={enCours || !coches.size}>
          {enCours ? "Écriture du lot…" : "Préparer le lot"}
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
