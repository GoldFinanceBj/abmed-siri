import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { enregistrerDemandeAction, payerEtDeposerAction } from "@/app/actions/homologation-depot";
import { Coquille } from "@/composants/coquille";
import { DepotPiece } from "@/composants/dossier/depot";
import { BoutonAction, Formulaire, type Champ } from "@/composants/formulaire";
import { champsDuType, champsProduit, listesDuType } from "@/composants/homologation/champs";
import { EtapesDepot } from "@/composants/homologation/etapes-depot";
import { Icone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { doublons, etatDemande, reglagePaiement, type EtatDemande } from "@/modules/homologation/depot";
import { surAutorisation } from "@/modules/homologation/depot-regles";
import { LIBELLES_FAMILLE } from "@/modules/homologation/regles";
import { lignesSubstances, valeursFormulaire, valeursProduit } from "@/modules/homologation/saisie";
import { nomenclatures } from "@/modules/referentiels/referentiels";

export async function generateMetadata({ params }: { params: Promise<{ numero: string }> }) {
  return { title: `${(await params).numero} · préparation · SIRI` };
}

// Préparation d'une demande d'homologation avant son dépôt : formulaire,
// pièces attendues (chacune déposée sous son intitulé, par morceaux, avec son
// empreinte), puis la redevance et le dépôt. Une fois déposée, la demande vit
// sur la fiche du dossier (/mon-espace/[numero]).

const montant = (n: number) => `${n.toLocaleString("fr-FR")} FCFA`;

function etatFichier(etat: string): { libelle: string; classe: string } {
  if (etat === "infectee") return { libelle: "Refusée par l'antivirus", classe: "t-alerte" };
  if (etat === "en_attente") return { libelle: "Analyse antivirus…", classe: "t-cours" };
  return { libelle: "Déposée", classe: "t-fait" };
}

function Pieces({ e }: { e: EtatDemande }) {
  const attendues = new Set(e.pieces.map((p) => p.libelle));
  const autres = e.fichiers.filter((f) => !attendues.has(f.libelle));
  return (
    <section className="v-card boite dep-s">
      <div>
        <h2 className="v-h2">Pièces</h2>
        <p className="v-help" style={{ margin: "4px 0 0" }}>
          Chaque fichier part par morceaux : une coupure n&apos;oblige pas à tout renvoyer. Choisissez à nouveau le même fichier pour reprendre.
        </p>
      </div>
      <div className="dep-p">
        {e.pieces.map((p) => {
          const f = e.fichiers.find((x) => x.libelle === p.libelle && x.origine === "usagers");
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
                <DepotPiece numero={e.numero} pieceId={f.pieceId} intitule={p.libelle} agent={false} />
              ) : (
                <DepotPiece numero={e.numero} libelleFixe={p.libelle} agent={false} />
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
              {f.origine === "usagers" ? <DepotPiece numero={e.numero} pieceId={f.pieceId} intitule={f.libelle} agent={false} /> : null}
            </div>
          );
        })}
      </div>
      <div>
        <DepotPiece numero={e.numero} agent={false} />
      </div>
    </section>
  );
}

