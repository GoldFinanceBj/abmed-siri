import Link from "next/link";
import type { CSSProperties } from "react";
import { AnnulationDocument, ProductionDocument, SuiviProduction } from "@/composants/dossier/gestes-documents";
import { Icone } from "@/composants/icones";
import { formatHorodatage, formatTaille } from "@/lib/format";
import type { Pays } from "@/lib/pays";
import type { ModeleDisponible } from "@/modules/documents/documents";
import type { DocumentVisible } from "@/modules/documents/gestes";

// Les documents produits par SIRI sur un dossier (décisions, lettres,
// attestations) : PDF/A figé, numéroté, avec un code et un QR code de
// vérification. Le demandeur ne voit que ceux qui lui sont destinés, une fois
// prêts ; un document annulé reste visible, marqué comme tel.

const i = (n: number) => ({ "--i": n }) as CSSProperties;

function Etat({ d }: { d: DocumentVisible }) {
  if (d.annuleLe) return <span className="v-tag t-alerte">Annulé</span>;
  if (d.etat === "en_preparation") return <span className="v-tag t-cours">En préparation</span>;
  if (d.etat === "echec") return <span className="v-tag t-alerte">Non produit</span>;
  return <span className="v-tag t-fait">Émis</span>;
}

export function DocumentsDossier({
  numero,
  documents,
  modeles,
  vue,
  pays,
}: {
  numero: string;
  documents: DocumentVisible[];
  modeles: ModeleDisponible[];
  vue: "agent" | "usager";
  pays: Pays;
}) {
  return (
    <div className="ddo-l">
      <SuiviProduction actif={documents.some((d) => d.etat === "en_preparation")} />
      {modeles.length ? <ProductionDocument numero={numero} modeles={modeles} /> : null}
      {!documents.length ? (
        <p className="v-help">
          {vue === "agent"
            ? "Aucun document produit sur ce dossier. Les décisions et lettres prévues par le circuit apparaîtront ici dès l'étape franchie."
            : "Aucun document ne vous a encore été adressé sur ce dossier."}
        </p>
      ) : null}
      <div className="dd">
        {documents.map((d, k) => (
          <article className={`dd-k ddo${d.annuleLe ? " an" : ""}`} key={d.id} style={i(k)}>
            <span className="mini" aria-hidden>
              <i />
              <i />
              <i />
              <i />
              <i />
              <b />
              {d.annuleLe ? <em>Annulé</em> : null}
            </span>
            <div className="dd-t">
              <b>{d.titre}</b>
              <small>
                {d.numero} · {formatHorodatage(d.produitLe ?? d.creeLe, pays.fuseau)}
              </small>
              <span className="ddo-c" title="Code de vérification imprimé sur le document">
                {d.code}
              </span>
            </div>
            <Etat d={d} />
            <div className="ddo-a">
              {d.telechargeable ? (
                <a className="v-btn ghost sm" href={`/api/documents/${d.id}`} rel="noopener">
                  <Icone n="telecharger" s={15} w={2} />
                  Télécharger
                </a>
              ) : null}
              {d.taille ? <span className="v-help">PDF · {formatTaille(d.taille)}</span> : null}
              {vue === "agent" ? (
                <span className="v-help">{d.visibilite === "interne" ? "Agence seulement" : "Adressé au demandeur"}</span>
              ) : null}
              {vue === "agent" && d.parNom ? <span className="v-help">par {d.parNom}</span> : null}
            </div>
            {d.annuleLe ? (
              <p className="ddo-m">
                Annulé le {formatHorodatage(d.annuleLe, pays.fuseau)}
                {d.motifAnnulation ? ` : ${d.motifAnnulation}` : ""}
              </p>
            ) : null}
            {d.etat === "echec" && vue === "agent" ? (
              <p className="ddo-m">La production a échoué plusieurs fois : vérifiez le modèle, puis produisez-le à nouveau.</p>
            ) : null}
            {d.annulable ? <AnnulationDocument id={d.id} numero={d.numero} /> : null}
          </article>
        ))}
      </div>
      <p className="v-help">
        Chaque document est un PDF/A figé : il ne se modifie plus, il s&apos;annule. Son authenticité se vérifie sur{" "}
        <Link href="/verifier">la page publique de vérification</Link>, avec le code ou le QR code imprimés en bas de page.
      </p>
    </div>
  );
}
