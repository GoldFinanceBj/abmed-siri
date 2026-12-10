import Link from "next/link";
import {
  ajouterPrelevementAction,
  confierAnalyseAction,
  confierPrelevementAction,
  demanderAnalyseLotAction,
  inscrireResultatAction,
  rangerEchantillonsAction,
  rendreResultatAction,
  retirerPrelevementAction,
  terminerPrelevementsAction,
} from "@/app/actions/laboratoire";
import { PiecesDossier } from "@/composants/dossier/pieces";
import { BoutonAction, Formulaire, type Option } from "@/composants/formulaire";
import { formatDate, formatHorodatage } from "@/lib/format";
import type { Pays } from "@/lib/pays";
import type { EtatAnalyseDossier, EtatCampagne, EtatLotDossier } from "@/modules/demarches/laboratoire";
import { LIBELLES_ETAT_ANALYSE, LIBELLES_RESULTAT, RESULTATS, type EtatAnalyse, type Resultat } from "@/modules/demarches/laboratoire-regles";

// Surveillance du marché et laboratoire (lot 6, #6c) : les prélèvements d'une
// campagne, chacun confié au laboratoire, avec son résultat une fois rendu ;
// la demande d'analyse (échantillons rangés, laboratoire partenaire,
// résultat, certificat, validation).

export const TAG_RESULTAT: Record<Resultat, string> = { conforme: "t-fait", non_conforme: "t-alerte", impossible: "t-neutre" };
export const TAG_ETAT_ANALYSE: Record<EtatAnalyse, string> = { a_faire: "t-cours", confiee: "t-warn", a_valider: "t-warn", rendue: "t-fait", impossible: "t-neutre" };

function EtatPrelevement({ a }: { a: EtatCampagne["prelevements"][number]["analyse"] }) {
  if (!a) return <span className="v-tag t-neutre">À confier au laboratoire</span>;
  if (a.resultat) return <span className={`v-tag ${TAG_RESULTAT[a.resultat]}`}>{LIBELLES_RESULTAT[a.resultat]}</span>;
  return <span className={`v-tag ${TAG_ETAT_ANALYSE[a.etat]}`}>{a.etat === "confiee" && a.laboratoire ? `Chez ${a.laboratoire}` : LIBELLES_ETAT_ANALYSE[a.etat]}</span>;
}

