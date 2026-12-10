import Link from "next/link";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { paiementsDuCompte } from "@/modules/homologation/portail";

export const metadata = { title: "Paiements · SIRI" };

// Redevances et pénalités des demandes que le compte suit, réglées en ligne
// ou à l'agence (quittance), avec leur référence rapprochée du dossier.

const CANAUX = { pnsp: "En ligne", hors_plateforme: "À l'agence (quittance)", simulation: "Simulation (développement)" } as const;
const ETATS = {
  paye: { libelle: "Réglé", classe: "t-fait" },
  attendu: { libelle: "En attente", classe: "t-cours" },
  echec: { libelle: "Échec", classe: "t-alerte" },
  annule: { libelle: "Annulé", classe: "t-neutre" },
} as const;

export default async function Paiements() {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const paiements = await paiementsDuCompte(base(pays), compte.id);
  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/paiements" groupe="Mon espace" titre="Paiements">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Redevances et pénalités</div>
          <h1 className="titre">Paiements</h1>
        </div>
      </div>
      {paiements.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Date</th>
                <th>Dossier</th>
                <th>Montant (FCFA)</th>
                <th>Référence</th>
                <th>Canal</th>
                <th>État</th>
              </tr>
            </thead>
            <tbody>
              {paiements.map((p) => (
                <tr key={p.id}>
                  <td className="nw" data-l="Date">{formatHorodatage(p.paye_le ?? p.cree_le, infos.fuseau)}</td>
                  <td data-l="Dossier">
                    <Link href={`/mon-espace/${p.numero}`} className="t-dos t-lien">
                      <b>{p.numero}</b>
                      <span>
                        {p.objet === "penalite" ? "Pénalité · " : ""}
                        {p.objet_dossier}
                      </span>
                    </Link>
                  </td>
                  <td className="nw v-num" data-l="Montant">{p.montant.toLocaleString("fr-FR")}</td>
                  <td className="nw" data-l="Référence">{p.reference}</td>
                  <td data-l="Canal">{CANAUX[p.canal]}</td>
                  <td data-l="État">
                    <span className={`v-tag ${ETATS[p.statut].classe}`}>{ETATS[p.statut].libelle}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="carte" s={28} w={2} />
          <b>Aucun paiement</b>
          <span className="v-help">Les redevances réglées pour vos demandes apparaîtront ici, avec leur référence.</span>
        </div>
      )}
    </Coquille>
  );
}
