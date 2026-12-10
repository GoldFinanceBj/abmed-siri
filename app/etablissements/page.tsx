import Link from "next/link";
import { Icone } from "@/composants/icones";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { chercherEtablissements, departementsPublics } from "@/modules/referentiels/etablissements-publics";

// Page publique « Établissements agréés » (REF-03, GBT-SR03.02, ACC-15) :
// sans compte, lue dans la seule vue etablissements_publics. Un
// établissement absent de la liste n'a pas d'autorisation en vigueur.

export const metadata = { title: "Établissements agréés · SIRI" };

const LIMITE = 300;
const LIBELLES = { licence: "Licence", agrement: "Agrément" } as const;
const adresse = (q: string | undefined, dep: string | undefined) => {
  const p = new URLSearchParams();
  if (q) p.set("q", q);
  if (dep) p.set("departement", dep);
  const s = p.toString();
  return s ? `/etablissements?${s}` : "/etablissements";
};

export default async function Etablissements({ searchParams }: { searchParams: Promise<{ q?: string; departement?: string }> }) {
  const { pays, infos } = await paysCourant();
  const { q: brut, departement: d } = await searchParams;
  const q = brut?.trim().slice(0, 80) || undefined;
  const jour = aujourdhui(new Date(), infos.fuseau);
  const sql = base(pays);
  const departements = await departementsPublics(sql, jour);
  const departement = d && departements.includes(d) ? d : undefined;
  const liste = await chercherEtablissements(sql, { q, departement, jour, limite: LIMITE });
  return (
    <main className="connexion verif pub-rep">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · {infos.nom} · consultation libre
          </div>
          <h1 className="titre">Établissements agréés</h1>
          <p className="v-help">
            Les officines, grossistes, fabricants et laboratoires qui ont une licence ou un agrément en vigueur délivré par l&apos;{infos.nomAgence}. Un
            établissement absent de cette liste n&apos;est pas autorisé.
          </p>
        </div>
        <form method="get" action="/etablissements" className="rech" role="search">
          {departement ? <input type="hidden" name="departement" value={departement} /> : null}
          <label className="rech-c">
            <Icone n="recherche" s={18} />
            <span className="sr">Chercher un établissement</span>
            <input type="search" name="q" defaultValue={q} placeholder="Nom, commune, type ou numéro d'autorisation" maxLength={80} autoComplete="off" />
          </label>
          <button type="submit" className="v-btn">
            Chercher
          </button>
        </form>
        {departements.length > 1 ? (
          <div className="chips" aria-label="Filtrer par département">
            <Link className="chip" href={adresse(q, undefined)} aria-pressed={!departement}>
              Tous les départements
            </Link>
            {departements.map((x) => (
              <Link key={x} className="chip" href={adresse(q, x)} aria-pressed={x === departement}>
                {x}
              </Link>
            ))}
          </div>
        ) : null}
        {liste.length ? (
          <div className="tab-w">
            <table className="t">
              <thead>
                <tr>
                  <th>Établissement</th>
                  <th>Type</th>
                  <th>Commune</th>
                  <th>Autorisation</th>
                  <th>Valable jusqu&apos;au</th>
                </tr>
              </thead>
              <tbody>
                {liste.map((x) => (
                  <tr key={x.id}>
                    <td>
                      <b>{x.nom}</b>
                      {x.adresse ? <small className="v-help"> · {x.adresse}</small> : null}
                    </td>
                    <td data-l="Type">{x.type}</td>
                    <td data-l="Commune">{[x.commune, x.departement].filter(Boolean).join(", ") || "—"}</td>
                    <td className="nw" data-l="Autorisation">
                      {LIBELLES[x.autorisation]} {x.numero}
                    </td>
                    <td className="nw" data-l="Valable jusqu'au">
                      <span className="v-tag t-fait">{x.expire_le ? formatDate(x.expire_le) : "Sans échéance"}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="vide-c">
            <Icone n="etab" s={28} w={2} />
            <b>{q || departement ? "Aucun établissement agréé ne correspond" : "Aucun établissement agréé pour l'instant"}</b>
            <span className="v-help">
              {q || departement ? (
                <>
                  Vérifiez l&apos;orthographe ou retirez le filtre. Si un établissement exerce sans autorisation, <Link href="/signaler">signalez-le</Link>.
                </>
              ) : (
                "La liste se remplit à mesure que les licences et agréments sont enregistrés dans SIRI."
              )}
            </span>
          </div>
        )}
        {liste.length >= LIMITE ? <p className="v-help">Seuls les {LIMITE} premiers sont affichés : précisez la recherche.</p> : null}
        <p className="v-help">
          Consulté le {formatDate(jour)}. <Link href="/medicaments">Médicaments autorisés</Link> · <Link href="/alertes">Alertes produits</Link> ·{" "}
          <Link href="/essais">Essais cliniques</Link> · <Link href="/textes">Textes publiés</Link> · <Link href="/signaler">Signaler un problème</Link> ·{" "}
          <Link href="/verifier">Vérifier une décision</Link>
        </p>
      </div>
    </main>
  );
}
