import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import type { Champ } from "@/composants/formulaire";
import { champsDuType, champsProduit, listesDuType } from "@/composants/homologation/champs";
import { PreparationDemande } from "@/composants/homologation/preparation";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { doublons, etatDemande, reglagePaiement, type EtatDemande } from "@/modules/homologation/depot";
import { surAutorisation } from "@/modules/homologation/depot-regles";
import { lignesSubstances, valeursFormulaire, valeursProduit } from "@/modules/homologation/saisie";
import { nomenclatures } from "@/modules/referentiels/referentiels";

export async function generateMetadata({ params }: { params: Promise<{ numero: string }> }) {
  return { title: `${(await params).numero} · préparation · SIRI` };
}

// Préparation d'une demande d'homologation au portail, avant son dépôt
// (composants/homologation/preparation.tsx). Une fois déposée, la demande vit
// sur la fiche du dossier (/mon-espace/[numero]).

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
      {fait === "ouverte" ? (
        <p className="frm-ok" role="status">
          Demande {e.numero} ouverte. Joignez les pièces, puis réglez la redevance et déposez.
        </p>
      ) : null}
      <PreparationDemande
        e={e}
        vue="usager"
        agence={infos.agence}
        fuseau={infos.fuseau}
        champs={champs}
        valeurs={valeurs}
        proches={proches}
        simulation={reglagePaiement().simulation}
        quittance={false}
      />
    </Coquille>
  );
}
