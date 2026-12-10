"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type CSSProperties } from "react";
import { Avatar } from "@/composants/avatar";
import { Icone, type NomIcone } from "@/composants/icones";

// Sur téléphone (maquette validée, « Vue téléphone ») : barre d'onglets en
// bas, quatre écrans au plus, puis « Menu » qui monte une feuille avec tout
// le menu, l'identité et la déconnexion. Cachée sur grand écran (produit.css).

export type EntreeMenu = { href: string; libelle: string; court?: string; icone: NomIcone; nombre?: number };

export function BarreBas({
  groupes,
  actif,
  nom,
  role,
}: {
  groupes: [string, EntreeMenu[]][];
  actif: string;
  nom: string;
  role: string;
}) {
  const chemin = usePathname();
  const [ouvertSur, setOuvertSur] = useState<string | null>(null);
  const ouvert = ouvertSur === chemin;
  useEffect(() => {
    if (!ouvert) return;
    const touche = (e: KeyboardEvent) => e.key === "Escape" && setOuvertSur(null);
    document.addEventListener("keydown", touche);
    return () => document.removeEventListener("keydown", touche);
  }, [ouvert]);

  const tous = groupes.flatMap(([, l]) => l);
  const bas = tous.slice(0, 4);
  const ailleurs = !bas.some((e) => e.href === actif);
  const signal = tous.slice(4).some((e) => e.nombre);
  return (
    <>
      <nav className="barre-bas" aria-label="Menu SIRI">
        {bas.map((e) => (
          <Link key={e.href} href={e.href} className="bb" aria-current={actif === e.href && !ouvert ? "page" : undefined}>
            <span className="bb-i">
              <Icone n={e.icone} s={21} />
              {e.nombre ? <span className="bb-n">{e.nombre}</span> : null}
            </span>
            <span className="bb-t">{e.court ?? e.libelle}</span>
          </Link>
        ))}
        <button
          type="button"
          className="bb"
          aria-current={ouvert || (ailleurs && tous.some((e) => e.href === actif)) ? "page" : undefined}
          aria-expanded={ouvert}
          onClick={() => setOuvertSur(ouvert ? null : chemin)}
        >
          <span className="bb-i">
            <Icone n="menu" s={21} />
            {signal ? <span className="bb-n point" /> : null}
          </span>
          <span className="bb-t">Menu</span>
        </button>
      </nav>
      {ouvert ? (
        <>
          <div className="voile" onClick={() => setOuvertSur(null)} />
          <div className="feuille-menu" role="dialog" aria-modal="true" aria-label="Menu">
            <div className="poignee" onClick={() => setOuvertSur(null)}>
              <i />
            </div>
            <div className="fm-id">
              <Avatar nom={nom} s={40} />
              <span>
                <b>{nom}</b>
                <small>{role}</small>
              </span>
            </div>
            {groupes.map(([g, l], gi) => (
              <div className="fm-g" key={g}>
                <div className="v-kicker">{g}</div>
                <div className="fm-l">
                  {l.map((e, i) => (
                    <Link
                      key={e.href}
                      href={e.href}
                      className="fm-b"
                      style={{ "--i": gi * 3 + i } as CSSProperties}
                      aria-current={actif === e.href ? "page" : undefined}
                      onClick={() => setOuvertSur(null)}
                    >
                      <span className="fm-ic">
                        <Icone n={e.icone} s={20} />
                      </span>
                      <span className="fm-t">{e.libelle}</span>
                      {e.nombre ? <span className="nb-n">{e.nombre}</span> : null}
                    </Link>
                  ))}
                </div>
              </div>
            ))}
            <form action="/api/auth/deconnexion" method="post" className="fm-sortie">
              <button type="submit" className="v-btn ghost">
                Se déconnecter
              </button>
            </form>
          </div>
        </>
      ) : null}
    </>
  );
}
