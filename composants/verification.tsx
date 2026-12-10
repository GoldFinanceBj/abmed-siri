"use client";

import { useState } from "react";
import { Icone } from "@/composants/icones";

// Comparer un PDF reçu avec le document émis : l'empreinte SHA-256 est
// calculée dans le navigateur ; le fichier ne quitte pas l'appareil.

type Resultat = { nom: string; identique: boolean } | { erreur: string } | null;

async function empreinte(f: File): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", await f.arrayBuffer());
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function ComparaisonEmpreinte({ attendue }: { attendue: string }) {
  const [r, setR] = useState<Resultat>(null);
  const [survol, setSurvol] = useState(false);
  const [calcul, setCalcul] = useState(false);
  async function comparer(f: File | undefined) {
    if (!f) return;
    setCalcul(true);
    try {
      setR({ nom: f.name, identique: (await empreinte(f)) === attendue });
    } catch {
      setR({ erreur: "Ce fichier n'a pas pu être lu : réessayez avec le PDF reçu." });
    } finally {
      setCalcul(false);
    }
  }
  return (
    <div className="verif-cmp">
      <label
        className={`verif-z${survol ? " survol" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setSurvol(true);
        }}
        onDragLeave={() => setSurvol(false)}
        onDrop={(e) => {
          e.preventDefault();
          setSurvol(false);
          void comparer(e.dataTransfer.files[0]);
        }}
      >
        <Icone n="depot" s={20} />
        <span>
          <b>{calcul ? "Calcul de l'empreinte…" : "Comparer avec le fichier reçu"}</b>
          <small>Déposez le PDF ici ou choisissez-le : il est analysé sur votre appareil, rien n&apos;est envoyé.</small>
        </span>
        <input type="file" accept="application/pdf,.pdf" className="verif-i" onChange={(e) => void comparer(e.target.files?.[0])} />
      </label>
      {r && "erreur" in r ? <p className="erreur">{r.erreur}</p> : null}
      {r && "nom" in r ? (
        r.identique ? (
          <p className="info" role="status">
            « {r.nom} » est identique, octet pour octet, au document émis.
          </p>
        ) : (
          <p className="erreur" role="alert">
            « {r.nom} » ne correspond pas au document émis : il a été modifié, ou ce n&apos;est pas le même document. Ne vous y fiez pas.
          </p>
        )
      ) : null}
    </div>
  );
}
