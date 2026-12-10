import { PreparerActe, PublierActe, SignerActe } from "@/composants/homologation/actes-gestes";
import { formatDate, formatHorodatage } from "@/lib/format";
import type { ActeLu, EtatActes } from "@/modules/homologation/actes";
import { dureeSuspensionEnClair, LIBELLES_STATUT_ACTE, NATURES_DE_MESURE, NIVEAU_STATUT_ACTE } from "@/modules/homologation/actes-regles";
import { STATUTS_AUTORISATION, type StatutAutorisation } from "@/modules/referentiels/referentiels";

// Sur la fiche d'un dossier d'homologation, côté agence : l'acte qui conclut
// la demande accordée. Ce qu'il délivre ou modifie, rempli depuis le dossier
// (numéro réservé, avis de l'instance, produit) ; le geste de l'étape
// (préparer, signer ou renvoyer, notifier et publier) pour qui peut le faire ;
// ce qui a été fait, et les actes renvoyés au rédacteur.

const TAG = { cours: "t-cours", fait: "t-fait", neutre: "t-neutre" } as const;
const ETATS_PDF: Record<string, string> = { en_preparation: "PDF en préparation", pret: "PDF prêt", echec: "échec de production du PDF" };
const ATTENTE = {
  edition: "L'acte est à préparer par l'agent de l'étape.",
  signature: "L'acte est au parapheur du signataire.",
  publication: "L'acte est signé : il reste à le notifier au titulaire et à le publier.",
} as const;

function Pdf({ x }: { x: ActeLu }) {
  const d = x.document;
  if (d.annule) return <span>{d.numero} · annulé</span>;
  return d.etat === "pret" ? (
    <a className="lien" href={`/api/documents/${d.id}`} target="_blank" rel="noreferrer">
      Lire le PDF ({d.numero})
    </a>
  ) : (
    <span>
      {d.numero} · {ETATS_PDF[d.etat] ?? d.etat}
    </span>
  );
}

