import { deposerDemarcheAction, enregistrerDemarcheAction } from "@/app/actions/demarches";
import { EncartDecision, ProduitsImport } from "@/composants/demarches/decision";
import { DepotPiece } from "@/composants/dossier/depot";
import { BoutonAction, Formulaire, type Champ, type Option } from "@/composants/formulaire";
import { formatDate, formatHorodatage } from "@/lib/format";
import type { EtatDecision } from "@/modules/demarches/decisions";
import type { EtatDemarche } from "@/modules/demarches/demarches";
import { ECRANS, EFFETS } from "@/modules/demarches/regles";
import { valeursFormulaire } from "@/modules/homologation/saisie";

/** « Autorisation d'importation : … AMM » → « autorisation d'importation : … AMM » : seule l'initiale change (sigles intacts). */
const minusculeInitiale = (x: string) => x.charAt(0).toLowerCase() + x.slice(1);

// Sur la fiche d'un dossier de démarche (six autres fonctions) : le type, ce
// sur quoi elle porte et, tant qu'elle n'est pas déposée, son formulaire, ses
// pièces attendues et le dépôt. Une fois déposée, le formulaire se lit et la
// suite passe par le circuit (gestes, échanges, pièces).

const CANAUX: Record<EtatDemarche["canal"], string> = {
  portail: "déposée au portail",
  hors_plateforme: "reçue hors plateforme",
  office: "ouverte d'office par l'agence",
};

const MESSAGES: Record<string, string> = {
  ouverte: "Démarche ouverte : joignez les pièces attendues puis déposez-la.",
  ouverte_office: "Démarche ouverte d'office : elle est entrée dans son circuit.",
  deposee: "Démarche déposée : l'instruction commence.",
  decidee: "Décision inscrite : le référentiel est à jour et le dossier a avancé.",
  prelevements_termines: "Prélèvements terminés : la campagne attend les résultats du laboratoire.",
  analyse_confiee: "Analyse confiée : le laboratoire partenaire est prévenu et répond depuis son portail.",
  resultat_inscrit: "Résultat inscrit : il reste à le valider et à le rendre.",
  resultat_rendu: "Résultat rendu : la demande d'analyse est close et la campagne en est informée.",
};

function lisible(v: unknown): string {
  if (v === true) return "Oui";
  if (v === false) return "Non";
  if (v === null || v === undefined || v === "") return "—";
  return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? formatDate(String(v)) : String(v);
}

export function EncartDemarche({
  e,
  agent,
  champs,
  fuseau,
  fait,
  decision,
  categories = [],
}: {
  e: EtatDemarche;
  agent: boolean;
  champs: Champ[];
  fuseau: string;
  fait?: string;
  decision?: EtatDecision | null;
  categories?: Option[];
}) {
  const t = e.type;
  const message = fait ? MESSAGES[fait] : undefined;
  const parties = [
    e.organisation ? (["Demandeur", e.organisation.nom] as const) : null,
    e.etablissement ? (["Établissement", e.etablissement.nom] as const) : null,
    e.produit ? (["Produit", e.produit.nom] as const) : null,
  ].filter((x) => x !== null);
  return (
    <section className="v-card boite enc-d" aria-label="Démarche">
      {message ? (
        <p className="frm-ok" role="status">
          {message}
        </p>
      ) : null}
      <div className="enc-d-h">
        <div>
          <div className="v-kicker">
            {ECRANS[e.fonction].titre} · {CANAUX[e.canal]}
          </div>
          <b>{t.libelle}</b>
          {t.effet ? <small>Si la décision est favorable : {minusculeInitiale(EFFETS[t.effet].libelle)}.</small> : null}
        </div>
        <span className={`v-tag ${e.deposeeLe ? "t-fait" : "t-warn"}`}>{e.deposeeLe ? `Déposée le ${formatHorodatage(e.deposeeLe, fuseau)}` : "Pas encore déposée"}</span>
      </div>
      {parties.length || (!e.modifiable && t.champs.length) ? (
        <dl className="defs-l">
          {parties.map(([k, v]) => (
            <div key={k} style={{ display: "contents" }}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
          {!e.modifiable
            ? t.champs.map((c) => (
                <div key={c.code} style={{ display: "contents" }}>
                  <dt>{c.libelle}</dt>
                  <dd>{lisible(e.formulaire[c.code])}</dd>
                </div>
              ))
            : null}
        </dl>
      ) : null}

      {e.modifiable ? (
        <>
          {champs.length ? (
            <details className="ref-d" open={Object.keys(e.erreursFormulaire).length > 0}>
              <summary>Formulaire</summary>
              <Formulaire
                action={enregistrerDemarcheAction}
                champs={champs}
                valeurs={valeursFormulaire(e.formulaire)}
                cache={{ numero: e.numero }}
                envoyer="Enregistrer"
                compact
              />
            </details>
          ) : null}
          {t.pieces.length ? (
            <div className="dep-p">
              {e.pieces.map((p) => (
                <div className="check" key={p.code}>
                  <span>
                    <b>{p.libelle}</b>
                    {p.aide ? <small>{p.aide}</small> : null}
                  </span>
                  {p.infectee ? (
                    <span className="v-tag t-alerte">Refusée par l&apos;antivirus</span>
                  ) : p.deposee ? (
                    <span className="v-tag t-fait">Jointe</span>
                  ) : (
                    <span className={`v-tag ${p.obligatoire ? "t-warn" : "t-neutre"}`}>{p.obligatoire ? "À joindre" : "Facultative"}</span>
                  )}
                  {p.deposee && !p.infectee ? null : <DepotPiece numero={e.numero} libelleFixe={p.libelle} agent={agent} />}
                </div>
              ))}
            </div>
          ) : null}
          {e.manques.length ? (
            <>
              <p style={{ margin: "12px 0 0", fontWeight: 600 }}>Avant de déposer :</p>
              <ul className="dep-m">
                {e.manques.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </>
          ) : (
            <div style={{ marginTop: 14 }}>
              <BoutonAction action={deposerDemarcheAction} cache={{ numero: e.numero }} libelle="Déposer la démarche" classe="v-btn" />
              <p className="v-help" style={{ marginTop: 8 }}>
                {agent
                  ? "Le dépôt fait entrer la démarche dans son circuit, à la date du jour ; le formulaire ne se modifie plus ensuite."
                  : "Le dépôt transmet la démarche à l'agence ; elle ne se modifie plus ensuite que par les échanges."}
              </p>
            </div>
          )}
        </>
      ) : !e.deposeeLe && e.canal === "portail" && agent ? (
        <p className="v-help" style={{ margin: 0 }}>
          Le demandeur la prépare au portail ; elle entre dans le circuit à son dépôt.
        </p>
      ) : null}
      {decision?.lignes ? <ProduitsImport numero={e.numero} lignes={decision.lignes} modifiable={e.modifiable} /> : null}
      {decision ? <EncartDecision numero={e.numero} d={decision} agent={agent} categories={categories} /> : null}
    </section>
  );
}
