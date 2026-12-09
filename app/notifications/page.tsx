import Link from "next/link";
import type { CSSProperties } from "react";
import { lireToutes, ouvrirNotification } from "@/app/actions/notifications";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { ICONE_NIVEAU } from "@/composants/niveaux";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { listeNotifications } from "@/modules/notifications/notifications";

export const metadata = { title: "Notifications · SIRI" };

// Toutes les notifications du compte (agents et usagers), les plus récentes
// d'abord. Ouvrir une ligne la marque comme lue et mène au dossier.

export default async function Notifications({ searchParams }: { searchParams: Promise<{ f?: string }> }) {
  const compte = await exigerCompte();
  const { pays, infos } = await paysCourant();
  const nonLuesSeules = (await searchParams).f === "non-lues";
  const liste = await listeNotifications(base(pays), compte.id, { nonLuesSeules });
  const nonLues = liste.filter((n) => !n.lue).length;
  const groupe = compte.espace === "agents" ? "Mon travail" : "Mon espace";
  return (
    <Coquille compte={compte} pays={infos} actif="/notifications" groupe={groupe} titre="Notifications">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            {nonLuesSeules ? `${liste.length} non lue${liste.length > 1 ? "s" : ""}` : "Les 100 plus récentes"}
          </div>
          <h1 className="titre">Notifications</h1>
        </div>
        <div className="nt-act">
          <div className="chips">
            <Link className="chip" href="/notifications" aria-pressed={!nonLuesSeules}>
              Toutes
            </Link>
            <Link className="chip" href="/notifications?f=non-lues" aria-pressed={nonLuesSeules}>
              Non lues
            </Link>
          </div>
          {nonLues ? (
            <form action={lireToutes}>
              <button type="submit" className="v-btn ghost sm">
                Tout marquer comme lu
              </button>
            </form>
          ) : null}
        </div>
      </div>
      {liste.length ? (
        <ul className="v-card nt">
          {liste.map((n, i) => (
            <li key={n.id}>
              <form action={ouvrirNotification}>
                <input type="hidden" name="id" value={n.id} />
                <button
                  type="submit"
                  className={`cm-l nt-l ${n.niveau}${n.lue ? " lue" : ""}`}
                  style={{ "--i": Math.min(i, 12) } as CSSProperties}
                >
                  <span className="cm-i">
                    <Icone n={ICONE_NIVEAU[n.niveau]} s={16} />
                  </span>
                  <span>
                    <b>{n.numero ?? "SIRI"}</b>
                    <span>{n.libelle}</span>
                  </span>
                  <span className="nt-d">
                    <span
                      className={`nt-pt${n.lue ? " vu" : ""}`}
                      role={n.lue ? undefined : "img"}
                      aria-label={n.lue ? undefined : "Non lue"}
                      aria-hidden={n.lue || undefined}
                    />
                    <time dateTime={n.creeLe}>{formatHorodatage(n.creeLe, infos.fuseau)}</time>
                    <Icone n="chevron" s={14} />
                  </span>
                </button>
              </form>
            </li>
          ))}
        </ul>
      ) : (
        <div className="vide-c">
          <Icone n="cloche" s={28} w={2} />
          <b>{nonLuesSeules ? "Tout est lu" : "Aucune notification"}</b>
          <span className="v-help">
            SIRI vous prévient ici quand un dossier vous attend, quand une échéance approche ou quand une décision est rendue.
          </span>
        </div>
      )}
    </Coquille>
  );
}
