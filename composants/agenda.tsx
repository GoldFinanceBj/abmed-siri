"use client";

import Link from "next/link";
import { useState } from "react";
import { Icone } from "@/composants/icones";

// Calendrier mensuel de la maquette validée (classes ag-*) : un clic sur un
// jour ouvre ce qui s'y tient (lien ?j=AAAA-MM-JJ, la page serveur relit
// tout). Les jours non ouvrés et fériés sont hachurés.

export type EvenementAgenda = { k: string; d: string; fin?: string; t: string; niv?: "" | "plein" | "warn" | "ok" | "neutre" };

const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const JOURS = ["lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim."];
const iso = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
const deIso = (k: string) => new Date(`${k}T00:00:00Z`);
const longue = new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" });

export function Agenda({
  ev,
  sel,
  aujourdhui,
  lien,
  feries,
  semaine = [1, 2, 3, 4, 5],
  petit,
}: {
  ev: EvenementAgenda[];
  sel: string | null;
  aujourdhui: string;
  /** Adresse de la page, à laquelle s'ajoute « j=AAAA-MM-JJ » (se termine par ? ou &). */
  lien: string;
  feries: { d: string; t: string }[];
  semaine?: number[];
  petit?: boolean;
}) {
  const depart = deIso(sel ?? aujourdhui);
  const [m, setM] = useState(() => new Date(Date.UTC(depart.getUTCFullYear(), depart.getUTCMonth(), 1)));
  const dec = (m.getUTCDay() + 6) % 7;
  const nbJ = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 0)).getUTCDate();
  const nb = Math.ceil((dec + nbJ) / 7) * 7;
  const cases = Array.from({ length: nb }, (_, i) => new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), 1 - dec + i)));
  const fer = new Map(feries.map((f) => [f.d, f.t]));
  const bouger = (n: number) => setM(new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + n, 1)));
  const auj = deIso(aujourdhui);
  return (
    <div className={`ag${petit ? " petit" : ""}`}>
      <div className="ag-h">
        <h3 className="ag-t">
          {MOIS[m.getUTCMonth()]} <span>{m.getUTCFullYear()}</span>
        </h3>
        <span className="ag-nav">
          <button type="button" className="ag-b" onClick={() => bouger(-1)} aria-label="Mois précédent">
            <Icone n="retour" s={16} />
          </button>
          <button type="button" className="lien" onClick={() => setM(new Date(Date.UTC(auj.getUTCFullYear(), auj.getUTCMonth(), 1)))}>
            Aujourd&apos;hui
          </button>
          <button type="button" className="ag-b" onClick={() => bouger(1)} aria-label="Mois suivant">
            <Icone n="suite" s={16} />
          </button>
        </span>
      </div>
      <div className="ag-g" aria-label={`${MOIS[m.getUTCMonth()]} ${m.getUTCFullYear()}`}>
        {JOURS.map((j) => (
          <span className="ag-j" key={j} aria-hidden="true">
            {j}
          </span>
        ))}
        {cases.map((d) => {
          const k = iso(d);
          const l = ev.filter((e) => e.d <= k && k <= (e.fin ?? e.d));
          const f = fer.get(k);
          const off = !semaine.includes(d.getUTCDay()) || !!f;
          const cl = `ag-c${d.getUTCMonth() !== m.getUTCMonth() ? " dehors" : ""}${off ? " off" : ""}${k === aujourdhui ? " auj" : ""}${k === sel ? " sel" : ""}`;
          return (
            <Link
              key={k}
              href={`${lien}j=${k}`}
              scroll={false}
              className={cl}
              aria-current={k === sel ? "date" : undefined}
              aria-label={`${longue.format(d)}${f ? `, férié : ${f}` : ""}${l.length ? `, ${l.map((e) => e.t).join(", ")}` : ""}`}
            >
              <span className="ag-n">{d.getUTCDate()}</span>
              {f ? <span className="ag-f">{f}</span> : null}
              {l.slice(0, 2).map((e) => (
                <span key={e.k} className={`ag-e ${e.niv ?? ""}`}>
                  {e.t}
                </span>
              ))}
              {l.length > 2 ? <span className="ag-p">+{l.length - 2}</span> : null}
            </Link>
          );
        })}
      </div>
    </div>
  );
}
