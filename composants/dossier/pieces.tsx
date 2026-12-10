import type { CSSProperties } from "react";
import { DepotPiece } from "@/composants/dossier/depot";
import { Icone } from "@/composants/icones";
import { formatHorodatage, formatTaille } from "@/lib/format";
import type { Pays } from "@/lib/pays";
import type { Piece, VersionPiece } from "@/modules/ged/pieces";
import { extension } from "@/modules/ged/regles";

// Les pièces d'un dossier : une carte par pièce (dernière version en tête,
// versions précédentes dépliables). Une version se télécharge une fois
// déclarée saine par l'antivirus. Le demandeur ne voit que les pièces
// partagées, et l'agence sous son nom, jamais celui des agents.

const i = (n: number) => ({ "--i": n }) as CSSProperties;

function Analyse({ v }: { v: VersionPiece }) {
  switch (v.analyse) {
    case "en_attente":
      return <span className="v-tag t-cours">Analyse antivirus en cours</span>;
    case "infectee":
      return <span className="v-tag t-alerte">Bloqué par l&apos;antivirus</span>;
    case "non_analysee":
      return <span className="v-tag t-warn">Non analysé</span>;
    default:
      return null;
  }
}

function Telecharger({ v, petit }: { v: VersionPiece; petit?: boolean }) {
  if (!v.telechargeable) return <Analyse v={v} />;
  return (
    <a className={petit ? "pc-l" : "v-btn ghost sm"} href={`/api/pieces/versions/${v.id}`} rel="noopener">
      <Icone n="telecharger" s={15} w={2} />
      {petit ? `v${v.numero}` : "Télécharger"}
    </a>
  );
}

export function PiecesDossier({
  objet = "dossier",
  numero,
  pieces,
  peutDeposer,
  vue,
  pays,
  partie = "le demandeur",
  vide = "Aucune pièce sur ce dossier.",
}: {
  /** Un dossier, un rapport périodique (PSUR) ou un indicateur GBT. */
  objet?: "dossier" | "rapport_periodique" | "indicateur_gbt" | "analyse_laboratoire";
  numero: string;
  pieces: Piece[];
  peutDeposer: boolean;
  vue: "agent" | "usager";
  pays: Pays;
  /** Côté usager : « le demandeur », « le titulaire » ; null : pièces internes à l'agence. */
  partie?: string | null;
  vide?: string;
}) {
  const auteur = (v: VersionPiece) => (vue === "usager" ? (v.deposeeParEspace === "agents" ? pays.agence : "Vous") : v.deposeePar);
  return (
    <div className="pcs">
      {peutDeposer ? <DepotPiece objet={objet} numero={numero} agent={vue === "agent"} partie={partie} /> : null}
      {!pieces.length ? <p className="v-help">{vide}</p> : null}
      <div className="docs pcs-g">
        {pieces.map((p, k) => {
          const [v, ...anciennes] = p.versions;
          return (
            <article className={`doc-k pc${v!.analyse === "infectee" ? " ko" : ""}`} key={p.id} style={i(k)}>
              <div className="doc-v" aria-hidden>
                <div className="doc-pg">
                  <i />
                  <i />
                  <i />
                  <i />
                  <i />
                </div>
                <span className="doc-x">{extension(v!.nom).toUpperCase() || "FICHIER"}</span>
              </div>
              <div className="doc-n">{p.libelle}</div>
              <div className="v-help pc-m" title={v!.nom}>
                v{v!.numero} · {v!.nom}
              </div>
              <div className="v-help">
                {formatTaille(v!.taille)} · {formatHorodatage(v!.deposeeLe, pays.fuseau)}
                <br />
                par {auteur(v!)}
              </div>
              {vue === "agent" && partie !== null ? (
                <span className={`v-tag ${p.visibilite === "interne" ? "t-neutre" : "t-reserve"}`}>
                  {p.visibilite === "interne" ? "Agence seulement" : `Partagée avec ${partie}`}
                </span>
              ) : null}
              <div className="pc-a">
                <Telecharger v={v!} />
              </div>
              <div className="v-help pc-h" title={`Empreinte SHA-256 : ${v!.sha256}`}>
                SHA-256 {v!.sha256.slice(0, 12)}…
              </div>
              {anciennes.length ? (
                <details className="pc-d">
                  <summary>
                    {anciennes.length === 1 ? "Version précédente" : `${anciennes.length} versions précédentes`}
                  </summary>
                  <ul>
                    {anciennes.map((a) => (
                      <li key={a.id}>
                        <Telecharger v={a} petit />
                        <span className="v-help">
                          {formatHorodatage(a.deposeeLe, pays.fuseau)} · {auteur(a)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {p.versionnable ? <DepotPiece objet={objet} numero={numero} pieceId={p.id} agent={vue === "agent"} intitule={p.libelle} partie={partie} /> : null}
            </article>
          );
        })}
      </div>
      <p className="v-help">
        Une version déposée ne se modifie plus : on en dépose une nouvelle. Chaque fichier est contrôlé par l&apos;antivirus et identifié par son
        empreinte SHA-256 ; chaque téléchargement est journalisé.
      </p>
    </div>
  );
}
