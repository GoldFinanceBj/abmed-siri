import Link from "next/link";
import { notFound } from "next/navigation";
import { enregistrerElementAction } from "@/app/actions/parametrage";
import { Coquille } from "@/composants/coquille";
import { Formulaire, type Champ } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { EnteteSaisie, lien, prm, type Params } from "@/composants/referentiels/commun";
import { Tiroir } from "@/composants/tiroir";
import { exigerCompte, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { LISTES, comptesListes, elementsDe, estListe, type Liste } from "@/modules/parametrage/listes";

export const metadata = { title: "Listes des formulaires · SIRI" };

const CHEMIN = "/parametrage/nomenclatures";

const champs = (nouveau: boolean): Champ[] => [
  { nom: "libelle", libelle: "Libellé", requis: true, max: 120, large: true, aide: "Tel qu'il apparaît dans les formulaires et sur les fiches." },
  ...(nouveau
    ? [
        {
          nom: "code",
          libelle: "Code",
          max: 40,
          span: 6,
          exemple: "Tiré du libellé s'il est vide",
          aide: "Ne change plus une fois enregistré : les fiches s'y rattachent.",
        } satisfies Champ,
      ]
    : []),
  { nom: "ordre", libelle: "Rang dans la liste", type: "decimal", max: 4, span: nouveau ? 6 : 4, aide: "Les plus petits d'abord." },
  {
    nom: "actif",
    libelle: "Proposé dans les formulaires",
    type: "case",
    large: true,
    aide: "Décoché, l'élément est retiré de la liste ; les fiches qui l'emploient le gardent.",
  },
];

export default async function Nomenclatures({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "parametrage.referentiels")) notFound();
  const p = await searchParams;
  const l = prm(p, "liste");
  const liste: Liste = estListe(l) ? l : "forme";
  const code = prm(p, "code");
  const vue = prm(p, "vue");
  const fait = prm(p, "fait");

  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const [elements, comptes] = await Promise.all([elementsDe(sql, liste), comptesListes(sql)]);
  const choisi = code ? elements.find((x) => x.code === code) : undefined;
  if (code && !choisi) notFound();
  const enregistre = fait ? elements.find((x) => x.code === fait) : undefined;
  const d = LISTES[liste];
  const fermer = lien(CHEMIN, { liste });
  const retires = elements.filter((x) => !x.actif).length;
  const rangSuivant = elements.reduce((m, x) => Math.max(m, x.ordre < 999 ? x.ordre : 0), 0) + 10;

  let tiroir: React.ReactNode = null;
  if (vue === "nouveau") {
    tiroir = (
      <Tiroir fermer={fermer} kicker={d.libelle} titre={`Ajouter une ${d.element}`}>
        <EnteteSaisie titre={`Ajouter à la liste « ${d.libelle} »`} aide={d.aide} />
        <Formulaire
          action={enregistrerElementAction}
          champs={champs(true)}
          valeurs={{ ordre: String(rangSuivant), actif: "on" }}
          cache={{ liste }}
          envoyer="Ajouter à la liste"
          annuler={fermer}
        />
      </Tiroir>
    );
  } else if (choisi) {
    tiroir = (
      <Tiroir fermer={fermer} kicker={d.libelle} titre={choisi.libelle}>
        <EnteteSaisie titre={choisi.libelle} aide="Chaque correction est inscrite au journal, avec la valeur d'avant." />
        <dl className="defs">
          <dt>Code</dt>
          <dd>
            <code>{choisi.code}</code>
          </dd>
          <dt>Employé par</dt>
          <dd>{choisi.usages ? pluriel(choisi.usages, "fiche") : "Aucune fiche"}</dd>
        </dl>
        <Formulaire
          action={enregistrerElementAction}
          champs={champs(false)}
          valeurs={{ libelle: choisi.libelle, ordre: String(choisi.ordre), actif: choisi.actif ? "on" : "" }}
          cache={{ liste, ancien: choisi.code }}
          envoyer="Enregistrer"
          annuler={fermer}
        />
      </Tiroir>
    );
  }

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Paramétrage" titre="Listes des formulaires">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Paramétrage sans code</div>
          <h1 className="titre">Listes des formulaires</h1>
        </div>
        <Link className="v-btn" href={lien(CHEMIN, { liste, vue: "nouveau" })} scroll={false}>
          <Icone n="plus" s={18} /> Ajouter une {d.element}
        </Link>
      </div>
      <div className="chips ref-f" aria-label="Choisir une liste">
        {(Object.keys(LISTES) as Liste[]).map((x) => (
          <Link key={x} className="chip" href={lien(CHEMIN, { liste: x })} aria-pressed={x === liste} scroll={false}>
            {LISTES[x].libelle} <span className="o-n">{comptes[x]}</span>
          </Link>
        ))}
      </div>
      <p className="v-help par-i">
        {d.aide} Un élément retiré n&apos;est plus proposé ; les fiches qui l&apos;emploient le gardent, avec son libellé.
      </p>
      {enregistre ? (
        <p className="frm-ok par-ok" role="status">
          « {enregistre.libelle} » enregistré, inscrit au journal.
        </p>
      ) : null}
      {elements.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Libellé</th>
                <th>Rang</th>
                <th>Employé par</th>
                <th>Statut</th>
              </tr>
            </thead>
            <tbody>
              {elements.map((x) => (
                <tr key={x.code} className="clic" aria-current={x.code === (code ?? fait) || undefined}>
                  <td>
                    <Link href={lien(CHEMIN, { liste, code: x.code })} className="t-dos t-lien" scroll={false}>
                      <b>{x.libelle}</b>
                      <small>{x.code}</small>
                    </Link>
                  </td>
                  <td className="nw" data-l="Rang">
                    {x.ordre}
                  </td>
                  <td className="nw" data-l="Employé par">
                    {x.usages ? pluriel(x.usages, "fiche") : "—"}
                  </td>
                  <td className="nw" data-l="Statut">
                    {x.actif ? <span className="v-tag t-fait">Proposé</span> : <span className="v-tag t-neutre">Retiré</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="liste" s={28} w={2} />
          <b>Liste vide</b>
          <span className="v-help">Ajoutez le premier élément avec « Ajouter une {d.element} ».</span>
        </div>
      )}
      {retires ? <p className="v-help lim">{pluriel(retires, "élément retiré", "éléments retirés")}, gardés pour les fiches existantes.</p> : null}
      {tiroir}
    </Coquille>
  );
}
