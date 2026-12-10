import Link from "next/link";
import { notFound } from "next/navigation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { LIBELLES_EVENEMENT_ESSAI, LIBELLES_STATUT_ESSAI, numeroEssai, TONS_STATUT_ESSAI } from "@/modules/demarches/essais-regles";
import { essaiPublic } from "@/modules/demarches/registres";

// Fiche publique d'un essai, à son adresse citable (/essais/BJ-EC-2026-0001) :
// ce que publient les vues essais_publics et evenements_essais_publics.

export const metadata = { title: "Essai clinique · SIRI" };

export default async function Essai({ params }: { params: Promise<{ numero: string }> }) {
  const { pays, infos } = await paysCourant();
  const numero = numeroEssai(decodeURIComponent((await params).numero));
  if (!numero) notFound();
  const jour = aujourdhui(new Date(), infos.fuseau);
  const x = await essaiPublic(base(pays), numero);
  if (!x) notFound();
  return (
    <main className="connexion verif pub-rep">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · {infos.nom} · essai clinique
          </div>
          <div className="chips" style={{ marginBottom: 6 }}>
            <span className={`v-tag ${TONS_STATUT_ESSAI[x.statut]}`}>{LIBELLES_STATUT_ESSAI[x.statut]}</span>
            {x.urgence ? <span className="v-tag t-reserve">Autorisation en urgence</span> : null}
          </div>
          <h1 className="titre">{x.titre}</h1>
          {x.titreScientifique !== x.titre ? <p className="v-help">{x.titreScientifique}</p> : null}
        </div>
        <dl className="verif-d">
          <dt>Numéro</dt>
          <dd>
            <span className="verif-c">{x.numero}</span>
          </dd>
          <dt>Promoteur</dt>
          <dd>{x.promoteur}</dd>
          <dt>Phase</dt>
          <dd>Phase {x.phase}</dd>
          <dt>Produit étudié</dt>
          <dd>{x.produit}</dd>
          {x.pathologie ? (
            <>
              <dt>Maladie</dt>
              <dd>{x.pathologie}</dd>
            </>
          ) : null}
          <dt>Participants prévus</dt>
          <dd>{x.participants.toLocaleString("fr-FR")}</dd>
          <dt>Sites</dt>
          <dd style={{ whiteSpace: "pre-line" }}>{x.sites}</dd>
          <dt>Autorisé le</dt>
          <dd>{formatDate(x.autoriseLe)}</dd>
          {x.finPrevue ? (
            <>
              <dt>{x.urgence ? "Autorisation valable jusqu'au" : "Fin prévue"}</dt>
              <dd>{formatDate(x.finPrevue)}</dd>
            </>
          ) : null}
          {x.termineLe ? (
            <>
              <dt>Terminé le</dt>
              <dd>{formatDate(x.termineLe)}</dd>
            </>
          ) : null}
        </dl>
        {x.resultats ? (
          <section>
            <h2 className="cal-h">Résultats</h2>
            <p style={{ whiteSpace: "pre-line" }}>{x.resultats}</p>
          </section>
        ) : null}
        <section>
          <h2 className="cal-h">Histoire de l&apos;essai</h2>
          <ul className="hm-v">
            {x.evenements.map((v, i) => (
              <li key={i}>
                <b>{formatDate(v.le)}</b>
                <span>{LIBELLES_EVENEMENT_ESSAI[v.nature]}</span>
              </li>
            ))}
          </ul>
        </section>
        <p className="v-help">
          Vous participez à cet essai et ressentez un effet inattendu : parlez-en à l&apos;équipe de l&apos;essai, et{" "}
          <Link href="/declarer">déclarez-le</Link>.
        </p>
        <p className="v-help">
          Consulté le {formatDate(jour)}. <Link href="/essais">Tous les essais</Link>
        </p>
      </div>
    </main>
  );
}