export function Actes({ a, numero, etape, jour, fuseau }: { a: EtatActes; numero: string; etape: string; jour: string; fuseau: string }) {
  const x = a.courant;
  const aut = a.autorisation;
  const variation = a.naturesVariation.find((n) => n.code === (x?.natureVariation ?? a.natureVariation));
  const mesure = NATURES_DE_MESURE.includes(a.nature);
  let geste: React.ReactNode = null;
  if (a.peutAgir && a.geste === "edition") {
    geste = a.mesureCaduque ? (
      <p className="frm-e" role="alert">
        {a.mesureCaduque} Le dossier peut être clos sans suite depuis ses actions.
      </p>
    ) : a.modeleManquant ? (
      <p className="frm-e" role="alert">
        Le modèle « {a.modeleManquant} » n&apos;est pas publié : publiez-le dans Paramétrage → Modèles de documents (fonction Homologation), puis revenez.
      </p>
    ) : (
      <PreparerActe
        numero={numero}
        etape={etape}
        nature={a.nature}
        naturesVariation={a.naturesVariation.map((n) => ({ code: n.code, libelle: n.libelle }))}
        natureVariation={a.natureVariation}
        prixDemande={a.prixDemande}
      />
    );
  } else if (a.peutAgir && a.geste === "signature" && x) {
    geste = <SignerActe numero={numero} etape={etape} min={x.prepare.le} jour={jour} pdfPret={x.document.etat === "pret" && !x.document.annule} />;
  } else if (a.peutAgir && a.geste === "publication" && x?.signe) {
    geste = <PublierActe numero={numero} etape={etape} min={x.signe.le} jour={jour} repertoire={!aut?.publieeLe} />;
  }

  return (
    <div className="hm-com" aria-label="Acte">
      <div className="hm-com-h">
        <span className="v-kicker">Acte · {a.libelleNature}</span>
        {x ? <span className={`v-tag ${TAG[NIVEAU_STATUT_ACTE[x.statut]]}`}>{LIBELLES_STATUT_ACTE[x.statut]}</span> : <span className="v-tag t-warn">À préparer</span>}
      </div>
      <dl className="defs-l">
        {a.nature === "delivrance" && a.delivre ? (
          <>
            <dt>Délivre</dt>
            <dd>
              {a.delivre.libelle} ({a.delivre.sigle}), valable {a.delivre.validite} à compter de la signature
            </dd>
            <dt>Numéro</dt>
            <dd>{x?.numero ?? a.numeroReserve ?? <small>attribué à la préparation de l&apos;acte</small>}</dd>
          </>
        ) : null}
        {aut ? (
          <>
            <dt>Autorisation</dt>
            <dd>
              <span>
                {aut.numero.includes(aut.sigle) ? aut.numero : `${aut.sigle} ${aut.numero}`}
                {aut.produit ? ` · ${aut.produit}` : ""}
              </span>
              <small>
                {STATUTS_AUTORISATION[aut.statut as StatutAutorisation] ?? aut.statut}
                {aut.delivreeLe ? ` · délivrée le ${formatDate(aut.delivreeLe)}` : ""}
                {aut.expireLe ? ` · valable jusqu'au ${formatDate(aut.expireLe)}` : ""}
                {aut.publieeLe ? " · au répertoire public" : ""}
              </small>
            </dd>
          </>
        ) : null}
        {a.nature === "renouvellement" && a.delivre ? (
          <>
            <dt>Renouvelée pour</dt>
            <dd>{a.delivre.validite}</dd>
          </>
        ) : null}
        {a.nature === "variation" ? (
          <>
            <dt>Variation</dt>
            <dd>{variation ? variation.libelle : <small>nature à retenir à la préparation</small>}</dd>
          </>
        ) : null}
        {a.nature === "prix" ? (
          <>
            <dt>Prix</dt>
            <dd>
              <span>{x?.prix ? `${x.prix.toLocaleString("fr-FR")} FCFA retenus` : a.prixDemande ? `${a.prixDemande.toLocaleString("fr-FR")} FCFA demandés` : "—"}</span>
              <small>{a.prixActuel ? `En vigueur : ${a.prixActuel.montant.toLocaleString("fr-FR")} FCFA depuis le ${formatDate(a.prixActuel.du)}` : "Aucun prix enregistré jusqu'ici"}</small>
            </dd>
          </>
        ) : null}
        {mesure ? (
          <>
            <dt>Origine</dt>
            <dd>{x?.origine ?? a.origine ?? "—"}</dd>
          </>
        ) : null}
        {a.nature === "suspension" && x ? (
          <>
            <dt>Durée</dt>
            <dd>{dureeSuspensionEnClair(x.dureeMois)}</dd>
          </>
        ) : null}
        {a.mesureCaduque && !a.geste ? (
          <>
            <dt>Attention</dt>
            <dd>{a.mesureCaduque}</dd>
          </>
        ) : null}
        {mesure && !a.avis ? null : (
          <>
            <dt>Avis</dt>
            <dd>{a.avis ? `${a.avis.avis} · ${a.avis.sigle}, séance du ${formatDate(a.avis.date)}` : <small>aucun avis d&apos;instance enregistré</small>}</dd>
          </>
        )}
        {x ? (
          <>
            <dt>Document</dt>
            <dd>
              <Pdf x={x} />
              <small>
                Préparé le {formatDate(x.prepare.le)} par {x.prepare.par}
                {x.observations ? ` · ${x.observations}` : ""}
              </small>
            </dd>
          </>
        ) : null}
        {x?.signe ? (
          <>
            <dt>Signé</dt>
            <dd>
              <span>
                Le {formatDate(x.signe.le)} par {x.signe.par}
              </span>
              {x.effet ? <small>{x.effet.au ? `Effet du ${formatDate(x.effet.du)} au ${formatDate(x.effet.au)}` : `Effet au ${formatDate(x.effet.du)}`}</small> : null}
            </dd>
          </>
        ) : null}
        {x?.publie ? (
          <>
            <dt>Notifié</dt>
            <dd>
              Le {formatDate(x.publie.le)} par {x.publie.par}
            </dd>
          </>
        ) : null}
      </dl>
      {geste ? geste : a.geste ? <p className="v-help" style={{ margin: 0 }}>{ATTENTE[a.geste]}</p> : null}
      {a.retires.length ? (
        <details className="hm-com-r">
          <summary>
            {a.retires.length > 1 ? `${a.retires.length} actes renvoyés au rédacteur` : "Un acte renvoyé au rédacteur"}
          </summary>
          <ul className="hm-v" style={{ marginTop: 6 }}>
            {a.retires.map((r) => (
              <li key={r.id}>
                <span className="v-tag t-neutre">{r.document.numero}</span>
                <span>
                  {r.retrait ? `Renvoyé le ${formatHorodatage(r.retrait.le, fuseau)} par ${r.retrait.par} : ${r.retrait.motif}` : "Retiré"}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
