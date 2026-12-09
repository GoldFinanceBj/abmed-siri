import Link from "next/link";
import { notFound } from "next/navigation";
import { ComparaisonEmpreinte } from "@/composants/verification";
import { Icone } from "@/composants/icones";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { verifierDocument } from "@/modules/documents/documents";
import { normaliserCode } from "@/modules/documents/gabarit";

// Résultat public d'une vérification : ce que le document porte lui-même
// (numéro, titre, date), son état (valable ou annulé) et son empreinte, pour
// comparer un fichier reçu. Rien sur le dossier ni sur les personnes.

export const metadata = { title: "Vérification d'un document · SIRI" };

export default async function Resultat({ params }: { params: Promise<{ code: string }> }) {
  const { pays, infos } = await paysCourant();
  const saisi = decodeURIComponent((await params).code);
  const code = normaliserCode(saisi);
  if (!code) notFound();
  const v = await verifierDocument(base(pays), code);
  return (
    <main className="connexion verif">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {infos.agence} · {infos.nom} · vérification d&apos;un document
          </div>
          <h1 className="titre">{v ? v.titre : "Document inconnu"}</h1>
        </div>
        {!v ? (
          <div className="verif-r ko" role="status">
            <Icone n="alerte" s={22} w={2} />
            <div>
              <b>Aucun document ne correspond au code {code}.</b>
              <p>
                Vérifiez la saisie. Si le code est exact, ce document n&apos;a pas été émis par l&apos;{infos.agence} dans SIRI : ne vous y fiez pas et
                contactez l&apos;agence.
              </p>
            </div>
          </div>
        ) : v.etat === "annule" ? (
          <div className="verif-r ko" role="status">
            <Icone n="croix" s={22} w={2} />
            <div>
              <b>Document annulé{v.annuleLe ? ` le ${formatHorodatage(v.annuleLe, infos.fuseau)}` : ""}.</b>
              <p>Il a bien été émis par l&apos;{infos.agence}, mais il n&apos;est plus en vigueur. Demandez le document qui le remplace.</p>
            </div>
          </div>
        ) : v.etat === "en_preparation" ? (
          <div className="verif-r cours" role="status">
            <Icone n="horloge" s={22} w={2} />
            <div>
              <b>Document en cours d&apos;émission.</b>
              <p>Il vient d&apos;être demandé et sera disponible dans quelques instants : rechargez la page.</p>
            </div>
          </div>
        ) : (
          <div className="verif-r ok" role="status">
            <Icone n="check" s={22} w={2} />
            <div>
              <b>Document authentique et en vigueur.</b>
              <p>Il a été émis par l&apos;{infos.nomAgence} et n&apos;a pas été annulé à ce jour.</p>
            </div>
          </div>
        )}
        {v ? (
          <dl className="verif-d">
            <dt>Numéro</dt>
            <dd>{v.numero}</dd>
            <dt>Date d&apos;émission</dt>
            <dd>{v.date || "—"}</dd>
            <dt>Émetteur</dt>
            <dd>{infos.nomAgence}</dd>
            <dt>Code</dt>
            <dd className="verif-c">{code}</dd>
            {v.sha256 ? (
              <>
                <dt>Empreinte SHA-256</dt>
                <dd className="verif-h">{v.sha256}</dd>
              </>
            ) : null}
          </dl>
        ) : null}
        {v?.sha256 ? <ComparaisonEmpreinte attendue={v.sha256} /> : null}
        <p className="v-help">
          Consulté le {formatDate(aujourdhui(new Date(), infos.fuseau))}. <Link href="/verifier">Vérifier un autre document</Link>
        </p>
      </div>
    </main>
  );
}
