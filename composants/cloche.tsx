"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { lireToutes, ouvrirNotification } from "@/app/actions/notifications";
import { Icone } from "@/composants/icones";
import { ICONE_NIVEAU } from "@/composants/niveaux";
import type { NotificationVue } from "@/modules/notifications/notifications";

// La cloche de la barre du haut (maquette validée) : le nombre de notifications
// non lues, et au clic les plus récentes. Ouvrir une notification la marque
// comme lue et mène au dossier ; sans JavaScript, chaque ligne reste un
// formulaire qui fonctionne.

export function Cloche({ nonLues, dernieres }: { nonLues: number; dernieres: NotificationVue[] }) {
  const chemin = usePathname();
  // Ouverte sur une page donnée : changer de page la referme, sans effet à synchroniser.
  const [ouverteSur, setOuverteSur] = useState<string | null>(null);
  const ouverte = ouverteSur === chemin;
  const bouton = useRef<HTMLButtonElement>(null);
  const panneau = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ouverte) return;
    panneau.current?.focus();
    const touche = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOuverteSur(null);
      bouton.current?.focus();
    };
    document.addEventListener("keydown", touche);
    return () => document.removeEventListener("keydown", touche);
  }, [ouverte]);

  const compte = nonLues ? `${nonLues} non lue${nonLues > 1 ? "s" : ""}` : "Tout est lu";
  return (
    <>
      <button
        ref={bouton}
        type="button"
        className="ico cloche"
        aria-label={nonLues ? `Notifications (${compte})` : "Notifications"}
        aria-haspopup="dialog"
        aria-expanded={ouverte}
        onClick={() => setOuverteSur(ouverte ? null : chemin)}
      >
        <Icone n="cloche" s={19} />
        {nonLues ? <span className="v-badge">{nonLues > 99 ? "99+" : nonLues}</span> : null}
      </button>
      {ouverte ? (
        <>
          <div className="voile transparent" onClick={() => setOuverteSur(null)} />
          <div ref={panneau} className="cloche-m" role="dialog" aria-label="Notifications" tabIndex={-1}>
            <div className="pop-h">
              <b>Notifications</b>
              <span className="v-help">{compte}</span>
            </div>
            {dernieres.length ? (
              dernieres.map((n, i) => (
                <form key={n.id} action={ouvrirNotification}>
                  <input type="hidden" name="id" value={n.id} />
                  <button type="submit" className={`cm-l ${n.niveau}`} style={{ "--i": i } as CSSProperties}>
                    <span className="cm-i">
                      <Icone n={ICONE_NIVEAU[n.niveau]} s={16} />
                    </span>
                    <span>
                      <b>{n.numero ?? "SIRI"}</b>
                      <span>{n.libelle}</span>
                    </span>
                    <Icone n="chevron" s={14} />
                  </button>
                </form>
              ))
            ) : (
              <p className="cm-vide">Aucune notification non lue.</p>
            )}
            <div className="cm-pied">
              <Link href="/notifications" onClick={() => setOuverteSur(null)}>
                Toutes les notifications
              </Link>
              {nonLues ? (
                <form action={lireToutes}>
                  <button type="submit" className="v-btn ghost sm">
                    Tout marquer comme lu
                  </button>
                </form>
              ) : null}
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}