export default async function PreparerDemande({
  params,
  searchParams,
}: {
  params: Promise<{ numero: string }>;
  searchParams: Promise<{ fait?: string }>;
}) {
  const compte = await exigerCompte("usagers");
  const [{ numero }, { fait }] = await Promise.all([params, searchParams]);
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  let e: EtatDemande;
  try {
    e = await etatDemande(sql, compte, numero, jour);
  } catch (x) {
    if (x instanceof Introuvable) notFound();
    throw x;
  }
  // Déposée, close, ou reçue sur papier : la fiche du dossier.
  if (!e.modifiable) redirect(`/mon-espace/${e.numero}`);

  const sur = surAutorisation(e.famille);
  const [n, proches] = await Promise.all([
    nomenclatures(sql, listesDuType(e.type)),
    !sur && e.produit ? doublons(sql, e.produit, e.dossierId) : Promise.resolve(null),
  ]);
  const champs: Champ[] = [...(sur ? [] : champsProduit(lignesSubstances(e.produitBrut))), ...champsDuType(e.type, n)];
  const valeurs = { ...(sur ? {} : valeursProduit(e.produitBrut)), ...valeursFormulaire(e.formulaire) };
  const formulaireComplet = Object.keys(e.erreursFormulaire).length === 0 && (sur || e.produit !== null);
  const piecesCompletes = e.pieces.every((p) => !p.obligatoire || p.deposee);
  const courant = !formulaireComplet ? 1 : !piecesCompletes ? 2 : 3;
  const reglage = reglagePaiement();
  const doitPayer = !e.regle && e.redevance > 0;
  const paye = e.paiements.find((p) => p.objet === "redevance" && p.statut === "paye");

  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace" groupe="Mon espace" titre={e.numero}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/mon-espace" className="lien">
              Mes demandes
            </Link>
            {e.titulaire ? ` · ${e.titulaire.nom}` : ""} · {e.type.libelle}
          </div>
          <h1 className="titre">{e.fiche.objet}</h1>
          <p className="v-help" style={{ margin: "4px 0 0" }}>
            Demande {e.numero}, ouverte le {formatDate(e.fiche.dateDepot)} · pas encore transmise à l&apos;{infos.agence}
          </p>
        </div>
      </div>
      <EtapesDepot courant={courant} />
      {fait === "ouverte" ? (
        <p className="frm-ok" role="status">
          Demande {e.numero} ouverte. Joignez les pièces, puis réglez la redevance et déposez.
        </p>
      ) : null}
      {proches && (proches.autorisations.length || proches.demandes.length) ? (
        <div className="conflit" role="note" style={{ marginBottom: 16 }}>
          <b>Ce produit ressemble à un produit déjà connu de l&apos;{infos.agence}.</b>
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
          <Pieces e={e} />
        </div>

        <aside className="dep-a">
          <div className="v-card boite">
            <div className="v-kicker">Plateforme nationale des services publics</div>
            <p style={{ margin: "8px 0 4px" }}>Redevance</p>
            <div className="dep-r v-num">{e.redevance ? montant(e.redevance) : "Aucune"}</div>
            {paye ? (
              <p className="v-help">
                Réglée le {paye.paye_le ? formatHorodatage(paye.paye_le, infos.fuseau) : "—"} · référence {paye.reference}
              </p>
            ) : doitPayer ? (
              <p className="v-help">Paiement par mobile money ou carte ; le reçu est rapproché de la demande automatiquement.</p>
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
            ) : doitPayer && !reglage.simulation ? (
              <p className="v-help" style={{ marginTop: 12 }}>
                Le paiement en ligne n&apos;est pas encore raccordé : réglez la redevance à l&apos;{infos.agence}, qui enregistre la quittance ; la demande
                partira alors d&apos;elle-même.
              </p>
            ) : (
              <div style={{ marginTop: 14 }}>
                <BoutonAction action={payerEtDeposerAction} cache={{ numero: e.numero }} libelle={doitPayer ? "Payer et déposer" : "Déposer la demande"} classe="v-btn" />
                <p className="v-help" style={{ marginTop: 8 }}>
                  {doitPayer && reglage.simulation ? "Développement : le paiement est simulé. " : ""}Le dépôt transmet la demande à l&apos;{infos.agence} ; elle
                  ne se modifie plus ensuite que par les échanges.
                </p>
              </div>
            )}
          </div>
          <div className="v-card boite">
            <h2>Et ensuite ?</h2>
            <p className="v-help" style={{ margin: 0 }}>
              L&apos;{infos.agence} examine d&apos;abord la complétude. Si elle vous demande des compléments, la demande revient ici, dans « À faire de votre
              part », et son délai est suspendu jusqu&apos;à votre réponse.
            </p>
            <p style={{ margin: "10px 0 0" }}>
              <Link href={`/mon-espace/${e.numero}`} className="lien">
                Fiche du dossier (échanges, abandon)
              </Link>
            </p>
          </div>
        </aside>
      </div>
    </Coquille>
  );
}
