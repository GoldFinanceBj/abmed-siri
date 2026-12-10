"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Icone } from "@/composants/icones";
import { formatTaille } from "@/lib/format";

// Import d'un fichier E2B(R3) : un lot reçu (titulaire, autre centre, export
// de VigiFlow) ou l'accusé de VigiFlow sur un lot envoyé ; le serveur le
// reconnaît à sa racine, l'inscrit, puis ouvre la fiche du message.

export function ImportE2B() {
  const router = useRouter();
  const choixRef = useRef<HTMLInputElement>(null);
  const [fichier, setFichier] = useState<File | null>(null);
  const [enCours, setEnCours] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const [survol, setSurvol] = useState(false);

  async function envoyer(f: File | undefined) {
    if (!f || enCours) return;
    setFichier(f);
    setErreur(null);
    setEnCours(true);
    const corps = new FormData();
    corps.append("fichier", f);
    try {
      const r = await fetch("/api/vigilance/e2b/import", { method: "POST", body: corps });
      const j = (await r.json().catch(() => null)) as { lien?: string; nature?: string; message?: string } | null;
      if (!r.ok || !j?.lien) {
        setErreur(j?.message ?? "L'import n'a pas abouti : réessayez dans un instant.");
        return;
      }
      router.push(`${j.lien}?fait=${j.nature === "accuse" ? "accuse" : "importe"}`);
    } catch {
      setErreur("Le serveur ne répond pas : vérifiez la connexion, puis réessayez.");
    } finally {
      setEnCours(false);
      if (choixRef.current) choixRef.current.value = "";
    }
  }

  return (
    <div className="trf">
      <div
        className={`v-drop trf-z${survol ? " over" : ""}`}
        onClick={() => !enCours && choixRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setSurvol(true);
        }}
        onDragLeave={() => setSurvol(false)}
        onDrop={(e) => {
          e.preventDefault();
          setSurvol(false);
          void envoyer(e.dataTransfer.files[0]);
        }}
        role="button"
        tabIndex={0}
        aria-label="Importer un fichier E2B"
        aria-busy={enCours || undefined}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === " ") && !enCours) {
            e.preventDefault();
            choixRef.current?.click();
          }
        }}
      >
        <Icone n="depot" s={22} />
        {fichier ? (
          <span>
            <b>{fichier.name}</b> · {formatTaille(fichier.size)}
          </span>
        ) : (
          <span>Glissez ici un fichier E2B (lot reçu ou accusé de VigiFlow), ou cliquez pour le choisir</span>
        )}
        <small className="v-help">Fichier .xml au format ICH E2B(R3), 4 Mo au plus</small>
        <input ref={choixRef} type="file" hidden accept=".xml,application/xml,text/xml" onChange={(e) => void envoyer(e.target.files?.[0])} />
      </div>
      {enCours ? (
        <p className="v-help trf-e" role="status">
          Lecture du fichier…
        </p>
      ) : null}
      {erreur ? (
        <p className="frm-e" role="alert">
          {erreur}
        </p>
      ) : null}
    </div>
  );
}
