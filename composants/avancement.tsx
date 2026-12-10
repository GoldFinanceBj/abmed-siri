import type { CSSProperties } from "react";

// Avancement d'un dossier dans son circuit, repris de la maquette validée :
// l'anneau (étape n sur N) et la barre d'étapes. `rang` compte les étapes non
// finales depuis zéro ; un dossier terminé a `rang = total`.

export function Anneau({ rang, total, taille = 54, attente }: { rang: number; total: number; taille?: number; attente?: boolean }) {
  const t = taille;
  const r = t / 2 - 5;
  const L = 2 * Math.PI * r;
  const f = total ? Math.min(1, rang / total) : 1;
  return (
    <svg className={`anneau${attente ? " attente" : ""}`} width={t} height={t} viewBox={`0 0 ${t} ${t}`} aria-hidden="true">
      <circle className="a-f" cx={t / 2} cy={t / 2} r={r} />
      <circle
        className="a-p"
        cx={t / 2}
        cy={t / 2}
        r={r}
        style={{ strokeDasharray: L, "--L": L, strokeDashoffset: L * (1 - f) } as CSSProperties}
        transform={`rotate(-90 ${t / 2} ${t / 2})`}
      />
      <text x={t / 2} y={t / 2 + 5} textAnchor="middle">
        {Math.min(rang + 1, total)}/{total}
      </text>
    </svg>
  );
}

export function BarreEtapes({ rang, total, libelle, attente }: { rang: number; total: number; libelle: string; attente?: boolean }) {
  const fini = rang >= total;
  return (
    <div className="prog">
      <div className="seg" aria-hidden="true">
        {Array.from({ length: total }, (_, i) => (
          <i key={i} className={i < rang ? "f" : i === rang ? (attente ? "a" : "c") : undefined} style={{ "--i": i } as CSSProperties} />
        ))}
      </div>
      <div className="lg-t">
        <span>
          <b>{fini ? "Terminé" : libelle}</b>{" "}
          <span className="v-help">
            · étape {Math.min(rang + 1, total)} sur {total}
          </span>
        </span>
      </div>
    </div>
  );
}
