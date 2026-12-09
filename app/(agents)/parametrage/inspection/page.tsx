import Link from "next/link";
import { notFound } from "next/navigation";
import {
  abandonnerBrouillonInspectionAction,
  ouvrirBrouillonInspectionAction,
  publierBrouillonInspectionAction,
} from "@/app/actions/inspection-parametrage";
import { Coquille } from "@/composants/coquille";
import { BoutonAction } from "@/composants/formulaire";
import { EditeurInspection } from "@/composants/parametrage/editeur-inspection";
import { lien, prm, type Params } from "@/composants/referentiels/commun";
import { exigerCompte, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatHorodatage, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { controlerBrouillon, etatParametrage } from "@/modules/inspection/parametrage";
import { rubriquesModifiees, schemaParametre } from "@/modules/inspection/regles";

export const metadata = { title: "Grilles d'inspection · SIRI" };

const CHEMIN = "/parametrage/inspection";
const FAITS: Record<string, string> = {
  brouillon: "Brouillon ouvert. Rien ne change pour les missions tant qu'il n'est pas publié.",
  abandon: "Brouillon abandonné, inscrit au journal. La version en vigueur reste inchangée.",
};

export default async function InspectionParametragePage({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "parametrage.inspection")) notFound();
  const p = await searchParams;
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const [etat, listes, circuits] = await Promise.all([
    etatParametrage(sql),
    sql<{ liste: string; code: string; libelle: string; actif: boolean }[]>`
      select liste, code, libelle, actif from nomenclature
      where liste in ('categorie_etablissement', 'type_inspection') order by ordre, libelle`,
    sql<{ code: string; libelle: string }[]>`select code, libelle from circuit where fonction = 'ri' order by libelle`,
  ]);
  const { enVigueur, brouillon } = etat;
  const voirVigueur = prm(p, "v") === "vigueur" || !brouillon;
  const controle = brouillon ? await controlerBrouillon(sql, brouillon.contenu) : null;
  const lu = brouillon ? schemaParametre.safeParse(brouillon.contenu) : null;
  const contenu = voirVigueur ? enVigueur?.parametre : lu?.success ? lu.data : null;
  const rubriques = lu?.success && enVigueur ? rubriquesModifiees(enVigueur.parametre, lu.data) : null;
  const fait = prm(p, "fait");
  const banniere =
    fait === "publie"
      ? `Version ${prm(p, "n") ?? ""} publiée, inscrite au journal : elle s'applique aux missions programmées désormais ; les autres gardent leur version.`
      : fait
        ? FAITS[fait]
        : undefined;

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Paramétrage" titre="Grilles d'inspection">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Paramétrage · inspection</div>
          <h1 className="titre">Grilles d&apos;inspection</h1>
          <p className="v-help">Grilles par catégorie d&apos;établissement, règle de conclusion, arbre de gravité, délais et barèmes. Une mission garde la version sous laquelle elle a été programmée.</p>
        </div>
        {!brouillon ? (
          <BoutonAction action={ouvrirBrouillonInspectionAction} cache={{}} libelle={enVigueur ? "Modifier les réglages" : "Préparer les réglages"} classe="v-btn" />
        ) : null}
      </div>
      {brouillon || enVigueur ? (
        <div className="chips ref-f" aria-label="Version affichée">
          {enVigueur ? (
            <Link className="chip" href={lien(CHEMIN, { v: "vigueur" })} aria-pressed={voirVigueur} scroll={false}>
              En vigueur · version {enVigueur.numero}
            </Link>
          ) : null}
          {brouillon ? (
            <Link className="chip" href={CHEMIN} aria-pressed={!voirVigueur} scroll={false}>
              Brouillon · version {brouillon.numero}
            </Link>
          ) : null}
        </div>
      ) : null}
      {banniere ? (
        <p className="frm-ok par-ok" role="status">
          {banniere}
        </p>
      ) : null}

      {brouillon && controle && !voirVigueur ? (
        <section className="v-card par-s ins-etat">
          <h2 className="cal-h">Brouillon · version {brouillon.numero}</h2>
          {rubriques ? (
            <p className="v-help">{rubriques.length ? `Modifié par rapport à la version ${enVigueur!.numero} : ${rubriques.join(", ")}.` : `Identique à la version ${enVigueur!.numero}.`}</p>
          ) : (
            <p className="v-help">Première version : elle part de l&apos;exemple de la maquette (valeurs fictives). Relisez chaque rubrique avec l&apos;agence avant de publier.</p>
          )}
          {controle.erreurs.length ? (
            <>
              <p className="frm-e">{pluriel(controle.erreurs.length, "point à corriger", "points à corriger")} avant publication :</p>
              <ul className="cir-l crit">
                {controle.erreurs.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </>
          ) : (
            <p className="frm-ok">Le brouillon enregistré est complet : il peut être publié.</p>
          )}
          {controle.avertissements.length ? (
            <>
              <p className="v-help">À savoir (ne bloque pas la publication) :</p>
              <ul className="cir-l warn">
                {controle.avertissements.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </>
          ) : null}
          <div className="cir-p">
            {controle.erreurs.length ? null : (
              <BoutonAction action={publierBrouillonInspectionAction} cache={{ numero: String(brouillon.numero) }} libelle={`Publier la version ${brouillon.numero}`} classe="v-btn" />
            )}
            <BoutonAction action={abandonnerBrouillonInspectionAction} cache={{ numero: String(brouillon.numero) }} libelle="Abandonner le brouillon" />
          </div>
          <p className="v-help">
            {controle.erreurs.length
              ? "Corrigez ces points dans les rubriques ci-dessous, enregistrez le brouillon : le bouton de publication apparaît alors."
              : "Seule la version enregistrée est publiée : enregistrez vos dernières modifications avant de publier."}
          </p>
        </section>
      ) : null}

      {contenu ? (
        <EditeurInspection
          key={voirVigueur ? `v${enVigueur?.numero}` : `b${brouillon?.numero}`}
          initial={contenu}
          numero={voirVigueur ? null : (brouillon?.numero ?? null)}
          categories={listes.filter((x) => x.liste === "categorie_etablissement")}
          types={listes.filter((x) => x.liste === "type_inspection" && x.actif)}
          circuits={circuits}
        />
      ) : brouillon && !voirVigueur ? (
        <div className="vide-c">
          <b>Brouillon illisible</b>
          <span className="v-help">Abandonnez-le, puis ouvrez-en un autre.</span>
        </div>
      ) : (
        <div className="vide-c">
          <b>Aucun réglage publié</b>
          <span className="v-help">
            « Préparer les réglages » ouvre un brouillon à partir de l&apos;exemple de la maquette (valeurs fictives) : grilles, seuils, conclusions, questions et délais
            sont à relire avec l&apos;agence avant publication. Sans réglages publiés, aucune mission ne peut être programmée.
          </span>
        </div>
      )}

      {etat.historique.length ? (
        <section className="v-card par-s ins-hist">
          <h2 className="cal-h">Versions</h2>
          <ul className="cir-v">
            {etat.historique.map((v) => (
              <li key={v.numero}>
                <span>
                  <b>Version {v.numero}</b>
                  <small>
                    Publiée le {v.publiee_le ? formatHorodatage(v.publiee_le, infos.fuseau) : "—"}
                    {v.publie_par ? ` par ${v.publie_par}` : ""}
                  </small>
                </span>
                <span className={`v-tag ${v.statut === "publiee" ? "t-fait" : "t-neutre"}`}>{v.statut === "publiee" ? "En vigueur" : "Remplacée"}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </Coquille>
  );
}
