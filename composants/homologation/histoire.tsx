import Link from "next/link";
import { formatDate } from "@/lib/format";
import { montantEnClair } from "@/modules/homologation/regles";
import type { Histoire } from "@/modules/homologation/vie";

// Histoire d'une autorisation, sous sa fiche : chaque changement daté, ce
// qu'il a fait, l'acte signé qui le fonde et le dossier d'où il vient.

const TAG: Record<string, string> = {
  delivrance: "t-fait",
  renouvellement: "t-fait",
  variation: "t-cours",
  prix: "t-cours",
  suspension: "t-warn",
  retrait: "t-alerte",
  levee: "t-fait",
  fin_suspension: "t-fait",
  expiration: "t-warn",
  saisie: "t-neutre",
};

export function PrixEnVigueur({ h }: { h: Histoire | undefined }) {
  if (!h?.prix) return null;
  return (
    <>
      <dt>Prix grossiste HT</dt>
      <dd>
        {montantEnClair(h.prix.montant)} <small>depuis le {formatDate(h.prix.du)}</small>
      </dd>
    </>
  );
}

export function HistoireAutorisation({ h, espace }: { h: Histoire | undefined; espace: "agents" | "usagers" }) {
  if (!h?.lignes.length) return null;
  const dossier = (n: string) => (espace === "agents" ? `/dossiers/${n}` : `/mon-espace/${n}`);
  return (
    <details className="ref-d">
      <summary>{h.lignes.length > 1 ? `Historique (${h.lignes.length})` : "Historique"}</summary>
      <ul className="hm-v">
        {h.lignes.map((l) => (
          <li key={l.id}>
            <span className={`v-tag ${TAG[l.nature] ?? "t-neutre"}`}>{l.libelle}</span>
            <span>
              <b>{formatDate(l.le)}</b> · {l.resume}
              {l.motif ? <small className="v-help"> — {l.motif}</small> : null}
              <br />
              <small className="v-help">
                {l.acte ? (
                  espace === "agents" ? (
                    <a className="lien" href={`/api/documents/${l.acte.documentId}`} target="_blank" rel="noreferrer">
                      {l.acte.numero}
                    </a>
                  ) : (
                    l.acte.numero
                  )
                ) : null}
                {l.acte && l.dossier ? " · " : null}
                {l.dossier ? (
                  <Link className="lien" href={dossier(l.dossier)}>
                    {l.dossier}
                  </Link>
                ) : null}
                {l.par ? `${l.acte || l.dossier ? " · " : ""}par ${l.par}` : null}
              </small>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
