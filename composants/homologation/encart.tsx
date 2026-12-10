import Link from "next/link";
import { enregistrerQuittanceAction } from "@/app/actions/homologation-depot";
import { Formulaire } from "@/composants/formulaire";
import { formatDate, formatHorodatage } from "@/lib/format";
import type { EtatDemande } from "@/modules/homologation/depot";
import { LIBELLES_FAMILLE } from "@/modules/homologation/regles";

// Sur la fiche d'un dossier d'homologation, côté agence : le type de demande,
// d'où elle vient, la redevance (réglée ou non) et, tant qu'elle n'est pas
// réglée, l'enregistrement de la quittance d'un paiement fait au guichet. Une
// demande reçue sur papier et pas encore déposée renvoie à sa page de saisie.

const montant = (n: number) => `${n.toLocaleString("fr-FR")} FCFA`;
const CANAUX: Record<EtatDemande["canal"], string> = { portail: "déposée au portail", hors_plateforme: "reçue hors plateforme", office: "ouverte d'office par l'agence" };

export function EncartDemande({ e, fuseau, quittance }: { e: EtatDemande; fuseau: string; quittance: boolean }) {
  const paye = e.paiements.find((p) => p.objet === "redevance" && p.statut === "paye");
  const doitPayer = !e.regle && e.redevance > 0 && e.fiche.statut === "en_cours";
  return (
    <section className="v-card boite enc-d" aria-label="Demande d'homologation">
      <div className="enc-d-h">
        <div>
          <div className="v-kicker">
            {LIBELLES_FAMILLE[e.famille]} · {CANAUX[e.canal]}
          </div>
          <b>{e.type.libelle}</b>
          {e.autorisation ? <small>AMM {e.autorisation.numero}</small> : null}
        </div>
        <span className={`v-tag ${e.deposeLe ? "t-fait" : "t-warn"}`}>{e.deposeLe ? `Déposée le ${formatDate(e.deposeLe)}` : "Pas encore déposée"}</span>
      </div>
      <dl className="defs-l">
        {e.origine ? (
          <>
            <dt>Origine de la mesure</dt>
            <dd>{e.origine}</dd>
          </>
        ) : null}
        <dt>Redevance</dt>
        <dd>
          {e.redevance ? montant(e.redevance) : "Aucune"}
          {paye ? (
            <small>
              Réglée le {paye.paye_le ? formatHorodatage(paye.paye_le, fuseau) : "—"} · {paye.reference}
              {paye.canal === "hors_plateforme" && paye.transaction ? ` · quittance ${paye.transaction}` : ""}
              {paye.canal === "simulation" ? " · paiement simulé (développement)" : ""}
            </small>
          ) : e.redevance ? (
            <small>Pas encore réglée</small>
          ) : null}
        </dd>
      </dl>
      {!e.deposeLe && e.modifiable ? (
        <p style={{ margin: 0 }}>
          <Link className="v-btn sm" href={`/dossiers/${e.numero}/demande`}>
            Compléter la saisie
          </Link>
        </p>
      ) : !e.deposeLe && e.canal === "portail" ? (
        <p className="v-help" style={{ margin: 0 }}>
          Le titulaire la prépare au portail ; elle entre dans le circuit à son dépôt.
        </p>
      ) : null}
      {doitPayer && quittance ? (
        <details className="ref-d">
          <summary>Enregistrer une quittance</summary>
          <Formulaire
            action={enregistrerQuittanceAction}
            champs={[
              { nom: "quittance", libelle: "Numéro de la quittance", requis: true, max: 120, large: true, aide: "Celui du reçu remis au guichet de l'agence." },
            ]}
            cache={{ numero: e.numero }}
            envoyer="Enregistrer la quittance"
            compact
          />
          <p className="v-help" style={{ margin: "8px 0 0" }}>
            La redevance est alors réglée ; si rien d&apos;autre ne manque, la demande est déposée dans la foulée.
          </p>
        </details>
      ) : null}
    </section>
  );
}
