import Link from "next/link";
import { detacherEigAction, gesteEssaiAction, rattacherEigAction } from "@/app/actions/essais";
import { Formulaire } from "@/composants/formulaire";
import { formatDate, formatHorodatage } from "@/lib/format";
import type { Pays } from "@/lib/pays";
import type { EtatEssaiDossier, FicheEssai } from "@/modules/demarches/essais";
import { slugCas } from "@/modules/vigilance/cas-regles";
import {
  GESTES_ESSAI,
  LIBELLES_EVENEMENT_ESSAI,
  LIBELLES_STATUT_ESSAI,
  TONS_STATUT_ESSAI,
  type NatureEvenementEssai,
} from "@/modules/demarches/essais-regles";

// L'essai d'un dossier d'essai clinique (lot 6, #6d) : sa fiche au registre,
// son histoire (autorisation, modifications, suspensions, rapport final),
// les événements indésirables graves rattachés et, pour qui tient le
// registre, les gestes (suspendre, lever la suspension, retirer).

const TON_EVENEMENT: Record<NatureEvenementEssai, string> = {
  autorisation: "t-fait",
  modification: "t-cours",
  suspension: "t-warn",
  reprise: "t-fait",
  retrait: "t-alerte",
  rapport_final: "t-fait",
};

function resumeEvenement(v: FicheEssai["evenements"][number]): string | null {
  const d = v.details;
  if (v.nature === "modification" && typeof d.objet === "string") return d.objet;
  if (v.nature === "rapport_final" && typeof d.termine_le === "string") return `Essai terminé le ${formatDate(d.termine_le)}.`;
  return v.motif;
}

