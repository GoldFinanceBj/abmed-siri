"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

// Panneau latéral (panneau bas sur téléphone) ouvert par l'adresse (?id=…) :
// il se lie, se partage et revient avec le bouton retour. Échap, le voile ou
// « Fermer » mènent à l'adresse sans le panneau.

export function Tiroir({
  fermer,
  kicker,
  titre,
  large,
  children,
}: {
  fermer: string;
  kicker: string;
  /** Nom accessible du panneau. */
  titre: string;
  large?: boolean;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const avant = document.activeElement as HTMLElement | null;
    ref.current?.focus({ preventScroll: true });
    const touche = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) router.push(fermer, { scroll: false });
    };
    document.addEventListener("keydown", touche);
    return () => {
      document.removeEventListener("keydown", touche);
      if (avant?.isConnected) avant.focus({ preventScroll: true });
    };
  }, [fermer, router]);
  return (
    <>
      <Link className="voile" href={fermer} scroll={false} aria-hidden tabIndex={-1} />
      <aside className={`tiroir${large ? " large" : ""}`} role="dialog" aria-modal="true" aria-label={titre} tabIndex={-1} ref={ref}>
        <Link className="poignee" href={fermer} scroll={false} aria-hidden tabIndex={-1}>
          <i />
        </Link>
        <div className="tiroir-h">
          <span className="v-kicker">{kicker}</span>
          <Link className="v-btn ghost sm" href={fermer} scroll={false}>
            Fermer
          </Link>
        </div>
        {children}
      </aside>
    </>
  );
}
