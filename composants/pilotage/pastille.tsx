"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Icone } from "@/composants/icones";

// Une pastille de filtre du pilotage : une liste déroulante qui mène à
// l'adresse de la vue filtrée (les filtres vivent dans l'adresse : la vue se
// lie, se partage et revient avec le bouton retour).

export type ChoixPastille = { v: string; l: string; g?: string; href: string };

export function Pastille({ libelle, valeur, choix }: { libelle: string; valeur: string; choix: ChoixPastille[] }) {
  const router = useRouter();
  const [enCours, demarrer] = useTransition();
  const on = valeur !== "" && valeur !== choix[0]?.v;
  const groupes: [string | undefined, ChoixPastille[]][] = [];
  for (const c of choix) {
    const g = groupes.at(-1);
    if (g && g[0] === c.g) g[1].push(c);
    else groupes.push([c.g, [c]]);
  }
  const option = (c: ChoixPastille) => (
    <option key={c.v} value={c.v}>
      {c.l}
    </option>
  );
  return (
    <label className={`pl-p${on ? " on" : ""}`} aria-busy={enCours || undefined}>
      <span className="sr">{libelle}</span>
      <select
        value={valeur}
        aria-label={libelle}
        onChange={(e) => {
          const c = choix.find((x) => x.v === e.target.value);
          if (c) demarrer(() => router.push(c.href, { scroll: false }));
        }}
      >
        {groupes.map(([g, l], i) =>
          g ? (
            <optgroup key={`${g}-${i}`} label={g}>
              {l.map(option)}
            </optgroup>
          ) : (
            l.map(option)
          ),
        )}
      </select>
      <Icone n="bas" s={14} w={2.2} />
    </label>
  );
}
