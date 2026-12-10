import Link from "next/link";
import { notFound } from "next/navigation";
import { ComparaisonEmpreinte } from "@/composants/verification";
import { Icone } from "@/composants/icones";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { verifierDocument } from "@/modules/documents/documents";
import { normaliserCode } from "@/modules/documents/gabarit";
import { medicamentDuCode } from "@/modules/homologation/repertoire";
import { verifierDecisionImport, type VerificationImport } from "@/modules/inspection/importations";
import { LIBELLES_DECISION_IMPORT } from "@/modules/inspection/importations-regles";
import { LIBELLES_ETAT, TEINTE_ETAT } from "@/modules/referentiels/referentiels";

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
  // Pas de document : le code peut être celui d'une décision de contrôle à l'importation (la douane le vérifie avant l'enlèvement).
  const imp = v ? null : await verifierDecisionImport(base(pays), code);
  if (imp) return <DecisionImport imp={imp} code={code} agence={infos.agence} nomAgence={infos.nomAgence} nom={infos.nom} fuseau={infos.fuseau} />;
  // Une décision de l'homologation : l'autorisation qu'elle fonde ou modifie, telle que le répertoire public la montre aujourd'hui.
  const jour = aujourdhui(new Date(), infos.fuseau);
  const amm = v && v.etat !== "en_preparation" ? await medicamentDuCode(base(pays), code, jour) : null;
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
        {amm ? (
          <section className="verif-etat" aria-label="État de l'autorisation aujourd'hui">
            <div className="v-kicker">État de l&apos;autorisation aujourd&apos;hui</div>
            <p>
              <span className={`v-tag ${TEINTE_ETAT[amm.etat]}`}>{LIBELLES_ETAT[amm.etat]}</span>{" "}
              <Link href={`/medicaments/${amm.numero}`}>
                {amm.produit} · {amm.numero}
              </Link>
              {amm.etat === "valide" && amm.expire_le ? `, valable jusqu'au ${formatDate(amm.expire_le)}` : ""}
              {amm.etat === "suspendue" && amm.suspension_fin ? `, suspendue jusqu'au ${formatDate(amm.suspension_fin)}` : ""}
              {amm.etat === "expiree" && amm.expire_le ? `, échue le ${formatDate(amm.expire_le)}` : ""}.
            </p>
            {amm.etat !== "valide" ? (
              <p className="v-help">La décision est authentique, mais l&apos;autorisation n&apos;est plus en vigueur : le médicament ne doit pas être dispensé.</p>
            ) : null}
          </section>
        ) : null}
        <p className="v-help">
          Consulté le {formatDate(jour)}. <Link href="/verifier">Vérifier un autre document</Link>
        </p>
      </div>
    </main>
  );
}

/** Une décision de contrôle à l'importation : l'issue, les lots consignés, rien des constats ni des personnes. */
function DecisionImport({ imp, code, agence, nomAgence, nom, fuseau }: { imp: VerificationImport; code: string; agence: string; nomAgence: string; nom: string; fuseau: string }) {
  const tout = imp.decision === "mainlevee";
  return (
    <main className="connexion verif">
      <div className="v-card">
        <div>
          <div className="v-kicker">
            {agence} · {nom} · vérification d&apos;une décision
          </div>
          <h1 className="titre">Contrôle à l&apos;importation {imp.numero}</h1>
        </div>
        <div className={`verif-r ${imp.decision === "refoulement" ? "ko" : "ok"}`} role="status">
          <Icone n={imp.decision === "refoulement" ? "croix" : "check"} s={22} w={2} />
          <div>
            <b>{LIBELLES_DECISION_IMPORT[imp.decision]}.</b>
            <p>
              {tout
                ? `Décision authentique : les ${imp.lots} lots déclarés peuvent être enlevés.`
                : imp.decision === "consignation"
                  ? `Décision authentique : les lots ci-dessous restent consignés ; les ${imp.lots - imp.consignes.length} autres lots déclarés peuvent être enlevés.`
                  : "Décision authentique : l'envoi ne peut pas être enlevé ; il doit être réexporté."}
            </p>
          </div>
        </div>
        <dl className="verif-d">
          <dt>Importateur</dt>
          <dd>{imp.importateur}</dd>
          <dt>Décision du</dt>
          <dd>{formatHorodatage(imp.decideLe, fuseau)}</dd>
          <dt>Émetteur</dt>
          <dd>{nomAgence}</dd>
          <dt>Code</dt>
          <dd className="verif-c">{code}</dd>
          {imp.consignes.length ? (
            <>
              <dt>Lots consignés</dt>
              <dd>
                {imp.consignes.map((l) => (
                  <div key={`${l.produit}-${l.lot}`}>
                    {l.produit} · lot {l.lot}
                  </div>
                ))}
              </dd>
            </>
          ) : null}
        </dl>
        <p className="v-help">
          Consulté le {formatDate(aujourdhui(new Date(), fuseau))}. <Link href="/verifier">Vérifier un autre code</Link>
        </p>
      </div>
    </main>
  );
}
