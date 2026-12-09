"use client";

import { useEffect, useRef, useState } from "react";

// Signature de l'inspecté sur l'écran de la tablette (doigt ou stylet).
// L'image (PNG) part avec le relevé ; elle n'est pas une signature
// électronique, mais la trace de la lecture des écarts en clôture.

export function PaveSignature({ onChange }: { onChange: (png: Blob | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const trace = useRef(false);
  const [vide, setVide] = useState(true);

  useEffect(() => {
    const c = ref.current!;
    const r = c.getBoundingClientRect();
    const k = window.devicePixelRatio || 1;
    c.width = Math.round(r.width * k);
    c.height = Math.round(r.height * k);
    const g = c.getContext("2d")!;
    g.scale(k, k);
    g.lineWidth = 2.4;
    g.lineCap = "round";
    g.lineJoin = "round";
    g.strokeStyle = "#0b2a31";
  }, []);

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };
  const exporter = () => ref.current!.toBlob((b) => onChange(b), "image/png");

  return (
    <div className="sig">
      <canvas
        ref={ref}
        className="sig-c"
        aria-label="Zone de signature"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const g = e.currentTarget.getContext("2d")!;
          const [x, y] = point(e);
          g.beginPath();
          g.moveTo(x, y);
          g.lineTo(x + 0.1, y + 0.1);
          g.stroke();
          trace.current = true;
        }}
        onPointerMove={(e) => {
          if (!trace.current) return;
          const g = e.currentTarget.getContext("2d")!;
          const [x, y] = point(e);
          g.lineTo(x, y);
          g.stroke();
        }}
        onPointerUp={() => {
          if (!trace.current) return;
          trace.current = false;
          setVide(false);
          exporter();
        }}
      />
      <div className="sig-p">
        <span className="v-help">{vide ? "Signez dans le cadre, du doigt ou au stylet." : "Signature recueillie."}</span>
        <button
          type="button"
          className="v-btn sm ghost"
          disabled={vide}
          onClick={() => {
            const c = ref.current!;
            c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
            setVide(true);
            onChange(null);
          }}
        >
          Effacer
        </button>
      </div>
    </div>
  );
}
