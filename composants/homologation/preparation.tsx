import Link from "next/link";
import { enregistrerDemandeAction, enregistrerQuittanceAction, payerEtDeposerAction } from "@/app/actions/homologation-depot";
import { DepotPiece } from "@/composants/dossier/depot";
import { BoutonAction, Formulaire, type Champ } from "@/composants/formulaire";
import { EtapesDepot } from "@/composants/homologation/etapes-depot";
import { formatDate, formatHorodatage } from "@/lib/format";
import type { Doublons, EtatDemande } from "@/modules/homologation/depot";
import { surAutorisation } from "@/modules/homologation/depot-regles";
import { LIBELLES_FAMILLE } from "@/modules/homologation/regles";

// Préparation d'une demande d'homologation avant son dépôt : formulaire,
// pièces attendues (chacune déposée sous son intitulé, par morceaux, avec son
// empreinte), puis la redevance et le dépôt. Au portail, le titulaire paie et
// dépose ; à l'agence, pour une demande reçue sur papier, l'agent complète
// tout, enregistre la quittance de la redevance réglée au guichet et dépose.

const montant = (n: number) => `${n.toLocaleString("fr-FR")} FCFA`;

function etatFichier(etat: string): { libelle: string; classe: string } {
  if (etat === "infectee") return { libelle: "Refusée par l'antivirus", classe: "t-alerte" };
  if (etat === "en_attente") return { libelle: "Analyse antivirus…", classe: "t-cours" };
  return { libelle: "Déposée", classe: "t-fait" };
}

function Pieces({ e, agent }: { e: EtatDemande; agent: boolean }) {
  const origine = agent ? "agents" : "usagers";
  const attendues = new Set(e.pieces.map((p) => p.libelle));
  const autres = e.fichiers.filter((f) => !attendues.has(f.libelle));
  return (
    <section className="v-card boite dep-s">
      <div>
        <h2 className="v-h2">Pièces</h2>
        <p className="v-help" style={{ margin: "4px 0 0" }}>
          {agent ? "Numérisez chaque pièce du dossier papier. " : ""}Chaque fichier part par morceaux : une coupure n&apos;oblige pas à tout
          renvoyer. Choisissez à nouveau le même fichier pour reprendre.
        </p>
      </div>
      <div className="dep-p">
        {e.pieces.map((p) => {
          const f = e.fichiers.find((x) => x.libelle === p.libelle && x.origine === origine);
          const tag = f ? etatFichier(f.etat) : null;
          return (
            <div className="check" key={p.code}>
              <span>
                <b>{p.libelle}</b>
                {f ? (
                  <small>
                    {f.nom} · version {f.version}
                  </small>
                ) : p.aide ? (
                  <small>{p.aide}</small>
                ) : null}
              </span>
              {tag ? (
                <span className={`v-tag ${tag.classe}`}>{tag.libelle}</span>
              ) : (
                <span className={`v-tag ${p.obligatoire ? "t-warn" : "t-neutre"}`}>{p.obligatoire ? "À déposer" : "Facultative"}</span>
              )}
              {f ? (
                <DepotPiece numero={e.numero} pieceId={f.pieceId} intitule={p.libelle} agent={agent} />
              ) : (
                <DepotPiece numero={e.numero} libelleFixe={p.libelle} agent={agent} />
              )}
            </div>
          );
        })}
        {autres.map((f) => {
          const tag = etatFichier(f.etat);
          return (
            <div className="check" key={f.pieceId}>
              <span>
                <b>{f.libelle}</b>
                <small>
                  {f.nom} · version {f.version}
                </small>
              </span>
              <span className={`v-tag ${tag.classe}`}>{tag.libelle}</span>
              {f.origine === origine ? <DepotPiece numero={e.numero} pieceId={f.pieceId} intitule={f.libelle} agent={agent} /> : null}
            </div>
          );
        })}
      </div>
      <div>
        <DepotPiece numero={e.numero} agent={agent} />
      </div>
    </section>
  );
}

