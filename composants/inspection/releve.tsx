import Link from "next/link";
import type { ReactNode } from "react";
import { Icone } from "@/composants/icones";
import { formatHorodatage, pluriel } from "@/lib/format";
import type { Grille } from "@/modules/inspection/regles";
import { LIBELLES_ETAT_DOCUMENT, LIBELLES_JALON, LIBELLES_PARTIE, NIVEAU_ETAT_DOCUMENT, type PartiePresence } from "@/modules/inspection/releve-regles";
import type { DocumentSite, ReleveEtablissement } from "@/modules/inspection/releve";

type Etablissement = { id: string; nom: string; categorie: string };

/** Le relevé synchronisé depuis les tablettes, établissement par établissement (lecture seule). */
export function ReleveTerrain({
  etablissements,
  grilles,
  releve,
  fuseau,
  relever,
}: {
  etablissements: Etablissement[];
  grilles: Record<string, Grille | undefined>;
  releve: Map<string, ReleveEtablissement>;
  fuseau: string;
  relever: boolean;
}) {
  const vide = releve.size === 0;
  return (
    <section className="v-card par-s">
      <div className="mis-ph">
        <h2 className="cal-h">Relevé de terrain</h2>
        {relever ? (
          <Link className="v-btn sm" href="/terrain">
            <Icone n="tablette" s={15} />
            Ouvrir sur la tablette
          </Link>
        ) : null}
      </div>
      {vide ? (
        <p className="v-help">
          Rien n&apos;est encore arrivé des tablettes. L&apos;équipe précharge la mission, relève hors connexion, puis synchronise : le relevé
          s&apos;affiche ici.
        </p>
      ) : (
        <ul className="rt">
          {etablissements.map((e) => {
            const r = releve.get(e.id);
            const g = grilles[e.categorie];
            const total = g?.points.length ?? 0;
            const c = r?.constats ?? [];
            const ecarts = { critique: 0, majeur: 0, mineur: 0 };
            for (const x of c) if (x.statut === "ecart" && x.gravite) ecarts[x.gravite]++;
            const conformes = c.filter((x) => x.statut === "conforme").length;
            const sansObjet = c.filter((x) => x.statut === "sans_objet").length;
            const tranches = c.reduce((n, x) => n + x.ecartees, 0);
            const photos = r?.photos.reduce((n, x) => n + x.n, 0) ?? 0;
            const bloquees = r?.photos.reduce((n, x) => n + x.bloquees, 0) ?? 0;
            const ouverture = r?.jalons.find((j) => j.jalon === "ouverture");
            const dernier = r?.jalons.at(-1);
            const sig = r?.signatures.at(-1);
            return (
              <li key={e.id}>
                <div className="rt-h">
                  <b>{e.nom}</b>
                  <span className={`v-tag ${dernier?.jalon === "cloture" ? "t-fait" : r ? "t-cours" : ""}`}>
                    {dernier ? LIBELLES_JALON[dernier.jalon] : "Pas commencé"}
                  </span>
                </div>
                {r ? (
                  <>
                    <div className="rt-n">
                      <span>
                        <b>{c.length}</b> / {total} points relevés
                      </span>
                      <span>
                        <b>{conformes}</b> conforme{conformes > 1 ? "s" : ""}
                      </span>
                      {ecarts.critique ? (
                        <span className="crit">
                          <b>{ecarts.critique}</b> critique{ecarts.critique > 1 ? "s" : ""}
                        </span>
                      ) : null}
                      {ecarts.majeur ? (
                        <span className="warn">
                          <b>{ecarts.majeur}</b> majeur{ecarts.majeur > 1 ? "s" : ""}
                        </span>
                      ) : null}
                      {ecarts.mineur ? (
                        <span>
                          <b>{ecarts.mineur}</b> mineur{ecarts.mineur > 1 ? "s" : ""}
                        </span>
                      ) : null}
                      {sansObjet ? (
                        <span>
                          <b>{sansObjet}</b> sans objet
                        </span>
                      ) : null}
                      <span>
                        <b>{photos}</b> photo{photos > 1 ? "s" : ""}
                      </span>
                    </div>
                    <span className="v-help">
                      {ouverture ? `Ouverture le ${formatHorodatage(ouverture.fait_le, fuseau)} par ${ouverture.par}` : "Ouverture non notée"}
                      {ouverture?.position
                        ? ` · position ${ouverture.position.latitude.toFixed(4)}, ${ouverture.position.longitude.toFixed(4)}${ouverture.position.precision ? ` (± ${ouverture.position.precision} m)` : ""}`
                        : ouverture?.refusee
                          ? " · position refusée sur la tablette"
                          : ""}
                    </span>
                    {sig ? (
                      <span className="v-help">
                        {sig.refus
                          ? `${sig.nom} (${sig.qualite}) a refusé de signer la clôture : ${sig.motif ?? "sans motif"}`
                          : `Clôture signée par ${sig.nom} (${sig.qualite}) le ${formatHorodatage(sig.signee_le, fuseau)}`}
                        {` · recueillie par ${sig.par}`}
                      </span>
                    ) : null}
                    {r.presences.length || r.documents.length ? (
                      <details className="rt-pd">
                        <summary className="v-help">{resumePresencesDocuments(r)}</summary>
                        <PresentsEtDocuments presences={r.presences} documents={r.documents} fuseau={fuseau} />
                      </details>
                    ) : null}
                    {tranches ? (
                      <span className="v-help">
                        {pluriel(tranches, "version")} écartée{tranches > 1 ? "s" : ""} après un conflit entre tablettes, conservée{tranches > 1 ? "s" : ""} au
                        relevé.
                      </span>
                    ) : null}
                    {bloquees ? <span className="frm-e">{pluriel(bloquees, "photo")} bloquée{bloquees > 1 ? "s" : ""} par l&apos;antivirus.</span> : null}
                  </>
                ) : (
                  <span className="v-help">Aucune donnée synchronisée pour cet établissement.</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="v-help">Le relevé s&apos;inscrit en ajout seul : une saisie corrigée sur la tablette crée une nouvelle version, l&apos;ancienne reste.</p>
    </section>
  );
}

const TAG_PARTIE: Record<PartiePresence, string> = { inspection: "t-cours", etablissement: "t-neutre", expert: "t-reserve", observateur: "t-warn" };

function resumePresencesDocuments(r: Pick<ReleveEtablissement, "presences" | "documents">): string {
  const ouv = r.presences.filter((x) => x.reunion === "ouverture").length;
  const clo = r.presences.filter((x) => x.reunion === "cloture").length;
  const refuses = r.documents.filter((d) => d.etat?.etat === "refuse").length;
  return [
    ouv ? `${pluriel(ouv, "présent")} à l'ouverture` : null,
    clo ? `${clo} à la clôture` : null,
    r.documents.length ? pluriel(r.documents.length, "document demandé", "documents demandés") : null,
    refuses ? `${refuses} accès refusé${refuses > 1 ? "s" : ""}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Liste de présence par réunion, puis documents demandés et leur état courant (relevé de terrain, rapport). */
export function PresentsEtDocuments({
  presences,
  documents,
  fuseau,
  refus,
}: {
  presences: ReleveEtablissement["presences"];
  documents: DocumentSite[];
  fuseau: string;
  /** Ce qu'on propose devant un accès refusé (le verser au rapport comme écart). */
  refus?: (d: DocumentSite) => ReactNode;
}) {
  const reunions = (["ouverture", "cloture"] as const).map((r) => [r, presences.filter((x) => x.reunion === r)] as const).filter(([, l]) => l.length);
  return (
    <div className="rt-pl">
      {reunions.map(([r, l]) => (
        <div key={r}>
          <div className="v-kicker">
            Présents à {r === "ouverture" ? "l'ouverture" : "la clôture"} · noté le {formatHorodatage(l[0]!.notee_le, fuseau)} par {l[0]!.par}
          </div>
          <ul className="rt-li">
            {l.map((x) => (
              <li key={x.id}>
                <span>
                  <b>{x.nom}</b>
                  <small>{x.qualite}</small>
                </span>
                <span className={`v-tag ${TAG_PARTIE[x.partie]}`}>{LIBELLES_PARTIE[x.partie]}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {documents.length ? (
        <div>
          <div className="v-kicker">Documents demandés sur site</div>
          <ul className="rt-li">
            {documents.map((d) => (
              <li key={d.id}>
                <span>
                  <b>{d.intitule}</b>
                  <small>
                    {" "}
                    demandé le {formatHorodatage(d.demande_le, fuseau)} par {d.par}
                    {d.etat ? ` · ${LIBELLES_ETAT_DOCUMENT[d.etat.etat].toLowerCase()} noté le ${formatHorodatage(d.etat.note_le, fuseau)}` : ""}
                  </small>
                  {d.etat?.observation ? <small className="rt-o">{d.etat.observation}</small> : null}
                  {d.etat?.etat === "refuse" && refus ? refus(d) : null}
                </span>
                {d.etat ? <span className={`v-tag ${NIVEAU_ETAT_DOCUMENT[d.etat.etat]}`}>{LIBELLES_ETAT_DOCUMENT[d.etat.etat]}</span> : <span className="v-tag t-neutre">En attente</span>}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
