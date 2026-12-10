import Link from "next/link";
import { Coquille } from "@/composants/coquille";
import { ChoixType, FormulaireOuverture } from "@/composants/demarches/ouverture";
import { listesDuType } from "@/composants/homologation/champs";
import { Icone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { paysCourant } from "@/lib/requete-pays";
import { choixDemarche, typesOuverts } from "@/modules/demarches/demarches";
import { ECRANS } from "@/modules/demarches/regles";
import { nomenclatures } from "@/modules/referentiels/referentiels";

export const metadata = { title: "Autres démarches · SIRI" };

// Démarches des autres fonctions, au portail : les types que l'agence a
// ouverts en ligne, groupés par fonction ; puis le formulaire du type
// choisi. La démarche naît avec son numéro ; pièces et dépôt se font sur sa
// page (Mes demandes).

const CHEMIN = "/mon-espace/demarches";

export default async function AutresDemarches({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const q = await searchParams;
  const { types } = await typesOuverts(sql, compte);
  const choisi = q.type ? types.find((x) => x.type.code === q.type && !x.ferme && x.mode === "depot") : undefined;

  let contenu: React.ReactNode;
  if (!types.length) {
    contenu = (
      <div className="vide-c">
        <Icone n="flux" s={28} w={2} />
        <b>Aucune démarche en ligne pour le moment</b>
        <span className="v-help">L&apos;{infos.agence} ouvrira ici, une à une, les démarches qui se font en ligne. Les autres se déposent à ses guichets.</span>
      </div>
    );
  } else if (!choisi?.mode) {
    contenu = <ChoixType types={types} chemin={CHEMIN} parFonction />;
  } else {
    const [choix, n] = await Promise.all([choixDemarche(sql, compte), nomenclatures(sql, listesDuType(choisi.type))]);
    contenu = <FormulaireOuverture choisi={{ ...choisi, mode: choisi.mode }} choix={choix} nomenclatures={n} portail annuler={CHEMIN} />;
  }

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Mon espace" titre="Autres démarches">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            {choisi ? (
              <Link href={CHEMIN} className="lien">
                Autres démarches · {ECRANS[choisi.type.fonction].titre}
              </Link>
            ) : (
              "Portail des usagers"
            )}
          </div>
          <h1 className="titre">{choisi ? choisi.type.libelle : "Autres démarches"}</h1>
        </div>
      </div>
      {choisi ? null : (
        <p className="v-help par-i">
          Licences et établissements, importations, réclamations sur la qualité, essais cliniques, libération de lots… Choisissez la démarche : elle
          reçoit son numéro, vous joignez les pièces, puis vous la déposez. Elle apparaît ensuite dans{" "}
          <Link href="/mon-espace" className="lien">
            Mes demandes
          </Link>
          .
        </p>
      )}
      {contenu}
    </Coquille>
  );
}
