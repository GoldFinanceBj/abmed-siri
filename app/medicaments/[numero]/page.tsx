import Link from "next/link";
import { notFound } from "next/navigation";
import { Icone } from "@/composants/icones";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { medicamentPublic, type MedicamentPublic } from "@/modules/homologation/repertoire";
import { LIBELLES_ETAT, TEINTE_ETAT } from "@/modules/referentiels/referentiels";

// Fiche publique d'un médicament autorisé, à son adresse citable
// (/medicaments/AMM-BJ-2023-0412) : ce que la vue repertoire_public publie,
// et ce que l'état de l'autorisation signifie pour qui veut le dispenser.

export const metadata = { title: "Médicament autorisé · SIRI" };

function Etat({ m, agence }: { m: MedicamentPublic; agence: string }) {
  if (m.etat === "valide") {
    return (
      <div className="verif-r ok" role="status">
        <Icone n="check" s={22} w={2} />
        <div>
          <b>Autorisé{m.expire_le ? ` jusqu'au ${formatDate(m.expire_le)}` : ""}.</b>
          <p>Ce médicament peut être importé, distribué et dispensé dans les conditions de son autorisation.</p>
        </div>
      </div>
    );
  }
  if (m.etat === "suspendue") {
    return (
      <div className="verif-r cours" role="status">
        <Icone n="horloge" s={22} w={2} />
        <div>
          <b>Autorisation suspendue{m.suspension_fin ? ` jusqu'au ${formatDate(m.suspension_fin)}` : ""}.</b>
          <p>Ce médicament ne doit pas être distribué ni dispensé pendant la suspension. Renseignez-vous auprès de l&apos;{agence}.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="verif-r ko" role="status">
      <Icone n="croix" s={22} w={2} />
      <div>
        <b>{m.etat === "retiree" ? "Autorisation retirée." : `Autorisation expirée${m.expire_le ? ` le ${formatDate(m.expire_le)}` : ""}.`}</b>
        <p>Ce médicament n&apos;est plus autorisé : il ne doit être ni distribué ni dispensé. S&apos;il est encore vendu, signalez-le.</p>
      </div>
    </div>
  );
}

export default async function Medicament({ params }: { params: Promise<{ numero: string }> }) {
  const { pays, infos } = await paysCourant();
  const numero = decodeURIComponent((await params).numero).toUpperCase();
  const jour = aujourdhui(new Date(), infos.fuseau);
  const m = await medicamentPublic(base(pays), numero, jour);
  if (!m) notFound();
  return (
    <main className="connexion verif pub-rep">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · {infos.nom} · médicament autorisé
          </div>
          <div className="chips" style={{ marginBottom: 6 }}>
            <span className={`v-tag ${TEINTE_ETAT[m.etat]}`}>{LIBELLES_ETAT[m.etat]}</span>
          </div>
          <h1 className="titre">{m.produit}</h1>
          <p className="v-help">{[m.forme, m.substances].filter(Boolean).join(" · ") || "Composition non publiée"}</p>
        </div>
        <Etat m={m} agence={infos.agence} />
        <dl className="verif-d">
          <dt>Titulaire</dt>
          <dd>
            {m.titulaire ?? "—"}
            {m.titulaire_pays ? ` (${m.titulaire_pays})` : ""}
          </dd>
          <dt>Autorisation</dt>
          <dd>
            <span className="verif-c">{m.numero}</span>
            <br />
            <small className="v-help">{m.libelle}</small>
          </dd>
          <dt>Délivrée le</dt>
          <dd>{formatDate(m.delivree_le)}</dd>
          <dt>Valable jusqu&apos;au</dt>
          <dd>{m.expire_le ? formatDate(m.expire_le) : "Sans échéance"}</dd>
          {m.voie ? (
            <>
              <dt>Voie</dt>
              <dd>{m.voie}</dd>
            </>
          ) : null}
          {m.code_atc ? (
            <>
              <dt>Code ATC</dt>
              <dd>{m.code_atc}</dd>
            </>
          ) : null}
          <dt>Au répertoire depuis</dt>
          <dd>{formatDate(m.publiee_le)}</dd>
        </dl>
        <p className="v-help">
          La décision d&apos;autorisation porte un code de vérification : <Link href="/verifier">vérifiez-la</Link>. Médicament suspect, falsifié ou vendu
          hors d&apos;une pharmacie : <Link href="/signaler">signalez-le</Link>. Un effet indésirable après sa prise :{" "}
          <Link href="/declarer">déclarez-le</Link>.
        </p>
        <p className="v-help">
          Consulté le {formatDate(jour)}. <Link href="/medicaments">Tous les médicaments autorisés</Link>
        </p>
      </div>
    </main>
  );
}
