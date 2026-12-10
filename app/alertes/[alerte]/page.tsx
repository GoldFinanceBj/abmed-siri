import Link from "next/link";
import { notFound } from "next/navigation";
import { Icone } from "@/composants/icones";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { alertePublique, type AlertePublique } from "@/modules/vigilance/alertes";
import { LIBELLES_NATURE_ALERTE } from "@/modules/vigilance/alertes-regles";

// Fiche publique d'une alerte, à son adresse citable (/alertes/2026-03) :
// ce que la vue alertes_publiques publie — produit, lots, conduite à tenir,
// compléments datés et, une fois levée, le motif de la levée.

export const metadata = { title: "Alerte produit · SIRI" };

export default async function AlerteProduit({ params }: { params: Promise<{ alerte: string }> }) {
  const { pays, infos } = await paysCourant();
  let a: AlertePublique;
  try {
    a = await alertePublique(base(pays), decodeURIComponent((await params).alerte));
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const jour = aujourdhui(new Date(), infos.fuseau);
  const quand = (d: Date) => formatHorodatage(d, infos.fuseau);
  return (
    <main className="connexion verif pub-rep">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · {infos.nom} · alerte {a.numero}
          </div>
          <div className="chips" style={{ marginBottom: 6 }}>
            <span className={`v-tag ${a.leveeLe ? "t-fait" : "t-alerte"}`}>{a.leveeLe ? "Alerte levée" : LIBELLES_NATURE_ALERTE[a.nature]}</span>
            <span className="v-tag t-neutre">{a.mesure}</span>
          </div>
          <h1 className="titre">{a.titre}</h1>
          <p className="v-help">Diffusée le {quand(a.diffuseeLe)}</p>
        </div>
        {a.leveeLe ? (
          <div className="verif-r ok" role="status">
            <Icone n="check" s={22} w={2} />
            <div>
              <b>Alerte levée le {quand(a.leveeLe)}.</b>
              {a.motifLevee ? <p>{a.motifLevee}</p> : null}
            </div>
          </div>
        ) : (
          <div className="verif-r ko" role="status">
            <Icone n="alerte" s={22} w={2} />
            <div>
              <b>Conduite à tenir</b>
              <p className="alq-cons">{a.conseil}</p>
            </div>
          </div>
        )}
        <dl className="verif-d">
          <dt>Produit</dt>
          <dd>{a.designation}</dd>
          <dt>Lots</dt>
          <dd>{a.lots.length ? a.lots.map((l) => <span key={l} className="verif-c alq-lot">{l}</span>) : "Non précisés : tous les lots sont concernés"}</dd>
          {a.fabricant ? (
            <>
              <dt>Fabricant déclaré</dt>
              <dd>{a.fabricant}</dd>
            </>
          ) : null}
          <dt>Constat</dt>
          <dd className="vig-motif">{a.description}</dd>
          {a.leveeLe ? (
            <>
              <dt>Conduite qui était demandée</dt>
              <dd className="vig-motif">{a.conseil}</dd>
            </>
          ) : null}
        </dl>
        {a.complements.length ? (
          <>
            <h2 className="cal-h">Compléments</h2>
            <ul className="vig-pr">
              {a.complements.map((c, k) => (
                <li key={k}>
                  <div className="vig-motif">{c.texte}</div>
                  <div className="v-help">{quand(c.le)}</div>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <p className="v-help">
          Vous avez pris ce produit et ressenti un effet indésirable : <Link href="/declarer">déclarez-le</Link>. Un autre produit suspect :{" "}
          <Link href="/signaler">signalez-le</Link>.
        </p>
        <p className="v-help">
          Consulté le {formatDate(jour)}. <Link href="/alertes">Toutes les alertes</Link>
        </p>
      </div>
    </main>
  );
}
