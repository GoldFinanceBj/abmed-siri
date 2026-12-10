"use client";

import { Icone } from "@/composants/icones";

/** Imprime la page (procès-verbal…) ; l'habillage de SIRI est masqué à l'impression. */
export function Imprimer({ libelle = "Imprimer" }: { libelle?: string }) {
  return (
    <button type="button" className="v-btn ghost sm" onClick={() => window.print()}>
      <Icone n="fichier" s={16} />
      {libelle}
    </button>
  );
}