export function EncartEssai({ numero, e, agent, pays }: { numero: string; e: EtatEssaiDossier; agent: boolean; pays: Pays }) {
  const f = e.fiche;
  const dossier = (n: string) => (agent ? `/dossiers/${n}` : `/mon-espace/${n}`);
  if (!f) {
    if (e.relation === "inscrit") return null;
    return (
      <div className="enc-d-s">
        <div className="v-kicker">Essai visé</div>
        <p className="v-help">
          {e.nomme
            ? `L'essai nommé au formulaire (« ${e.nomme} ») n'est pas au registre pour ce promoteur : la décision fera choisir l'essai.`
            : "Le formulaire ne nomme pas l'essai : la décision fera choisir l'essai parmi ceux du promoteur."}
        </p>
      </div>
    );
  }
  const quand = (d: Date) => formatHorodatage(d, pays.fuseau);
  const actifs = f.eig.filter((g) => !g.detache);
  return (
    <div className="enc-d-s">
      <div className="v-kicker">{e.relation === "inscrit" ? "Essai au registre" : "Essai visé"}</div>
      <p style={{ margin: "4px 0 8px" }}>
        <b className="nw">{f.numero}</b> <span className={`v-tag ${TONS_STATUT_ESSAI[f.statut]}`}>{LIBELLES_STATUT_ESSAI[f.statut]}</span>
        {f.urgence ? (
          <>
            {" "}
            <span className="v-tag t-reserve">Autorisation en urgence</span>
          </>
        ) : null}
      </p>
      <dl className="defs-l">
        <dt>Titre</dt>
        <dd>
          <span>
            {f.titre}
            {f.titrePublic ? <small className="v-help" style={{ display: "block" }}>Au registre public : {f.titrePublic}</small> : null}
          </span>
        </dd>
        <dt>Promoteur</dt>
        <dd>{f.promoteur}</dd>
        <dt>Phase</dt>
        <dd>Phase {f.phase}</dd>
        <dt>Produit</dt>
        <dd>
          <span>
            {f.produit}
            {f.pathologie ? ` · ${f.pathologie}` : ""}
          </span>
        </dd>
        <dt>Participants</dt>
        <dd>{f.participants.toLocaleString("fr-FR")}</dd>
        <dt>Sites</dt>
        <dd style={{ whiteSpace: "pre-line" }}>{f.sites}</dd>
        {f.investigateur ? (
          <>
            <dt>Investigateur</dt>
            <dd>{f.investigateur}</dd>
          </>
        ) : null}
        <dt>Autorisé le</dt>
        <dd>
          <span>
            {formatDate(f.autoriseLe)}
            {f.finPrevue ? `, fin prévue le ${formatDate(f.finPrevue)}` : ""}
            {e.relation === "vise" ? (
              <>
                {" "}
                · <Link className="lien" href={dossier(f.dossier)}>{f.dossier}</Link>
              </>
            ) : null}
          </span>
        </dd>
        {f.conditions ? (
          <>
            <dt>Conditions</dt>
            <dd style={{ whiteSpace: "pre-line" }}>{f.conditions}</dd>
          </>
        ) : null}
        {f.resultats ? (
          <>
            <dt>Résultats</dt>
            <dd style={{ whiteSpace: "pre-line" }}>{f.resultats}</dd>
          </>
        ) : null}
      </dl>

      <details className="ref-d" open={f.evenements.length > 1}>
        <summary>Histoire de l&apos;essai ({f.evenements.length})</summary>
        <ul className="hm-v">
          {f.evenements.map((v, i) => {
            const r = resumeEvenement(v);
            return (
              <li key={i}>
                <span className={`v-tag ${TON_EVENEMENT[v.nature]}`}>{LIBELLES_EVENEMENT_ESSAI[v.nature]}</span>
                <span>
                  <b>{formatDate(v.le)}</b>
                  {r ? ` · ${r}` : ""}
                  {v.dossier || v.par ? <br /> : null}
                  <small className="v-help">
                    {v.dossier ? (
                      <Link className="lien" href={dossier(v.dossier)}>
                        {v.dossier}
                      </Link>
                    ) : null}
                    {v.dossier && v.par ? " · " : null}
                    {v.par ? `par ${v.par}` : null}
                  </small>
                </span>
              </li>
            );
          })}
        </ul>
      </details>

      {agent ? (
        <>
          <div className="v-kicker" style={{ marginTop: 14 }}>
            Événements indésirables graves ({actifs.length})
          </div>
          {f.eig.length ? (
            <div className="tab-w">
              <table className="t">
                <thead>
                  <tr>
                    <th scope="col">Cas</th>
                    <th scope="col">Rattaché</th>
                    {e.tenir ? <th scope="col"><span className="sr">Gestes</span></th> : null}
                  </tr>
                </thead>
                <tbody>
                  {f.eig.map((g) => (
                    <tr key={g.id} className={g.detache ? "v-muted" : undefined}>
                      <td>
                        <Link className="lien nw" href={`/vigilance/cas/${slugCas(g.cas)}`}>
                          {g.cas}
                        </Link>
                        {g.grave ? (
                          <>
                            {" "}
                            <span className="v-tag t-alerte">Grave</span>
                          </>
                        ) : null}
                      </td>
                      <td>
                        <small>
                          {quand(g.rattacheLe)} par {g.par}
                          {g.detache ? (
                            <span style={{ display: "block" }}>
                              Détaché le {quand(g.detache.le)} par {g.detache.par} — {g.detache.motif}
                            </span>
                          ) : null}
                        </small>
                      </td>
                      {e.tenir ? (
                        <td>
                          {g.detache ? null : (
                            <details className="ref-d">
                              <summary>Détacher</summary>
                              <Formulaire
                                action={detacherEigAction}
                                champs={[{ nom: "motif", libelle: "Motif", type: "zone", requis: true, max: 1000, large: true, exemple: "Cas rattaché par erreur : patient hors essai." }]}
                                cache={{ numero, eig: g.id }}
                                envoyer="Détacher le cas"
                                compact
                              />
                            </details>
                          )}
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="v-help">Aucun cas de vigilance rattaché à cet essai.</p>
          )}
          {e.tenir && f.statut !== "termine" && f.statut !== "retire" ? (
            <details className="ref-d">
              <summary>Rattacher un événement indésirable grave</summary>
              <Formulaire
                action={rattacherEigAction}
                champs={[{ nom: "cas", libelle: "Numéro du cas de vigilance", requis: true, exemple: "VIG 2026-0012", max: 30 }]}
                cache={{ numero, essai: f.id }}
                envoyer="Rattacher le cas"
                compact
              />
            </details>
          ) : null}
        </>
      ) : null}

      {e.gestes.map((g) => (
        <details className="ref-d" key={g}>
          <summary>{GESTES_ESSAI[g].libelle}</summary>
          <Formulaire
            action={gesteEssaiAction}
            champs={[
              { nom: "le", libelle: "Date d'effet", type: "date", requis: true },
              { nom: "motif", libelle: "Motif", type: "zone", requis: true, max: 2000, large: true, aide: "Transmis au promoteur et inscrit dans l'histoire de l'essai." },
            ]}
            cache={{ numero, essai: f.id, geste: g }}
            envoyer={GESTES_ESSAI[g].libelle}
            compact
          />
        </details>
      ))}
    </div>
  );
}
