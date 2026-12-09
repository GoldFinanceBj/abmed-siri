"use client";

import { useState } from "react";
import { creerSeanceAction } from "@/app/actions/commission";
import { Retour, useGeste } from "@/composants/commission/seance";
import { Icone } from "@/composants/icones";
import { FORMES, LIBELLES_FORME, type Forme } from "@/modules/homologation/commission-regles";

// Une date libre du calendrier : la séance se crée ce jour-là. Les membres
// sous mandat à cette date sont convoqués d'office (modifiable ensuite).

export function NouvelleSeance({ instance, date, libelle, passe }: { instance: string; date: string; libelle: string; passe: boolean }) {
  const g = useGeste();
  const [ouvert, setOuvert] = useState(false);
  const [v, setV] = useState({ libelle, debut: "09:00", fin: "13:00", forme: "sur_place" as Forme, salle: "", adresse: "", visio: "", extraordinaire: false });
  const maj = (x: Partial<typeof v>) => setV({ ...v, ...x });
  const e = g.erreurs;
  if (passe) return <p className="v-help" style={{ margin: 0 }}>Une séance ne se crée pas dans le passé.</p>;
  if (!ouvert) {
    return (
      <div>
        <button type="button" className="v-btn" onClick={() => setOuvert(true)}>
          <Icone n="plus" s={16} w={2} />
          Créer une séance ce jour
        </button>
      </div>
    );
  }
  const champ = (k: "libelle" | "debut" | "fin" | "salle" | "adresse" | "visio", l: string, type = "text") => (
    <label className="seance-ch">
      <span className="v-help">{l}</span>
      <input className="v-input" type={type} value={v[k]} onChange={(ev) => maj({ [k]: ev.target.value })} />
      {e[k] ? <span className="hm-err">{e[k]}</span> : null}
    </label>
  );
  return (
    <form
      className="ses-p"
      onSubmit={(ev) => {
        ev.preventDefault();
        g.lancer(() => creerSeanceAction(instance, JSON.stringify({ ...v, date })));
      }}
    >
      {champ("libelle", "Intitulé")}
      <div className="chips" role="group" aria-label="Forme">
        {FORMES.map((x) => (
          <button key={x} type="button" className="chip" aria-pressed={v.forme === x} onClick={() => maj({ forme: x })}>
            {LIBELLES_FORME[x]}
          </button>
        ))}
      </div>
      <div className="grille2">
        {champ("debut", "Début", "time")}
        {champ("fin", "Fin", "time")}
      </div>
      {v.forme !== "en_ligne" ? (
        <div className="grille2">
          {champ("salle", "Salle")}
          {champ("adresse", "Adresse")}
        </div>
      ) : null}
      {v.forme !== "sur_place" ? champ("visio", "Lien de visioconférence", "url") : null}
      <label className="check">
        <input type="checkbox" checked={v.extraordinaire} onChange={(ev) => maj({ extraordinaire: ev.target.checked })} />
        <span>Séance extraordinaire</span>
      </label>
      {e.date ? <p className="frm-e">{e.date}</p> : null}
      <div className="ses-a">
        <button type="submit" className="v-btn sm" disabled={g.envoi}>
          Créer la séance
        </button>
        <button type="button" className="lien" onClick={() => setOuvert(false)}>
          Annuler
        </button>
      </div>
      {g.retour?.erreurs?._ ? <Retour r={g.retour} /> : null}
    </form>
  );
}
