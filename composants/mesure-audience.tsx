"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

// Mesure d'audience (TEC-16) : à chaque écran affiché, le chemin (sans
// requête ni ancre) part vers /api/usages, qui le ramène à son gabarit et
// ajoute un au compteur du jour. Au premier chargement, la durée mesurée par
// le navigateur l'accompagne. Ni cookie, ni identifiant, ni empreinte.

let dernier: string | null = null;

function envoyer(chemin: string, duree: number | null) {
  const corps = JSON.stringify(duree === null ? { chemin } : { chemin, duree: Math.round(duree) });
  try {
    if (navigator.sendBeacon?.("/api/usages", new Blob([corps], { type: "text/plain;charset=UTF-8" }))) return;
    void fetch("/api/usages", { method: "POST", body: corps, keepalive: true, credentials: "same-origin" }).catch(() => {});
  } catch {
    // La mesure ne gêne jamais l'écran.
  }
}

export function MesureAudience() {
  const chemin = usePathname();
  useEffect(() => {
    if (!chemin || chemin === dernier) return;
    if (dernier !== null) {
      dernier = chemin;
      envoyer(chemin, null);
      return;
    }
    // Premier écran : la durée n'est connue qu'après l'événement « load ».
    const mesurer = () => {
      if (dernier !== null) return;
      dernier = chemin;
      const n = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      envoyer(chemin, n && n.loadEventEnd > 0 ? n.loadEventEnd : null);
    };
    if (document.readyState === "complete") {
      const t = setTimeout(mesurer, 0);
      return () => clearTimeout(t);
    }
    const auChargement = () => setTimeout(mesurer, 0);
    window.addEventListener("load", auChargement, { once: true });
    return () => window.removeEventListener("load", auChargement);
  }, [chemin]);
  return null;
}
