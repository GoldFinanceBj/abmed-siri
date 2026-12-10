import Link from "next/link";
import { Icone } from "@/composants/icones";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { alertesPubliques } from "@/modules/vigilance/alertes";
import { LIBELLES_NATURE_ALERTE, lienAlertePublique } from "@/modules/vigilance/alertes-regles";

// Page publique « Alertes » (VIG-06, ACC-15) : sans compte, lue dans la
// seule vue alertes_publiques. Les alertes en cours d'abord ; les alertes
// levées restent consultables, avec le motif de la levée.

export const metadata = { title: "Alertes produits · SIRI" };

const LIMITE = 100;
const adresse = (q: string | undefined, levees: boolean) => {
  const p = new URLSearchParams();
  if (q) p.set("q", q);
  if (levees) p.set("levees", "1");
  const s = p.toString();
  return s ? `/alertes?${s}` : "/alertes";
};

export default async function Alertes({ searchParams }: { searchParams: Promise<{ q?: string; levees?: string }> }) {
  const { pays, infos } = await paysCourant();
  const { q: brut, levees: l } = await searchParams;
  const q = brut?.trim().slice(0, 80) || undefined;
  const levees = l === "1";
  const jour = aujourdhui(new Date(), infos.fuseau);
  const liste = await alertesPubliques(base(pays), q, levees, LIMITE);
  return (
    <main className="connexion verif pub-rep">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · {infos.nom} · consultation libre
          </div>
          <h1 className="titre">Alertes produits</h1>
          <p className="v-help">
            Les produits de santé de qualité inférieure, falsifiés ou non autorisés signalés par l&apos;{infos.nomAgence}. Si vous détenez un de ces lots,
            ne l&apos;utilisez pas : rapportez-le à votre pharmacie.
          </p>
        </div>
        <form method="get" action="/alertes" className="rech" role="search">
          {levees ? <input type="hidden" name="levees" value="1" /> : null}
          <label className="rech-c">
            <Icone n="recherche" s={18} />
            <span className="sr">Chercher une alerte</span>
            <input type="search" name="q" defaultValue={q} placeholder="Produit, numéro de lot ou numéro d'alerte" maxLength={80} autoComplete="off" />
          </label>
          <button type="submit" className="v-btn">
            Chercher
          </button>
        </form>
        <div className="chips" aria-label="Alertes affichées">
          <Link className="chip" href={adresse(q, false)} aria-pressed={!levees}>
            En cours
          </Link>
          <Link className="chip" href={adresse(q, true)} aria-pressed={levees}>
            Avec les alertes levées
          </Link>
        </div>
        {liste.length ? (
          <ul className="alq-pub">
            {liste.map((a) => (
              <li key={a.numero} className={a.leveeLe ? "levee" : undefined}>
                <Link href={lienAlertePublique(a.numero)} className="t-lien">
                  <span className="alq-pub-h">
                    <span className={`v-tag ${a.leveeLe ? "t-fait" : "t-alerte"}`}>{a.leveeLe ? "Levée" : LIBELLES_NATURE_ALERTE[a.nature]}</span>
                    <small>
                      {a.numero} · {formatHorodatage(a.diffuseeLe, infos.fuseau).slice(0, 10)}
                    </small>
                  </span>
                  <b>{a.titre}</b>
                </Link>
                <div className="v-help">
                  {a.designation}
                  {a.lots.length ? ` · lots ${a.lots.join(", ")}` : ""}
                </div>
                {a.leveeLe ? null : (
                  <div className="alq-ne">
                    <Icone n="alerte" s={16} w={2} /> Ne pas utiliser. Rapportez le produit à votre pharmacie.
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <div className="vide-c">
            <Icone n="alerte" s={28} w={2} />
            <b>{q ? "Aucune alerte ne correspond" : levees ? "Aucune alerte publiée" : "Aucune alerte en cours"}</b>
            <span className="v-help">
              {q ? (
                <>
                  Vérifiez le numéro de lot. Un produit suspect qui n&apos;est pas ici : <Link href="/signaler">signalez-le</Link>.
                </>
              ) : (
                "Les alertes de l'agence apparaissent ici dès leur diffusion."
              )}
            </span>
          </div>
        )}
        {liste.length >= LIMITE ? <p className="v-help">Seules les {LIMITE} plus récentes sont affichées : précisez la recherche.</p> : null}
        <p className="v-help">
          Consulté le {formatDate(jour)}. <Link href="/medicaments">Médicaments autorisés</Link> · <Link href="/signaler">Signaler un problème</Link> ·{" "}
          <Link href="/declarer">Déclarer un effet indésirable</Link>
        </p>
      </div>
    </main>
  );
}
