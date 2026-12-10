import Link from "next/link";
import { Icone } from "@/composants/icones";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { chercherMedicaments, FILTRES_REPERTOIRE, filtreRepertoire, type FiltreRepertoire } from "@/modules/homologation/repertoire";
import { LIBELLES_ETAT, TEINTE_ETAT } from "@/modules/referentiels/referentiels";

// Page publique « Médicaments autorisés » (HOM-12, ERG-04, ACC-15) : sans
// compte, lue dans la seule vue repertoire_public. Un médicament absent de
// la liste n'est pas autorisé : la page le dit et mène au signalement.

export const metadata = { title: "Médicaments autorisés · SIRI" };

const LIMITE = 200;
const adresse = (q: string | undefined, f: FiltreRepertoire) => {
  const p = new URLSearchParams();
  if (q) p.set("q", q);
  if (f !== "courants") p.set("etat", f);
  const s = p.toString();
  return s ? `/medicaments?${s}` : "/medicaments";
};

export default async function Medicaments({ searchParams }: { searchParams: Promise<{ q?: string; etat?: string }> }) {
  const { pays, infos } = await paysCourant();
  const { q: brut, etat } = await searchParams;
  const q = brut?.trim().slice(0, 80) || undefined;
  const filtre = filtreRepertoire(etat);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const liste = await chercherMedicaments(base(pays), q, filtre, jour, LIMITE);
  return (
    <main className="connexion verif pub-rep">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · {infos.nom} · consultation libre
          </div>
          <h1 className="titre">Médicaments autorisés</h1>
          <p className="v-help">
            Les médicaments qui ont une autorisation de mise sur le marché délivrée par l&apos;{infos.nomAgence}, avec son numéro, son titulaire et sa
            validité. Un médicament absent de cette liste n&apos;est pas autorisé.
          </p>
        </div>
        <form method="get" action="/medicaments" className="rech" role="search">
          {filtre !== "courants" ? <input type="hidden" name="etat" value={filtre} /> : null}
          <label className="rech-c">
            <Icone n="recherche" s={18} />
            <span className="sr">Chercher un médicament</span>
            <input type="search" name="q" defaultValue={q} placeholder="Nom, substance, titulaire ou numéro d'AMM" maxLength={80} autoComplete="off" />
          </label>
          <button type="submit" className="v-btn">
            Chercher
          </button>
        </form>
        <div className="chips" aria-label="Filtrer par état de l'autorisation">
          {(Object.keys(FILTRES_REPERTOIRE) as FiltreRepertoire[]).map((f) => (
            <Link key={f} className="chip" href={adresse(q, f)} aria-pressed={f === filtre}>
              {FILTRES_REPERTOIRE[f]}
            </Link>
          ))}
        </div>
        {liste.length ? (
          <div className="tab-w">
            <table className="t">
              <thead>
                <tr>
                  <th>Médicament</th>
                  <th>Substance</th>
                  <th>Titulaire</th>
                  <th>AMM</th>
                  <th>Valable jusqu&apos;au</th>
                  <th>État</th>
                </tr>
              </thead>
              <tbody>
                {liste.map((x) => (
                  <tr key={x.id} className="clic">
                    <td>
                      <Link href={`/medicaments/${x.numero}`} className="t-dos t-lien">
                        <b>{x.produit}</b>
                        {x.forme ? <small>{x.forme}</small> : null}
                      </Link>
                    </td>
                    <td data-l="Substance">{x.substances ?? "—"}</td>
                    <td data-l="Titulaire">{x.titulaire ?? "—"}</td>
                    <td className="nw" data-l="AMM">{x.numero}</td>
                    <td className="nw" data-l="Valable jusqu'au">{x.expire_le ? formatDate(x.expire_le) : "Sans échéance"}</td>
                    <td className="nw" data-l="État">
                      <span className={`v-tag ${TEINTE_ETAT[x.etat]}`}>{LIBELLES_ETAT[x.etat]}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="vide-c">
            <Icone n="produits" s={28} w={2} />
            <b>{q ? "Aucun médicament autorisé ne correspond" : "Aucun médicament dans cette liste"}</b>
            <span className="v-help">
              {q ? (
                <>
                  Vérifiez l&apos;orthographe ou cherchez la substance. Si ce médicament est vendu, <Link href="/signaler">signalez-le</Link>.
                </>
              ) : (
                "Retirez le filtre pour voir les autres médicaments."
              )}
            </span>
          </div>
        )}
        {liste.length >= LIMITE ? <p className="v-help">Seuls les {LIMITE} premiers sont affichés : précisez la recherche.</p> : null}
        <p className="v-help">
          Consulté le {formatDate(jour)}. <Link href="/verifier">Vérifier une décision</Link> · <Link href="/alertes">Alertes produits</Link> · <Link href="/etablissements">Établissements agréés</Link> · <Link href="/essais">Essais cliniques</Link> · <Link href="/textes">Textes publiés</Link> · <Link href="/signaler">Signaler un problème</Link> · <Link href="/declarer">Déclarer un effet indésirable</Link>
        </p>
      </div>
    </main>
  );
}
