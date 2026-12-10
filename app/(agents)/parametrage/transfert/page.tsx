import { notFound } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { ImportParametrage } from "@/composants/parametrage/import-parametrage";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { SECTIONS, sectionsPermises, type Section } from "@/modules/parametrage/transfert";

export const metadata = { title: "Export et import du paramétrage · SIRI" };

const CHEMIN = "/parametrage/transfert";

const UNITES: Record<Section, [string, string]> = {
  listes: ["élément de liste", "éléments de listes"],
  jours_feries: ["jour férié", "jours fériés"],
  directions: ["direction ou service", "directions et services"],
  roles: ["rôle", "rôles"],
  modeles: ["modèle (dernière version)", "modèles (dernière version)"],
  circuits: ["circuit (version en vigueur)", "circuits (version en vigueur)"],
  inspection: ["version en vigueur des réglages d'inspection", "versions en vigueur des réglages d'inspection"],
  homologation: ["version en vigueur des réglages de l'homologation", "versions en vigueur des réglages de l'homologation"],
  vigilance: ["version en vigueur des réglages de la vigilance", "versions en vigueur des réglages de la vigilance"],
  demarches: ["version en vigueur des types de démarches", "versions en vigueur des types de démarches"],
};

export default async function Transfert() {
  const compte = await exigerCompte("agents");
  const sections = sectionsPermises(compte);
  if (!sections.length) notFound();
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const [n] = await sql<Record<Section, number>[]>`
    select (select count(*) from nomenclature)::int as listes,
           (select count(*) from calendrier_ferie)::int as jours_feries,
           (select count(*) from direction)::int as directions,
           (select count(*) from role)::int as roles,
           (select count(*) from modele_document m where exists (select 1 from modele_version v where v.modele_id = m.id))::int as modeles,
           (select count(*) from circuit_version where statut = 'publiee')::int as circuits,
           (select count(*) from parametre_inspection where statut = 'publiee')::int as inspection,
           (select count(*) from parametre_homologation where statut = 'publiee')::int as homologation,
           (select count(*) from parametre_vigilance where statut = 'publiee')::int as vigilance,
           (select count(*) from parametre_demarches where statut = 'publiee')::int as demarches`;
  const autres = (Object.keys(SECTIONS) as Section[]).filter((s) => !sections.includes(s));

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Paramétrage" titre="Export et import">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Paramétrage sans code · d&apos;une instance à l&apos;autre</div>
          <h1 className="titre">Export et import</h1>
        </div>
      </div>
      <p className="v-help par-i">
        Un fichier ouvert (JSON) emporte le paramétrage : listes, jours fériés, organigramme, rôles et droits, modèles de documents,
        circuits et réglages des fonctions. Il fait passer un paramétrage éprouvé en recette à la production, ou sert de point de départ à une autre agence. Il ne
        contient ni compte, ni affectation, ni dossier.
      </p>
      <div className="cal-g">
        <section className="v-card par-s" aria-labelledby="imp-t">
          <h2 id="imp-t" className="cal-h">
            Importer un paramétrage
          </h2>
          <p className="v-help trf-i">
            L&apos;import ajoute ce qui manque et met à jour ce qui diffère ; il ne retire rien, sauf dans les listes des formulaires. Chaque élément
            passe les contrôles de son écran. Un aperçu montre tout avant d&apos;importer.
          </p>
          <ImportParametrage pays={pays} fuseau={infos.fuseau} />
        </section>
        <section className="v-card par-s" aria-labelledby="exp-t">
          <h2 id="exp-t" className="cal-h">
            Exporter le paramétrage
          </h2>
          <ul className="trf-l">
            {sections.map((s) => (
              <li key={s}>
                <b>{SECTIONS[s].libelle}</b>
                <small>{pluriel(n![s], ...UNITES[s])}</small>
              </li>
            ))}
          </ul>
          <a className="v-btn trf-b" href="/api/parametrage/export" download>
            <Icone n="telecharger" s={17} /> Télécharger le paramétrage
          </a>
          <p className="v-help">
            Le téléchargement est inscrit au journal, avec l&apos;empreinte SHA-256 du fichier, qui permet de vérifier qu&apos;il n&apos;a pas été modifié.
            {autres.length
              ? ` ${autres.map((s) => SECTIONS[s].libelle).join(", ")} : réservé${autres.length > 1 ? "s" : ""} à qui les paramètre.`
              : ""}
          </p>
        </section>
      </div>
    </Coquille>
  );
}
