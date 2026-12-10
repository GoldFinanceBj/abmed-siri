import Link from "next/link";
import { notFound } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { ChoixType, FormulaireOuverture } from "@/composants/demarches/ouverture";
import { listesDuType } from "@/composants/homologation/champs";
import { Icone } from "@/composants/icones";
import { exigerCompte, peutOuvrirDemarche } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { paysCourant } from "@/lib/requete-pays";
import { choixDemarche, typesOuverts } from "@/modules/demarches/demarches";
import { ECRANS, fonctionDuSlug } from "@/modules/demarches/regles";
import { nomenclatures } from "@/modules/referentiels/referentiels";

// Ouverture d'une démarche à l'agence : pour un demandeur (reçue sur papier)
// ou d'office (prélèvement, analyse, texte). Tous les types de la fonction,
// en ligne ou non.

export async function generateMetadata({ params }: { params: Promise<{ fn: string }> }) {
  const f = fonctionDuSlug((await params).fn);
  return { title: `Ouvrir une démarche${f ? ` · ${ECRANS[f].court}` : ""} · SIRI` };
}

export default async function OuvrirDemarche({ params, searchParams }: { params: Promise<{ fn: string }>; searchParams: Promise<{ type?: string }> }) {
  const compte = await exigerCompte("agents");
  const f = fonctionDuSlug((await params).fn);
  if (!f || !peutOuvrirDemarche(compte, f)) notFound();
  const e = ECRANS[f];
  const chemin = `/fonctions/${e.slug}/ouvrir`;
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const q = await searchParams;
  const { version, types } = await typesOuverts(sql, compte, f);
  const choisi = q.type ? types.find((x) => x.type.code === q.type && !x.ferme && x.mode) : undefined;

  let contenu: React.ReactNode;
  if (!version) {
    contenu = (
      <div className="vide-c">
        <Icone n="horloge" s={28} w={2} />
        <b>Les types de démarches ne sont pas publiés</b>
        <span className="v-help">Publiez-les (Paramétrage → Démarches des autres fonctions) : les formulaires, les pièces et les circuits en viennent.</span>
      </div>
    );
  } else if (!types.length) {
    contenu = (
      <div className="vide-c">
        <Icone n={e.icone} s={28} w={2} />
        <b>Aucun type de démarche pour cette fonction</b>
        <span className="v-help">Ajoutez-en dans Paramétrage → Démarches des autres fonctions.</span>
      </div>
    );
  } else if (!choisi?.mode) {
    contenu = (
      <>
        <h2 className="v-h2">Quelle démarche ?</h2>
        <p className="v-help" style={{ margin: 0 }}>
          Les types de la version {version.numero} des réglages, y compris ceux qui ne se déposent pas en ligne.
        </p>
        <ChoixType types={types} chemin={chemin} parFonction={false} />
      </>
    );
  } else {
    const [choix, n] = await Promise.all([choixDemarche(sql, compte), nomenclatures(sql, listesDuType(choisi.type))]);
    contenu = <FormulaireOuverture choisi={{ ...choisi, mode: choisi.mode }} choix={choix} nomenclatures={n} portail={false} annuler={chemin} />;
  }

  return (
    <Coquille compte={compte} pays={infos} actif={`/fonctions/${e.slug}`} groupe="Autres fonctions" titre="Ouvrir une démarche">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href={`/fonctions/${e.slug}`} className="lien">
              {e.titre}
            </Link>
          </div>
          <h1 className="titre">{choisi ? choisi.type.libelle : "Ouvrir une démarche"}</h1>
        </div>
      </div>
      {contenu}
    </Coquille>
  );
}
