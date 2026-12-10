import Link from "next/link";
import { Icone } from "@/composants/icones";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { NATURES_TEXTE, type NatureTexte } from "@/modules/demarches/decision-regles";
import { textesPublics } from "@/modules/demarches/registres";

// Textes et décisions publiés (NRS, lot 6 #6f ; ACC-15) : sans compte, lus
// dans la seule vue textes_publics (diffusion publique). Un texte abrogé
// reste consultable, avec le texte qui l'abroge.

export const metadata = { title: "Textes publiés · SIRI" };

const adresse = (q: string | undefined, nature: NatureTexte | null, tous: boolean) => {
  const p = new URLSearchParams();
  if (q) p.set("q", q);
  if (nature) p.set("nature", nature);
  if (tous) p.set("abroges", "1");
  const s = p.toString();
  return s ? `/textes?${s}` : "/textes";
};

export default async function Textes({ searchParams }: { searchParams: Promise<{ q?: string; nature?: string; abroges?: string }> }) {
  const { pays, infos } = await paysCourant();
  const { q: brut, nature: n, abroges } = await searchParams;
  const q = brut?.trim().slice(0, 80) || undefined;
  const nature = n && n in NATURES_TEXTE ? (n as NatureTexte) : null;
  const tous = abroges === "1";
  const jour = aujourdhui(new Date(), infos.fuseau);
  const liste = await textesPublics(base(pays), { q, nature, enVigueur: !tous });
  const natures = Object.entries(NATURES_TEXTE) as [NatureTexte, string][];
  return (
    <main className="connexion verif pub-rep">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · {infos.nom} · consultation libre
          </div>
          <h1 className="titre">Textes et décisions publiés</h1>
          <p className="v-help">
            Lois, décrets, arrêtés, décisions et lignes directrices qui encadrent les produits de santé, publiés par l&apos;{infos.nomAgence}.
          </p>
        </div>
        <form method="get" action="/textes" className="rech" role="search">
          {nature ? <input type="hidden" name="nature" value={nature} /> : null}
          {tous ? <input type="hidden" name="abroges" value="1" /> : null}
          <label className="rech-c">
            <Icone n="recherche" s={18} />
            <span className="sr">Chercher un texte</span>
            <input type="search" name="q" defaultValue={q} placeholder="Référence, intitulé ou mot du résumé" maxLength={80} autoComplete="off" />
          </label>
          <button type="submit" className="v-btn">
            Chercher
          </button>
        </form>
        <div className="chips" aria-label="Filtrer par nature">
          <Link className="chip" href={adresse(q, null, tous)} aria-pressed={!nature}>
            Toutes natures
          </Link>
          {natures.map(([code, libelle]) => (
            <Link key={code} className="chip" href={adresse(q, code, tous)} aria-pressed={code === nature}>
              {libelle}
            </Link>
          ))}
        </div>
        <div className="chips" aria-label="Textes affichés">
          <Link className="chip" href={adresse(q, nature, false)} aria-pressed={!tous}>
            En vigueur
          </Link>
          <Link className="chip" href={adresse(q, nature, true)} aria-pressed={tous}>
            Avec les textes abrogés
          </Link>
        </div>
        {liste.length ? (
          <ul className="alq-pub txt-pub">
            {liste.map((t) => (
              <li key={t.id} className={t.abrogeLe ? "levee" : undefined}>
                <span className="alq-pub-h">
                  <span className={`v-tag ${t.abrogeLe ? "t-neutre" : "t-fait"}`}>{t.abrogeLe ? "Abrogé" : NATURES_TEXTE[t.nature]}</span>
                  <small>
                    {t.reference} · signé le {formatDate(t.signeLe)}, publié le {formatDate(t.publieLe)}
                  </small>
                </span>
                <b>{t.titre}</b>
                {t.resume ? <div className="v-help" style={{ whiteSpace: "pre-line" }}>{t.resume}</div> : null}
                {t.abroge || t.abrogeLe ? (
                  <div className="v-help">
                    {t.abroge ? `Abroge ${t.abroge}. ` : ""}
                    {t.abrogeLe ? `Abrogé le ${formatDate(t.abrogeLe)}${t.abrogePar ? ` par ${t.abrogePar}` : ""}.` : ""}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <div className="vide-c">
            <Icone n="liste" s={28} w={2} />
            <b>{q || nature ? "Aucun texte ne correspond" : "Aucun texte publié"}</b>
            <span className="v-help">{q || nature ? "Retirez la recherche ou le filtre pour voir les autres textes." : "Les textes de l'agence apparaîtront ici dès leur publication."}</span>
          </div>
        )}
        <p className="v-help">
          Consulté le {formatDate(jour)}. <Link href="/essais">Essais cliniques</Link> · <Link href="/medicaments">Médicaments autorisés</Link> ·{" "}
          <Link href="/alertes">Alertes produits</Link>
        </p>
      </div>
    </main>
  );
}
