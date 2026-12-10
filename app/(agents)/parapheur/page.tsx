import Link from "next/link";
import type { CSSProperties } from "react";
import { notFound } from "next/navigation";
import { signerDecisionAction } from "@/app/actions/decisions";
import { signerActeParapheurAction } from "@/app/actions/homologation-actes";
import { signerOrdreMissionAction } from "@/app/actions/ordre-mission";
import { attesterSignatureAction } from "@/app/actions/suites";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { Geste } from "@/composants/inspection/suites";
import { exigerCompte, peutSignerActeHomologation, peutSignerCourrierInspection, peutSignerDecisionInspection, peutSignerOrdreMission } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, formatHorodatage, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { parapheur, type PieceParapheur } from "@/modules/inspection/parapheur";

// Parapheur du directeur général (maquette : E.parapheur) : une carte par
// pièce à signer (inspection, actes de l'homologation), le PDF à lire, le
// geste « j'ai signé » (signature manuscrite en V1). Le programme annuel se
// signe sur son écran ; un acte se renvoie au rédacteur depuis son dossier.

export const metadata = { title: "Parapheur · SIRI" };

const FAITS: Record<string, string> = {
  signee: "Signature inscrite au journal : la pièce suit son cours (notification, envoi).",
  ordre_signe: "Ordre de mission signé, inscrit au journal : l'équipe d'inspection est avisée.",
  acte_signe: "Acte signé, inscrit au journal : il a pris effet ; l'agence le notifie au titulaire et le publie.",
};
const ETATS_DOCUMENT: Record<string, string> = { en_preparation: "PDF en préparation", pret: "PDF prêt", echec: "échec de production du PDF", annule: "annulé" };

export default async function Parapheur({ searchParams }: { searchParams: Promise<{ fait?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutSignerCourrierInspection(compte) && !peutSignerDecisionInspection(compte) && !peutSignerOrdreMission(compte) && !peutSignerActeHomologation(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const jour = aujourdhui(new Date(), infos.fuseau);
  const pieces = await parapheur(base(pays), compte, jour);
  const attente = pieces.filter((x) => !x.signee).length;
  const { fait } = await searchParams;

  return (
    <Coquille compte={compte} pays={infos} actif="/parapheur" groupe="Mon travail" titre="Parapheur">
      <div className="ent-p">
        <div>
          <div className="v-kicker">{attente ? `${pluriel(attente, "pièce attend", "pièces attendent")} votre signature` : "Rien n'attend votre signature"}</div>
          <h1 className="titre">Parapheur</h1>
          <p className="v-help">Lisez le PDF, signez-le à la main, puis inscrivez la signature : elle est datée et inscrite au journal à votre nom. Les pièces signées ces 30 derniers jours restent visibles.</p>
        </div>
      </div>
      {fait && FAITS[fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[fait]}
        </p>
      ) : null}
      {pieces.length ? (
        <div className="cartes">
          {pieces.map((x, i) => (
            <Carte key={`${x.genre}-${x.id}`} x={x} i={i} jour={jour} fuseau={infos.fuseau} />
          ))}
        </div>
      ) : (
        <div className="v-card boite vide-c">
          <Icone n="signature" s={22} />
          <div>
            <b>Parapheur vide</b>
            <div className="v-help">Les ordres de mission, lettres, certificats et décisions de l&apos;inspection, et les actes de l&apos;homologation, arrivent ici dès qu&apos;ils sont préparés.</div>
          </div>
        </div>
      )}
    </Coquille>
  );
}

function Pdf({ d, libelle }: { d: { id: string; numero: string; etat: string }; libelle?: string }) {
  return d.etat === "pret" ? (
    <a href={`/api/documents/${d.id}`} target="_blank" rel="noreferrer">
      {libelle ?? d.numero}
    </a>
  ) : (
    <span>
      {d.numero} · {ETATS_DOCUMENT[d.etat] ?? d.etat}
    </span>
  );
}

function Carte({ x, i, jour, fuseau }: { x: PieceParapheur; i: number; jour: string; fuseau: string }) {
  const prepare = formatHorodatage(x.prepareLe, fuseau).slice(0, 10);
  const geste =
    x.genre === "ordre"
      ? signerOrdreMissionAction
      : x.genre === "courrier"
        ? attesterSignatureAction
        : x.genre === "decision"
          ? signerDecisionAction
          : x.genre === "acte"
            ? signerActeParapheurAction
            : null;
  return (
    <article className={`tc sig${x.signee ? " fait" : " warn"}`} style={{ "--i": Math.min(i, 12) } as CSSProperties}>
      <div className="tc-h">
        <span className="tc-id">{x.document?.numero ?? x.reference}</span>
        <span className={`v-tag ${x.signee ? "t-fait" : "t-warn"}`}>{x.signee ? `Signé le ${formatDate(x.signee.le)}` : "À signer"}</span>
      </div>
      <div className="tc-o">{x.titre}</div>
      <div className="tc-d">
        <Icone n={x.genre === "programme" ? "seance" : x.genre === "ordre" ? "camion" : x.genre === "acte" ? "dossiers" : "etab"} s={14} />
        <span style={{ flex: "1 1 16ch", minWidth: 0 }}>
          {x.objet} · {x.genre === "programme" ? `année ${x.reference}` : x.reference}
        </span>
      </div>
      {x.document ? (
        <div className="tc-d">
          <Icone n="fichier" s={14} />
          <Pdf d={x.document} libelle={`Lire le PDF (${x.document.numero})`} />
          {x.jointe ? (
            <>
              <span>· rapport joint :</span>
              <Pdf d={x.jointe} />
            </>
          ) : null}
        </div>
      ) : null}
      {!x.signee && geste ? (
        <Geste
          action={geste}
          cache={x.cache}
          resume="J'ai signé cette pièce…"
          aide="Signature manuscrite : vous attestez l'avoir signée, à cette date."
          champs={[{ t: "date", nom: "le", libelle: "Signée le", requis: true, min: aujourdhui(x.prepareLe, fuseau), max: jour, defaut: jour }]}
          bouton="Inscrire la signature"
        />
      ) : null}
      <div className="tc-f">
        <span className="v-help">{x.signee ? `Signé par ${x.signee.par}` : `Préparé le ${prepare}`}</span>
        <Link className="v-btn sm ghost" href={x.lien}>
          {x.genre === "programme" && !x.signee ? "Lire et signer" : "Ouvrir"}
        </Link>
      </div>
    </article>
  );
}
