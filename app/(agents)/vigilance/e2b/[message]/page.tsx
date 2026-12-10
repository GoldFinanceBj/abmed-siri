import Link from "next/link";
import { notFound } from "next/navigation";
import { preparerEnvoiAction } from "@/app/actions/vigilance-e2b";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { EnvoiE2B } from "@/composants/vigilance/envoi-e2b";
import { ImportE2B } from "@/composants/vigilance/import-e2b";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { formatHorodatage, formatTaille, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { lienCas } from "@/modules/vigilance/cas";
import { ficheMessage, LIBELLES_RESULTAT, type FicheMessage, type RapportDuMessage } from "@/modules/vigilance/e2b";
import { etatMessage, LIBELLES_ACCUSE_LOT, slugMessage } from "@/modules/vigilance/e2b-regles";

// Fiche d'un message E2B(R3) : le fichier tel qu'écrit ou reçu (nom,
// empreinte SHA-256, téléchargement), son accusé de réception, et chaque
// rapport — le cas qu'il porte, ce qu'il en est advenu, le motif d'un refus,
// ce que le cas ne pouvait pas porter. Un envoi sans accusé attend celui de
// VigiFlow ; un rapport refusé se corrige puis repart dans un nouveau lot.

export const metadata = { title: "Message E2B · SIRI" };

const FAITS: Record<string, string> = {
  prepare: "Lot écrit et inscrit au journal. Téléchargez-le, déposez-le dans VigiFlow, puis importez ici l'accusé que VigiFlow rend.",
  importe: "Lot importé et inscrit au journal : chaque rapport est repris ci-dessous. Téléchargez l'accusé de SIRI et renvoyez-le à l'expéditeur.",
  accuse: "Accusé de VigiFlow importé et inscrit au journal : chaque rapport porte son résultat ; l'évaluateur d'un cas refusé est prévenu.",
};

function Rapport({ r, envoi }: { r: RapportDuMessage; envoi: boolean }) {
  const refus = r.resultat === "refuse" || r.accuse === "CR";
  const motif = r.erreur ?? r.accuseErreur;
  return (
    <li className={refus ? "refus" : r.accuse === "CA" ? "ok" : ""}>
      <div className="e2b-rh">
        <span>
          {r.cas ? (
            <Link href={lienCas(r.cas)}>
              <b>{r.cas}</b>
            </Link>
          ) : (
            <b>Rapport {r.rang}</b>
          )}
          {r.version ? <span className="v-help"> · version {r.version}</span> : null}
        </span>
        <span className="chips">
          {!envoi ? <span className={`v-tag ${r.resultat === "refuse" ? "t-alerte" : r.resultat === "cree" ? "t-cours" : "t-neutre"}`}>{LIBELLES_RESULTAT[r.resultat]}</span> : null}
          {r.accuse ? (
            <span className={`v-tag ${r.accuse === "CA" ? "t-fait" : "t-alerte"}`}>{r.accuse === "CA" ? "CA · accepté" : "CR · refusé"}</span>
          ) : envoi ? (
            <span className="v-tag t-warn">Accusé attendu</span>
          ) : null}
        </span>
      </div>
      {r.produit || r.effet ? <div>{[r.produit, r.effet].filter(Boolean).join(" · ")}</div> : null}
      <div className="v-help hash">
        {[r.message && `N.2.r.1 ${r.message}`, r.identifiant && `C.1.1 ${r.identifiant}`, r.mondial && r.mondial !== r.identifiant && `C.1.8.1 ${r.mondial}`]
          .filter(Boolean)
          .join(" · ")}
      </div>
      {motif ? (
        <div className="e2b-err">
          {envoi ? "Motif du rejet" : "Refusé"} : {motif}
        </div>
      ) : null}
      {r.remarques.length ? (
        <>
          <div className="v-kicker">Ce que le cas ne porte pas (reste dans le fichier)</div>
          <ul className="e2b-rem">
            {r.remarques.map((x, k) => (
              <li key={k}>{x}</li>
            ))}
          </ul>
        </>
      ) : null}
      {r.codage.some((c) => c.terme || c.code) ? (
        <div className="v-help">
          Codage reçu (repère pour l&apos;évaluation) :{" "}
          {r.codage
            .map((c, k) => `effet ${k + 1} : ${c.terme ?? "—"}${c.code ? ` (${c.code})` : ""}`)
            .join(" ; ")}
        </div>
      ) : null}
      {r.commentaire ? (
        <div>
          <div className="v-kicker">Commentaire de l&apos;expéditeur (H.4)</div>
          <div className="vig-motif">{r.commentaire}</div>
        </div>
      ) : null}
    </li>
  );
}

export default async function MessageE2B({ params, searchParams }: { params: Promise<{ message: string }>; searchParams: Promise<{ fait?: string }> }) {
  const compte = await exigerCompte("agents");
  const { pays, infos } = await paysCourant();
  let f: FicheMessage;
  try {
    f = await ficheMessage(base(pays), compte, (await params).message);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const fait = (await searchParams).fait;
  const quand = (d: Date) => formatHorodatage(d, infos.fuseau);
  const envoi = f.sens === "envoi";
  const etat = etatMessage({ sens: f.sens, accuse: f.accuse?.code ?? null });
  const fichier = `/api/vigilance/e2b/${slugMessage(f.numero)}`;
  const refuses = f.rapports.filter((r) => r.resultat === "refuse" || r.accuse === "CR").length;
  const evalues = new Map(f.droits.renvoyer.map((r) => [r.numero, r.evalueLe]));
  const renvoi = f.rapports.filter((r) => r.cas && evalues.has(r.cas));
  const titre = envoi
    ? f.rapports.length === 1 && f.rapports[0]!.cas
      ? `${f.rapports[0]!.cas} vers VigiFlow`
      : `Lot de ${f.rapports.length} cas vers VigiFlow`
    : `Lot reçu de ${f.expediteur ?? "un expéditeur inconnu"}`;

  return (
    <Coquille compte={compte} pays={infos} actif="/vigilance/e2b" groupe="Vigilance" titre={f.numero}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/vigilance/e2b">Échanges E2B</Link> · {f.numero} · {envoi ? "Envoi" : "Réception"}
          </div>
          <h1 className="titre">{titre}</h1>
          <p className="v-help">
            {envoi ? "Écrit" : "Importé"} le {quand(f.creeLe)} par {f.par} · {pluriel(f.rapports.length, "rapport", "rapports")}
            {refuses ? ` · ${pluriel(refuses, "refusé", "refusés")}` : ""}
          </p>
        </div>
        <div className="mis-etat">
          <span className={`v-tag ${etat.tag}`}>{etat.libelle}</span>
        </div>
      </div>
      {fait && FAITS[fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[fait]}
        </p>
      ) : null}

      <div className="mis-g">
        <section className="v-card par-s">
          <h2 className="cal-h">Fichier</h2>
          <dl className="defs">
            <dt>Fichier</dt>
            <dd>
              <span className="hash">{f.nomFichier}</span>
              <div className="v-help">{formatTaille(f.taille)} · ICH E2B(R3), HL7 v3</div>
            </dd>
            <dt>SHA-256</dt>
            <dd>
              <span className="hash">{f.sha256}</span>
            </dd>
            <dt>Lot (N.1.2)</dt>
            <dd className="hash">{f.lot}</dd>
            <dt>Expéditeur</dt>
            <dd>{f.expediteur ?? <span className="v-help">non indiqué</span>}</dd>
            <dt>Destinataire</dt>
            <dd>{f.destinataire ?? <span className="v-help">non indiqué</span>}</dd>
          </dl>
          {f.droits.telecharger ? (
            <div className="e2b-dl">
              <a className="v-btn sm" href={`${fichier}?f=lot`} download>
                <Icone n="telecharger" s={15} /> {envoi ? "Télécharger le lot à déposer" : "Télécharger le fichier reçu"}
              </a>
            </div>
          ) : (
            <p className="v-help">Le fichier se télécharge par qui échange avec VigiFlow (droit « Échanges E2B »).</p>
          )}
        </section>

        <section className="v-card par-s">
          <h2 className="cal-h">Accusé de réception</h2>
          {f.accuse ? (
            <>
              <dl className="defs">
                <dt>Code</dt>
                <dd>
                  <b>{f.accuse.code}</b> · {LIBELLES_ACCUSE_LOT[f.accuse.code]}
                  {f.accuse.detail ? <div className="vig-motif">{f.accuse.detail}</div> : null}
                </dd>
                <dt>{envoi ? "Reçu de VigiFlow" : "Émis par SIRI"}</dt>
                <dd>
                  {quand(f.accuse.le)}
                  {f.accuse.par ? <div className="v-help">{envoi ? `importé par ${f.accuse.par}` : `à l'import, par ${f.accuse.par}`}</div> : null}
                </dd>
                <dt>Identifiant</dt>
                <dd className="hash">{f.accuse.lot ?? "—"}</dd>
                <dt>SHA-256</dt>
                <dd>
                  <span className="hash">{f.accuse.sha256}</span>
                </dd>
              </dl>
              {f.droits.telecharger ? (
                <div className="e2b-dl">
                  <a className="v-btn ghost sm" href={`${fichier}?f=accuse`} download>
                    <Icone n="telecharger" s={15} /> {envoi ? "Télécharger l'accusé reçu" : "Télécharger l'accusé à renvoyer"}
                  </a>
                </div>
              ) : null}
              {!envoi ? <p className="v-help">Renvoyez cet accusé à l&apos;expéditeur : il dit, rapport par rapport, ce que l&apos;agence a accepté.</p> : null}
            </>
          ) : f.droits.importerAccuse ? (
            <>
              <p className="v-help">
                Déposez le lot dans VigiFlow, puis importez ici l&apos;accusé de réception (fichier MCCI_IN200101UV01) que VigiFlow rend.
              </p>
              <ImportE2B />
            </>
          ) : (
            <p className="v-help">Accusé de VigiFlow attendu.</p>
          )}
        </section>
      </div>

      {renvoi.length ? (
        <section className="v-card boite dec sgn-s">
          <div className="v-kicker">VigiFlow a refusé {pluriel(renvoi.length, "rapport", "rapports")}</div>
          <b className="dec-v">Corriger et renvoyer</b>
          <p className="v-help">
            Lisez le motif du rejet ; si l&apos;évaluation est en cause (terme, code MedDRA), corrigez-la depuis la fiche du cas. Puis préparez un nouveau lot :
            le rapport garde son identifiant, le lot en reçoit un nouveau.
          </p>
          <EnvoiE2B
            action={preparerEnvoiAction}
            lignes={renvoi.map((r) => ({
              numero: r.cas!,
              lien: lienCas(r.cas!),
              produit: r.produit,
              effet: r.effet,
              version: r.version ?? 1,
              evalue: evalues.get(r.cas!) ? quand(evalues.get(r.cas!)!) : null,
              precedent: r.accuseErreur,
              blocages: [],
            }))}
          />
        </section>
      ) : null}

      <section className="sec">
        <div className="sec-h">
          <h2>{envoi ? "Cas transmis" : "Rapports reçus"}</h2>
        </div>
        <ul className="e2b-r">
          {f.rapports.map((r) => (
            <Rapport key={r.rang} r={r} envoi={envoi} />
          ))}
        </ul>
      </section>
    </Coquille>
  );
}