export function PreparationDemande({
  e,
  vue,
  agence,
  fuseau,
  champs,
  valeurs,
  proches,
  simulation,
  quittance,
}: {
  e: EtatDemande;
  vue: "usager" | "agent";
  agence: string;
  fuseau: string;
  champs: Champ[];
  valeurs: Record<string, string | string[]>;
  proches: Doublons | null;
  /** Développement : le paiement au portail est simulé. */
  simulation: boolean;
  /** L'agent peut enregistrer une quittance de redevance. */
  quittance: boolean;
}) {
  const agent = vue === "agent";
  const sur = surAutorisation(e.famille);
  const formulaireComplet = Object.keys(e.erreursFormulaire).length === 0 && (sur || e.produit !== null);
  const piecesCompletes = e.pieces.every((p) => !p.obligatoire || p.deposee);
  const courant = !formulaireComplet ? 1 : !piecesCompletes ? 2 : 3;
  const doitPayer = !e.regle && e.redevance > 0;
  const paye = e.paiements.find((p) => p.objet === "redevance" && p.statut === "paye");
  const fiche = agent ? `/dossiers/${e.numero}` : `/mon-espace/${e.numero}`;

  let depot: React.ReactNode;
  if (e.manques.length) {
    depot = (
      <>
        <p style={{ margin: "12px 0 0", fontWeight: 600 }}>Avant de déposer :</p>
        <ul className="dep-m">
          {e.manques.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      </>
    );
  } else if (doitPayer && agent) {
    depot = (
      <p className="v-help" style={{ marginTop: 12 }}>
        Tout est complet : la demande partira dès que la quittance de la redevance sera enregistrée.
      </p>
    );
  } else if (doitPayer && !simulation) {
    depot = (
      <p className="v-help" style={{ marginTop: 12 }}>
        Le paiement en ligne n&apos;est pas encore raccordé : réglez la redevance à l&apos;{agence}, qui enregistre la quittance ; la demande partira
        alors d&apos;elle-même.
      </p>
    );
  } else {
    depot = (
      <div style={{ marginTop: 14 }}>
        <BoutonAction action={payerEtDeposerAction} cache={{ numero: e.numero }} libelle={doitPayer ? "Payer et déposer" : "Déposer la demande"} classe="v-btn" />
        <p className="v-help" style={{ marginTop: 8 }}>
          {doitPayer && simulation ? "Développement : le paiement est simulé. " : ""}
          {agent
            ? "Le dépôt fait entrer la demande dans le circuit, à la date du jour ; elle ne se modifie plus ensuite."
            : `Le dépôt transmet la demande à l'${agence} ; elle ne se modifie plus ensuite que par les échanges.`}
        </p>
      </div>
    );
  }

  return (
    <>
      <EtapesDepot courant={courant} />
      {proches && (proches.autorisations.length || proches.demandes.length) ? (
        <div className="conflit" role="note" style={{ marginBottom: 16 }}>
          <b>{agent ? "Ce produit ressemble à un produit déjà connu." : `Ce produit ressemble à un produit déjà connu de l'${agence}.`}</b>
          <ul className="dep-m">
            {proches.autorisations.map((a) => (
              <li key={a.numero}>
                AMM {a.numero} · {a.produit}
                {a.titulaire ? ` (${a.titulaire})` : ""}
              </li>
            ))}
            {proches.demandes.map((d) => (
              <li key={d.numero}>
                Demande en cours {d.numero} · {d.objet}
              </li>
            ))}
          </ul>
          <p className="v-help" style={{ margin: "8px 0 0" }}>
            S&apos;il s&apos;agit du même produit, la bonne demande est sans doute un renouvellement ou une variation de l&apos;AMM existante.
          </p>
        </div>
      ) : null}

      <div className="dep-g">
        <div className="dep-s">
          {sur && e.autorisation ? (
            <section className="v-card boite">
              <div className="v-kicker">{LIBELLES_FAMILLE[e.famille]}</div>
              <h2 className="v-h2">AMM {e.autorisation.numero}</h2>
              <p className="v-help" style={{ margin: "4px 0 0" }}>
                {e.autorisation.expire_le ? `Fin de validité le ${formatDate(e.autorisation.expire_le)}. ` : ""}Le produit est repris de l&apos;autorisation.
              </p>
            </section>
          ) : null}
          {champs.length ? (
            <section className="v-card boite">
              <Formulaire action={enregistrerDemandeAction} champs={champs} valeurs={valeurs} cache={{ numero: e.numero }} envoyer="Enregistrer" />
            </section>
          ) : null}
          <Pieces e={e} agent={agent} />
        </div>

        <aside className="dep-a">
          <div className="v-card boite">
            <div className="v-kicker">{agent ? "Redevance" : "Plateforme nationale des services publics"}</div>
            <p style={{ margin: "8px 0 4px" }}>{agent ? "Montant" : "Redevance"}</p>
            <div className="dep-r v-num">{e.redevance ? montant(e.redevance) : "Aucune"}</div>
            {paye ? (
              <p className="v-help">
                Réglée le {paye.paye_le ? formatHorodatage(paye.paye_le, fuseau) : "—"} · référence {paye.reference}
                {paye.canal === "hors_plateforme" && paye.transaction ? ` · quittance ${paye.transaction}` : ""}
              </p>
            ) : doitPayer && !agent ? (
              <p className="v-help">Paiement par mobile money ou carte ; le reçu est rapproché de la demande automatiquement.</p>
            ) : null}
            {doitPayer && quittance ? (
              <div style={{ marginTop: 12 }}>
                <Formulaire
                  action={enregistrerQuittanceAction}
                  champs={[
                    {
                      nom: "quittance",
                      libelle: "Numéro de la quittance",
                      requis: true,
                      max: 120,
                      large: true,
                      aide: "Celui du reçu remis au guichet de l'agence.",
                    },
                  ]}
                  cache={{ numero: e.numero }}
                  envoyer="Enregistrer la quittance"
                  compact
                />
              </div>
            ) : null}
            {depot}
          </div>
          <div className="v-card boite">
            <h2>Et ensuite ?</h2>
            <p className="v-help" style={{ margin: 0 }}>
              {agent
                ? `L'${agence} examine d'abord la complétude. ${e.titulaire ? `Si ${e.titulaire.nom} a un représentant au portail, la demande y est suivie et les compléments s'y traitent en ligne ; sinon, les échanges passent par courrier.` : ""}`
                : `L'${agence} examine d'abord la complétude. Si elle vous demande des compléments, la demande revient ici, dans « À faire de votre part », et son délai est suspendu jusqu'à votre réponse.`}
            </p>
            <p style={{ margin: "10px 0 0" }}>
              <Link href={fiche} className="lien">
                {agent ? "Fiche du dossier (journal, échanges)" : "Fiche du dossier (échanges, abandon)"}
              </Link>
            </p>
          </div>
        </aside>
      </div>
    </>
  );
}
