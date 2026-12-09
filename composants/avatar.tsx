// Pastille aux initiales, teinte tirée du nom (maquette validée : `Av`).

const TEINTES = ["#12505e", "#54538c", "#a07a22", "#2f7a5c", "#8a4b6b", "#3d6b8f", "#6b5a2e"];

export function initiales(nom: string): string {
  return nom
    .split(/[\s-]+/)
    .filter((m) => /\p{L}/u.test(m))
    .slice(0, 2)
    .map((m) => m.match(/\p{L}/u)![0]!.toUpperCase())
    .join("");
}

export function Avatar({ nom, s = 30 }: { nom: string; s?: number }) {
  let x = 0;
  for (const ch of nom) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
  return (
    <span
      className="av"
      style={{ background: TEINTES[x % TEINTES.length], width: s, height: s, fontSize: Math.round(s * 0.37) }}
      title={nom}
      aria-hidden="true"
    >
      {initiales(nom) || "?"}
    </span>
  );
}
