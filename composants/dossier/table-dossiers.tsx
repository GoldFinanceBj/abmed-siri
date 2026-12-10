import Link from "next/link";
import { formatDate } from "@/lib/format";
import { situation } from "@/modules/circuits/corbeille";
import type { LigneDossier } from "@/modules/dossiers/liste";

// Table des dossiers (écran Dossiers, écran d'une fonction) : étape, qui
// l'a en main, échéance en jours ouvrés, date de dépôt.

const TAG = { crit: "t-alerte", warn: "t-warn", cours: "t-cours", neutre: "t-neutre", fait: "t-fait", reserve: "t-reserve" } as const;

export function TableDossiers({ liste, roles, jour, feries }: { liste: LigneDossier[]; roles: string[]; jour: string; feries: ReadonlySet<string> }) {
  return (
    <div className="v-card tab-w">
      <table className="t">
        <thead>
          <tr>
            <th>Dossier</th>
            <th>Étape</th>
            <th>Chez</th>
            <th>Échéance</th>
            <th>Déposé le</th>
          </tr>
        </thead>
        <tbody>
          {liste.map((d) => {
            const s = d.statut === "en_cours" ? situation(d.echeance, jour, feries) : null;
            const chez =
              d.statut !== "en_cours"
                ? "—"
                : d.acteur === "demandeur"
                  ? "Demandeur"
                  : d.attribueNom ?? (d.roleCode && roles.includes(d.roleCode) ? "Votre équipe" : "Autre équipe");
            return (
              <tr key={d.id} className="clic">
                <td>
                  <Link href={`/dossiers/${d.numero}`} className="t-dos t-lien">
                    <b>{d.numero}</b>
                    <span>{d.objet}</span>
                  </Link>
                </td>
                <td data-l="Étape">{d.statut === "abandonne" ? "Abandonné" : d.etapeLibelle}</td>
                <td className="nw" data-l="Chez">
                  {chez}
                </td>
                <td className="nw" data-l="Échéance">
                  {s ? <span className={`v-tag ${TAG[s.niveau]}`}>{s.reste}</span> : "—"}
                </td>
                <td className="nw" data-l="Déposé le">
                  {formatDate(d.dateDepot)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
