import Link from "next/link";
import { Coquille } from "@/composants/coquille";
import { Icone, type NomIcone } from "@/composants/icones";
import { prm, Recherche, type Params } from "@/composants/referentiels/commun";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { LONGUEUR_MIN, rechercher, type TypeResultat } from "@/modules/recherche/recherche";

export const metadata = { title: "Recherche · SIRI" };

const ICONES: Record<TypeResultat, NomIcone> = {
  dossier: "dossiers",
  produit: "produits",
  etablissement: "etab",
  organisation: "equipe",
  compte: "utilisateur",
};
const PAR_GROUPE = 20;

export default async function RecherchePage({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  const q = (prm(await searchParams, "q") ?? "").trim().slice(0, 80);
  const { pays, infos } = await paysCourant();
  const groupes = await rechercher(base(pays), compte, q, aujourdhui(new Date(), infos.fuseau), PAR_GROUPE);
  const court = q.length < LONGUEUR_MIN;

  return (
    <Coquille compte={compte} pays={infos} actif="/recherche" groupe="Recherche" titre={q ? `« ${q} »` : "Recherche"}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">Dossiers, référentiels et comptes que vous pouvez ouvrir</div>
          <h1 className="titre">Recherche</h1>
        </div>
      </div>
      <Recherche chemin="/recherche" q={q} exemple="Numéro de dossier, produit, DCI, AMM, établissement, agent…" />
      {court ? (
        <p className="v-help par-i">
          Tapez au moins deux lettres. Accents et majuscules n&apos;ont pas d&apos;importance : « societe » trouve « SOCIÉTÉ ».
          De n&apos;importe quel écran, Ctrl K (⌘ K sur Mac) ouvre la recherche.
        </p>
      ) : groupes.length ? (
        <div className="rch-g">
          {groupes.map((g) => (
            <section key={g.type} className="v-card par-s">
              <h2 className="cal-h">
                <Icone n={ICONES[g.type]} s={18} /> {g.libelle}
              </h2>
              <ul className="cir-v">
                {g.resultats.map((r) => (
                  <li key={r.href}>
                    <span>
                      <Link href={r.href}>
                        <b>{r.titre}</b>
                      </Link>
                      {r.detail ? <small>{r.detail}</small> : null}
                    </span>
                  </li>
                ))}
              </ul>
              {g.plus ? (
                g.tous ? (
                  <Link className="v-btn ghost sm" href={g.tous}>
                    Voir tous les résultats <Icone n="suite" s={16} />
                  </Link>
                ) : (
                  <p className="v-help">Seuls les {PAR_GROUPE} premiers sont affichés : précisez la recherche.</p>
                )
              ) : null}
            </section>
          ))}
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="recherche" s={28} w={2} />
          <b>Rien trouvé pour « {q} »</b>
          <span className="v-help">Essayez une partie du nom, le numéro d&apos;AMM, la DCI ou le numéro du dossier.</span>
        </div>
      )}
    </Coquille>
  );
}
