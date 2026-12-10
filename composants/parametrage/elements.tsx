"use client";

import type { CSSProperties, ReactNode } from "react";
import { Icone } from "@/composants/icones";
import { LIBELLES_NATURE, NATURES_CHAMP, codeDeLibelle, type NatureChamp } from "@/modules/homologation/regles";

// Éléments communs des éditeurs de réglages (homologation, démarches des
// autres fonctions) : carte, case à cocher, flèches de déplacement, et les
// listes des pièces attendues et des champs d'un formulaire.

export type Option = { code: string; libelle: string };
export type PieceAttendue = { code: string; libelle: string; obligatoire: boolean; aide: string };
export type ChampFormulaire = { code: string; libelle: string; nature: NatureChamp; liste: string | null; obligatoire: boolean; aide: string };

export function deplacer<T>(l: T[], de: number, vers: number) {
  const [x] = l.splice(de, 1);
  l.splice(vers, 0, x!);
}

export function Deplacer({ i, n, bouger, retirer, off, quoi }: { i: number; n: number; bouger: (de: number, vers: number) => void; retirer?: () => void; off: boolean; quoi: string }) {
  if (off) return null;
  return (
    <span className="et-o">
      <button type="button" className="mv monte" aria-label={`Monter ${quoi}`} disabled={i === 0} onClick={() => bouger(i, i - 1)}>
        <Icone n="chevron" s={14} />
      </button>
      <button type="button" className="mv descend" aria-label={`Descendre ${quoi}`} disabled={i === n - 1} onClick={() => bouger(i, i + 1)}>
        <Icone n="chevron" s={14} />
      </button>
      {retirer ? (
        <button type="button" className="mv" aria-label={`Retirer ${quoi}`} onClick={retirer}>
          <Icone n="croix" s={13} />
        </button>
      ) : null}
    </span>
  );
}

export function Carte({ kicker, children, aide }: { kicker: string; children: ReactNode; aide?: string }) {
  return (
    <div className="v-card boite regle">
      <div className="v-kicker">{kicker}</div>
      {children}
      {aide ? <p className="v-help">{aide}</p> : null}
    </div>
  );
}

export function Case({ coche, changer, off, children }: { coche: boolean; changer: (b: boolean) => void; off: boolean; children: ReactNode }) {
  return (
    <label className="ins-case">
      <input type="checkbox" checked={coche} disabled={off} onChange={(e) => changer(e.target.checked)} />
      {children}
    </label>
  );
}

/** Pièces attendues d'un type : intitulé, obligatoire, aide, ordre. */
export function ListePieces({ pieces, maj, off }: { pieces: PieceAttendue[]; maj: (f: (l: PieceAttendue[]) => void) => void; off: boolean }) {
  return (
    <>
      <ol className="gr">
        {pieces.map((x, k) => (
          <li key={x.code} className="gr-l ins-pc" style={{ "--i": k } as CSSProperties}>
            <span className="et-n">{k + 1}</span>
            <input className="v-input" aria-label={`Pièce ${k + 1}`} value={x.libelle} disabled={off} onChange={(e) => maj((l) => void (l[k]!.libelle = e.target.value))} />
            <Case coche={x.obligatoire} off={off} changer={(b) => maj((l) => void (l[k]!.obligatoire = b))}>
              Obligatoire
            </Case>
            <Deplacer i={k} n={pieces.length} off={off} quoi={`la pièce ${k + 1}`} bouger={(a, b) => maj((l) => deplacer(l, a, b))} retirer={() => maj((l) => void l.splice(k, 1))} />
            <input
              className="v-input ins-pc-a"
              aria-label={`Aide pour la pièce ${k + 1}`}
              placeholder="Aide au demandeur (facultatif)"
              value={x.aide}
              disabled={off}
              onChange={(e) => maj((l) => void (l[k]!.aide = e.target.value))}
            />
          </li>
        ))}
      </ol>
      {off || pieces.length >= 60 ? null : (
        <div className="ajouts">
          <button
            type="button"
            className="v-btn ghost sm"
            onClick={() => maj((l) => void l.push({ code: codeDeLibelle("Nouvelle pièce", l.map((z) => z.code)), libelle: "Nouvelle pièce", obligatoire: true, aide: "" }))}
          >
            <Icone n="plus" s={16} /> Pièce
          </button>
        </div>
      )}
    </>
  );
}

/** Champs d'un formulaire : intitulé, nature (liste des nomenclatures pour un choix), obligatoire, ordre. */
export function ListeChamps({ champs, maj, off, listes, vide }: { champs: ChampFormulaire[]; maj: (f: (l: ChampFormulaire[]) => void) => void; off: boolean; listes: Option[]; vide: string }) {
  return (
    <>
      {champs.length ? (
        <ol className="gr">
          {champs.map((x, k) => (
            <li key={x.code} className="gr-l ins-ch" style={{ "--i": k } as CSSProperties}>
              <span className="et-n">{k + 1}</span>
              <input className="v-input" aria-label={`Champ ${k + 1}`} value={x.libelle} disabled={off} onChange={(e) => maj((l) => void (l[k]!.libelle = e.target.value))} />
              <Deplacer i={k} n={champs.length} off={off} quoi={`le champ ${k + 1}`} bouger={(a, b) => maj((l) => deplacer(l, a, b))} retirer={() => maj((l) => void l.splice(k, 1))} />
              <span className="ins-ch-o">
                <select
                  className="v-input"
                  aria-label={`Nature du champ ${k + 1}`}
                  value={x.nature}
                  disabled={off}
                  onChange={(e) =>
                    maj((l) => {
                      const c = l[k]!;
                      c.nature = e.target.value as NatureChamp;
                      c.liste = c.nature === "liste" ? (c.liste ?? listes[0]?.code ?? null) : null;
                    })
                  }
                >
                  {NATURES_CHAMP.map((n) => (
                    <option key={n} value={n}>
                      {LIBELLES_NATURE[n]}
                    </option>
                  ))}
                </select>
                {x.nature === "liste" ? (
                  <select className="v-input ins-c" aria-label={`Liste du champ ${k + 1}`} value={x.liste ?? ""} disabled={off} onChange={(e) => maj((l) => void (l[k]!.liste = e.target.value || null))}>
                    {listes.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.libelle}
                      </option>
                    ))}
                  </select>
                ) : null}
                <Case coche={x.obligatoire} off={off} changer={(b) => maj((l) => void (l[k]!.obligatoire = b))}>
                  Obligatoire
                </Case>
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="v-help">{vide}</p>
      )}
      {off || champs.length >= 60 ? null : (
        <div className="ajouts">
          <button
            type="button"
            className="v-btn ghost sm"
            onClick={() => maj((l) => void l.push({ code: codeDeLibelle("Nouveau champ", l.map((z) => z.code)), libelle: "Nouveau champ", nature: "texte", liste: null, obligatoire: false, aide: "" }))}
          >
            <Icone n="plus" s={16} /> Champ
          </button>
        </div>
      )}
    </>
  );
}
