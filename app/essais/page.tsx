import Link from "next/link";
import { Icone } from "@/composants/icones";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { LIBELLES_STATUT_ESSAI, STATUTS_ESSAI, TONS_STATUT_ESSAI, type StatutEssai } from "@/modules/demarches/essais-regles";
import { essaisPublics } from "@/modules/demarches/registres";

// Registre public des essais cliniques (CT, lot 6 #6d ; ACC-15) : sans
// compte, lu dans la seule vue essais_publics. Ni investigateur, ni
// conditions de l'autorisation : le titre en langage courant, la phase, le
// produit, les sites, l'état et, une fois l'essai terminé, ses résultats.

export const metadata = { title: "Registre des essais cliniques · SIRI" };

const LIMITE = 200;
const adresse = (q: string | undefined, statut: StatutEssai | null) => {
  const p = new URLSearchParams();
  if (q) p.set("q", q);
  if (statut) p.set("etat", statut);
  const s = p.toString();
  return s ? `/essais?${s}` : "/essais";
};

export default async function Essais({ searchParams }: { searchParams: Promise<{ q?: string; etat?: string }> }) {
  const { pays, infos } = await paysCourant();
  const { q: brut, etat } = await searchParams;
  const q = brut?.trim().slice(0, 80) || undefined;
  const statut = (STATUTS_ESSAI as readonly string[]).includes(etat ?? "") ? (etat as StatutEssai) : null;
  const jour = aujourdhui(new Date(), infos.fuseau);
  const liste = await essaisPublics(base(pays), { q, statut });
  return (
    <main className="connexion verif pub-rep">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · {infos.nom} · consultation libre
          </div>
          <h1 className="titre">Registre des essais cliniques</h1>
          <p className="v-help">
            Les essais cliniques autorisés par l&apos;{infos.nomAgence} : ce qui est étudié, par qui, où, et où en est l&apos;essai. Les résultats sont
            publiés quand l&apos;essai est terminé.
          </p>
        </div>
        <form method="get" action="/essais" className="rech" role="search">
          {statut ? <input type="hidden" name="etat" value={statut} /> : null}
          <label className="rech-c">
            <Icone n="recherche" s={18} />
            <span className="sr">Chercher un essai</span>
            <input type="search" name="q" defaultValue={q} placeholder="Maladie, produit, promoteur ou numéro d'essai" maxLength={80} autoComplete="off" />
          </label>
          <button type="submit" className="v-btn">
            Chercher
          </button>
        </form>
        <div className="chips" aria-label="Filtrer par état de l'essai">
          <Link className="chip" href={adresse(q, null)} aria-pressed={!statut}>
            Tous
          </Link>
          {STATUTS_ESSAI.map((s) => (
            <Link key={s} className="chip" href={adresse(q, s)} aria-pressed={s === statut}>
              {LIBELLES_STATUT_ESSAI[s]}
            </Link>
          ))}
        </div>
        {liste.length ? (
          <div className="tab-w">
            <table className="t">
              <thead>
                <tr>
                  <th>Essai</th>
                  <th>Promoteur</th>
                  <th>Phase</th>
                  <th>Autorisé le</th>
                  <th>État</th>
                </tr>
              </thead>
              <tbody>
                {liste.map((x) => (
                  <tr key={x.numero} className="clic">
                    <td>
                      <Link href={`/essais/${x.numero}`} className="t-dos t-lien">
                        <b>{x.titre}</b>
                        <small>
                          {x.numero} · {x.produit}
                          {x.pathologie ? ` · ${x.pathologie}` : ""}
                        </small>
                      </Link>
                    </td>
                    <td data-l="Promoteur">{x.promoteur}</td>
                    <td className="nw" data-l="Phase">
                      {x.phase}
                    </td>
                    <td className="nw" data-l="Autorisé le">
                      {formatDate(x.autoriseLe)}
                    </td>
                    <td className="nw" data-l="État">
                      <span className={`v-tag ${TONS_STATUT_ESSAI[x.statut]}`}>{LIBELLES_STATUT_ESSAI[x.statut]}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="vide-c">
            <Icone n="essai" s={28} w={2} />
            <b>{q ? "Aucun essai ne correspond" : statut ? "Aucun essai dans cet état" : "Aucun essai au registre"}</b>
            <span className="v-help">{q || statut ? "Retirez la recherche ou le filtre pour voir les autres essais." : "Les essais autorisés apparaîtront ici dès leur autorisation."}</span>
          </div>
        )}
        {liste.length >= LIMITE ? <p className="v-help">Seuls les {LIMITE} plus récents sont affichés : précisez la recherche.</p> : null}
        <p className="v-help">
          Consulté le {formatDate(jour)}. <Link href="/textes">Textes publiés</Link> · <Link href="/medicaments">Médicaments autorisés</Link> ·{" "}
          <Link href="/declarer">Déclarer un effet indésirable</Link>
        </p>
      </div>
    </main>
  );
}
