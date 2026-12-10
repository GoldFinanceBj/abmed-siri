"use client";

import { Children, useState } from "react";

// Une liste longue, repliée : les premiers éléments, puis « Afficher les N »
// (ou, par paquets, « Afficher 30 de plus »).

export function Repli({ n, pas, children }: { n: number; pas?: number; children: React.ReactNode }) {
  const tous = Children.toArray(children);
  const [vus, setVus] = useState(n);
  const reste = tous.length - vus;
  return (
    <>
      {tous.slice(0, vus)}
      {reste > 0 ? (
        <button type="button" className="lien pl-plus" onClick={() => setVus(pas ? vus + pas : tous.length)}>
          {pas ? `Afficher ${Math.min(pas, reste)} de plus (${reste} restants)` : `Afficher les ${tous.length}`}
        </button>
      ) : vus > n && !pas ? (
        <button type="button" className="lien pl-plus" onClick={() => setVus(n)}>
          Réduire
        </button>
      ) : null}
    </>
  );
}
