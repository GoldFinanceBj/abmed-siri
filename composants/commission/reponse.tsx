"use client";

import { useState } from "react";
import { reponseAvisAction } from "@/app/actions/commission";
import { Retour, useGeste } from "@/composants/commission/seance";

// Le demandeur répond à une réserve ou à un ajournement de l'instance :
// le dossier revient à l'agence, pour un nouvel avis en séance.

export function ReponseAvis({ numero, etape, lienPieces }: { numero: string; etape: string; lienPieces: string }) {
  const [texte, setTexte] = useState("");
  const g = useGeste();
  if (g.retour?.ok) return <Retour r={g.retour} />;
  return (
    <div className="hm-rep">
      <label className="v-field">
        <span>Votre réponse à l&apos;avis</span>
        <textarea
          className="v-input"
          rows={4}
          maxLength={8000}
          value={texte}
          onChange={(e) => setTexte(e.target.value)}
          placeholder="Indiquez comment chaque réserve est levée ; les pièces déposées au dossier sont lues avec votre réponse."
        />
        <small className="v-help">
          Joignez d&apos;abord les pièces nouvelles ou corrigées :{" "}
          <a className="lien" href={lienPieces}>
            onglet Pièces
          </a>
          .
        </small>
      </label>
      <Retour r={g.retour} />
      <div className="hm-act">
        <button type="button" className="v-btn sm" disabled={g.envoi || texte.trim().length < 3} onClick={() => g.lancer(() => reponseAvisAction(numero, etape, texte))}>
          {g.envoi ? "…" : "Transmettre la réponse"}
        </button>
      </div>
    </div>
  );
}