export function EncartCampagne({ numero, c, etablissements }: { numero: string; c: EtatCampagne; etablissements: Option[] }) {
  const actifs = c.prelevements.filter((p) => !p.retire);
  return (
    <div className="enc-d-s">
      <div className="v-kicker">Prélèvements de la campagne</div>
      {c.prelevements.length ? (
        <div className="tab-w">
          <table className="t">
            <thead>
              <tr>
                <th scope="col">Prélèvement</th>
                <th scope="col">Produit</th>
                <th scope="col">Lieu</th>
                <th scope="col">Analyse</th>
                {c.saisie ? <th scope="col"><span className="sr">Gestes</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {c.prelevements.map((p) => (
                <tr key={p.id} className={p.retire ? "v-muted" : undefined}>
                  <td>
                    <b className="nw">{p.code}</b>
                    <small style={{ display: "block" }}>
                      le {formatDate(p.preleveLe)}
                      {p.scelle ? ` · scellé ${p.scelle}` : ""}
                    </small>
                  </td>
                  <td>
                    <b>{p.designation}</b>
                    <small style={{ display: "block" }}>
                      lot <span className="nw">{p.lot}</span>
                      {p.peremption ? `, péremption ${formatDate(p.peremption)}` : ""} · {p.quantite} unité{p.quantite > 1 ? "s" : ""}
                      {p.amm ? (
                        <>
                          {" "}· AMM <span className="nw">{p.amm}</span>
                        </>
                      ) : null}
                    </small>
                  </td>
                  <td>
                    {p.lieu}
                    {p.departement ? <small style={{ display: "block" }}>{p.departement}</small> : null}
                  </td>
                  <td>
                    {p.retire ? (
                      <span className="v-tag t-neutre">Retiré</span>
                    ) : (
                      <>
                        <EtatPrelevement a={p.analyse} />
                        {p.analyse ? (
                          <small style={{ display: "block" }}>
                            <Link href={`/dossiers/${p.analyse.numero}`} className="nw">
                              {p.analyse.numero}
                            </Link>
                          </small>
                        ) : null}
                        {p.analyse?.conclusion ? <small style={{ display: "block" }}>{p.analyse.conclusion}</small> : null}
                        {p.analyse?.resultat === "non_conforme" ? (
                          <Link className="v-btn ghost sm" href={`/vigilance/alertes/nouvelle?campagne=${encodeURIComponent(numero)}&prelevement=${p.code}`}>
                            Décider un retrait de lot
                          </Link>
                        ) : null}
                      </>
                    )}
                  </td>
                  {c.saisie ? (
                    <td>
                      {!p.retire && !p.analyse ? (
                        <>
                          <details className="ref-d">
                            <summary>Confier au laboratoire</summary>
                            <Formulaire
                              action={confierPrelevementAction}
                              champs={[{ nom: "essais", libelle: "Essais demandés", type: "zone", requis: true, max: 2000, large: true }]}
                              valeurs={{ essais: c.essaisParDefaut }}
                              cache={{ numero, prelevement: p.id }}
                              envoyer={c.typeAnalyse ? `Ouvrir la ${c.typeAnalyse.toLowerCase()}` : "Confier"}
                              compact
                            />
                          </details>
                          <BoutonAction action={retirerPrelevementAction} cache={{ numero, prelevement: p.id }} libelle="Retirer" titre={`Retirer le prélèvement ${p.code}`} />
                        </>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="v-help" style={{ margin: "6px 0" }}>
          {c.saisie ? "Aucun prélèvement inscrit : ajoutez chacun dès qu'il est fait." : "Aucun prélèvement inscrit."}
        </p>
      )}
      {c.nonConformes ? (
        <p className="v-help">
          {c.nonConformes === 1 ? "Un prélèvement est non conforme" : `${c.nonConformes} prélèvements sont non conformes`} : décidez du retrait des lots
          concernés (alerte qualité).
        </p>
      ) : null}
      {c.saisie ? (
        <details className="ref-d" open={!actifs.length}>
          <summary>Inscrire un prélèvement</summary>
          <Formulaire
            action={ajouterPrelevementAction}
            champs={[
              { nom: "designation", libelle: "Produit prélevé", requis: true, exemple: "Artéméther-Luméfantrine 20/120 mg, comprimés", span: 12, max: 300 },
              { nom: "amm_numero", libelle: "Numéro d'AMM", aide: "S'il figure sur la boîte : rapproché du référentiel.", max: 60 },
              { nom: "lot", libelle: "Numéro de lot", requis: true, max: 60 },
              { nom: "peremption", libelle: "Péremption", type: "date" },
              { nom: "quantite", libelle: "Unités prélevées", requis: true, exemple: "6", max: 4 },
              { nom: "preleve_le", libelle: "Prélevé le", type: "date", requis: true },
              { nom: "scelle", libelle: "Numéro de scellé", max: 60 },
              { nom: "etablissement_id", libelle: "Établissement", type: "choix", options: etablissements, vide: "Hors établissement (lieu ci-dessous)" },
              { nom: "lieu", libelle: "Lieu", aide: "Marché, dépôt, vendeur ambulant… si ce n'est pas un établissement.", max: 300 },
              { nom: "departement", libelle: "Département", max: 80 },
              { nom: "observation", libelle: "Observation", type: "zone", max: 2000, large: true },
            ]}
            cache={{ numero }}
            envoyer="Inscrire le prélèvement"
            compact
          />
        </details>
      ) : null}
      {c.terminer ? (
        <div className="enc-d-s">
          {c.terminer.bloque ? (
            <p className="v-help">
              {c.terminer.libelle} : {c.terminer.bloque}
            </p>
          ) : (
            <BoutonAction action={terminerPrelevementsAction} cache={{ numero, etape: c.terminer.etape }} libelle={c.terminer.libelle} classe="v-btn sm" />
          )}
        </div>
      ) : null}
    </div>
  );
}

export function EncartAnalyse({ numero, a, pays }: { numero: string; a: EtatAnalyseDossier; pays: Pays }) {
  const x = a.analyse;
  const quand = (d: Date) => formatHorodatage(d, pays.fuseau);
  return (
    <div className="enc-d-s">
      <div className="v-kicker">Analyse</div>
      <dl className="defs-l">
        <dt>Échantillons</dt>
        <dd>
          <span>
            <b>{x.designation}</b>
            {x.lot ? (
              <>
                {" "}· lot <span className="nw">{x.lot}</span>
              </>
            ) : null}{" "}
            · {x.echantillons} unité{x.echantillons > 1 ? "s" : ""}
          </span>
        </dd>
        <dt>Essais demandés</dt>
        <dd>{x.essais}</dd>
        {x.origine ? (
          <>
            <dt>Demandée par</dt>
            <dd>
              <span>
                <Link href={`/dossiers/${x.origine.numero}`} className="nw">
                  {x.origine.numero}
                </Link>
                {x.prelevement ? ` · prélèvement ${x.prelevement.code}` : ""} · {x.origine.objet}
              </span>
            </dd>
          </>
        ) : null}
        <dt>Emplacement</dt>
        <dd>{x.emplacement ?? <span className="v-muted">Non renseigné</span>}</dd>
        <dt>Laboratoire</dt>
        <dd>
          {x.laboratoire ? (
            <span>
              {x.laboratoire.nom}, confiée le {formatDate(x.confieeLe!)}
              {x.reponseAttendue ? `, réponse attendue le ${formatDate(x.reponseAttendue)}` : ""}
              {x.enRetard ? (
                <>
                  {" "}
                  <span className="v-tag t-alerte">En retard</span>
                </>
              ) : null}
            </span>
          ) : (
            "Laboratoire de l'agence"
          )}
        </dd>
        <dt>Résultat</dt>
        <dd>
          {x.resultat ? (
            <>
              <span>
                <span className={`v-tag ${TAG_RESULTAT[x.resultat]}`}>{LIBELLES_RESULTAT[x.resultat]}</span>{" "}
                {x.renduLe ? <span className="v-tag t-fait">Rendu</span> : <span className="v-tag t-warn">À valider</span>}
              </span>
              <div className="vig-motif">{x.conclusion}</div>
              {x.resultatPar && x.resultatLe ? (
                <small className="v-help">
                  Inscrit par {x.resultatPar.nom}
                  {x.resultatPar.partenaire ? ` (${x.laboratoire?.nom ?? "laboratoire partenaire"})` : ""} le {quand(x.resultatLe)}
                </small>
              ) : null}
            </>
          ) : (
            <span className={`v-tag ${TAG_ETAT_ANALYSE[x.etat]}`}>{LIBELLES_ETAT_ANALYSE[x.etat]}</span>
          )}
        </dd>
      </dl>

      {a.attente ? <p className="v-help">{a.attente}</p> : null}
      {a.rendre ? (
        <div className="enc-d-s">
          <p className="v-help">Relisez le résultat et le certificat ci-dessous : une fois rendu, le résultat revient au dossier d&apos;origine et ne change plus.</p>
          <BoutonAction action={rendreResultatAction} cache={{ numero, etape: a.rendre.etape ?? "" }} libelle={a.rendre.libelle} classe="v-btn sm" />
        </div>
      ) : null}
      {a.inscrire ? (
        <details className="ref-d">
          <summary>Inscrire le résultat</summary>
          <Formulaire
            action={inscrireResultatAction}
            champs={[
              { nom: "resultat", libelle: "Résultat", type: "choix", options: RESULTATS.map((r) => ({ code: r, libelle: LIBELLES_RESULTAT[r] })), vide: "Choisir", requis: true },
              { nom: "conclusion", libelle: "Conclusion", type: "zone", requis: true, max: 4000, large: true, exemple: "Teneur en principe actif : 98,7 % de la teneur déclarée." },
            ]}
            cache={{ numero, etape: a.inscrire.etape ?? "" }}
            envoyer="Inscrire le résultat"
            compact
          />
        </details>
      ) : null}
      {a.confier ? (
        <details className="ref-d">
          <summary>Confier à un laboratoire partenaire</summary>
          {a.confier.laboratoires.length ? (
            <Formulaire
              action={confierAnalyseAction}
              champs={[
                { nom: "laboratoire_id", libelle: "Laboratoire", type: "choix", options: a.confier.laboratoires.map((l) => ({ code: l.id, libelle: l.nom })), vide: "Choisir", requis: true },
                { nom: "reponse_attendue", libelle: "Réponse attendue le", type: "date", requis: true },
              ]}
              cache={{ numero }}
              envoyer="Confier l'analyse"
              compact
            />
          ) : (
            <p className="v-help">Aucun laboratoire partenaire au référentiel : inscrivez-le (Référentiels → Organisations, type « laboratoire »), avec ses représentants.</p>
          )}
        </details>
      ) : null}
      {a.ranger ? (
        <details className="ref-d">
          <summary>{x.emplacement ? "Changer d'emplacement" : "Ranger les échantillons"}</summary>
          <Formulaire
            action={rangerEchantillonsAction}
            champs={[{ nom: "emplacement", libelle: "Emplacement", requis: true, exemple: "Armoire B1, chambre froide…", max: 120 }]}
            valeurs={{ emplacement: x.emplacement ?? "" }}
            cache={{ numero }}
            envoyer="Enregistrer l'emplacement"
            compact
          />
        </details>
      ) : null}

      <div className="v-kicker" style={{ marginTop: 14 }}>
        Certificat et pièces de l&apos;analyse
      </div>
      <PiecesDossier
        objet="analyse_laboratoire"
        numero={numero}
        pieces={a.pieces}
        peutDeposer={a.peutDeposer}
        vue="agent"
        pays={pays}
        partie={x.laboratoire ? "le laboratoire partenaire" : null}
        vide={x.laboratoire ? "Le certificat du laboratoire partenaire apparaîtra ici." : "Aucune pièce."}
      />
    </div>
  );
}

// ── Libération d'un lot (#6e) : l'analyse demandée au laboratoire ──────

export function EncartLot({ numero, l }: { numero: string; l: EtatLotDossier }) {
  return (
    <div className="enc-d-s">
      <div className="v-kicker">Analyse du lot</div>
      {l.analyses.length ? (
        <ul className="hm-v">
          {l.analyses.map((a) => (
            <li key={a.numero}>
              {a.resultat && a.rendue ? (
                <span className={`v-tag ${TAG_RESULTAT[a.resultat]}`}>{LIBELLES_RESULTAT[a.resultat]}</span>
              ) : (
                <span className={`v-tag ${TAG_ETAT_ANALYSE[a.etat]}`}>{LIBELLES_ETAT_ANALYSE[a.etat]}</span>
              )}
              <span>
                <Link className="lien nw" href={`/dossiers/${a.numero}`}>
                  {a.numero}
                </Link>
                {a.rendue ? " · résultat rendu" : " · au laboratoire"}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="v-help">
          Aucune analyse demandée : le lot peut être libéré sur revue du protocole résumé, ou analysé au laboratoire avant sa libération.
        </p>
      )}
      {l.attendue ? <p className="v-help">Le résultat rendu par le laboratoire fera avancer ce dossier : certificat si conforme, refus sinon.</p> : null}
      {l.demander ? (
        <details className="ref-d">
          <summary>Demander l&apos;analyse du lot</summary>
          <Formulaire
            action={demanderAnalyseLotAction}
            champs={[
              { nom: "echantillons", libelle: "Échantillons", requis: true, max: 4 },
              { nom: "essais", libelle: "Essais demandés", type: "zone", requis: true, max: 2000, large: true, exemple: "Identification, teneur, stérilité, endotoxines." },
            ]}
            valeurs={{ echantillons: "1" }}
            cache={{ numero }}
            envoyer="Demander l'analyse"
            compact
          />
        </details>
      ) : null}
    </div>
  );
}
