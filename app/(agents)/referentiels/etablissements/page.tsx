import Link from "next/link";
import { notFound } from "next/navigation";
import { enregistrerEtablissementAction, inscrireAutorisationAction } from "@/app/actions/referentiels";
import { Coquille } from "@/composants/coquille";
import { Formulaire, type Champ } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import {
  Autorisations,
  DossiersLies,
  EnteteSaisie,
  EtatTag,
  Limite,
  Recherche,
  champsAutorisation,
  lien,
  options,
  prm,
  type Params,
} from "@/composants/referentiels/commun";
import { Tiroir } from "@/composants/tiroir";
import { exigerCompte, peut, peutVoirInspection } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { dossiersLies } from "@/modules/dossiers/liste";
import { notesRisque, type NoteEtablissement } from "@/modules/inspection/etablissement";
import {
  STATUTS_ETABLISSEMENT,
  choix,
  choixOrganisations,
  ficheEtablissement,
  libelle,
  listeEtablissements,
  nomenclatures,
  type Nomenclatures,
  type StatutEtablissement,
} from "@/modules/referentiels/referentiels";

export const metadata = { title: "Établissements · SIRI" };

const CHEMIN = "/referentiels/etablissements";
const LIMITE = 300;
const TEINTE: Record<StatutEtablissement, string> = { actif: "t-fait", suspendu: "t-warn", ferme: "t-neutre" };
const TEINTE_RISQUE = { faible: "t-neutre", moyen: "t-warn", eleve: "t-alerte" } as const;
const virgule = (n: number) => String(n).replace(".", ",");

function champsEtablissement(n: Nomenclatures, organisations: { id: string; nom: string }[]): Champ[] {
  return [
    { nom: "nom", libelle: "Nom de l'établissement", requis: true, max: 300, large: true, exemple: "Enseigne ou dénomination du site" },
    {
      nom: "categorie",
      libelle: "Catégorie",
      type: "choix",
      options: choix(n, "categorie_etablissement"),
      requis: true,
      aide: "Liste modifiable dans Paramétrage → Nomenclatures.",
    },
    { nom: "statut", libelle: "Statut", type: "choix", options: options(STATUTS_ETABLISSEMENT), requis: true },
    {
      nom: "organisation_id",
      libelle: "Exploitant (personne morale)",
      type: "choix",
      options: organisations.map((o) => ({ code: o.id, libelle: o.nom })),
      vide: "Aucun",
      large: true,
      aide: "Absent de la liste : l'inscrire d'abord dans Organisations.",
    },
    { titre: "Localisation" },
    { nom: "adresse", libelle: "Adresse", max: 300, large: true },
    { nom: "commune", libelle: "Commune", max: 120 },
    { nom: "departement", libelle: "Département", max: 120 },
    { nom: "latitude", libelle: "Latitude", type: "decimal", max: 20, exemple: "6,3654", aide: "Degrés décimaux." },
    { nom: "longitude", libelle: "Longitude", type: "decimal", max: 20, exemple: "2,4183" },
    { titre: "Responsable" },
    { nom: "responsable_nom", libelle: "Nom", max: 200 },
    { nom: "responsable_qualite", libelle: "Qualité", max: 120, exemple: "Pharmacien responsable" },
  ];
}

export default async function Etablissements({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "referentiels.lire")) notFound();
  const modifier = peut(compte, "referentiels.modifier");
  const p = await searchParams;
  const q = prm(p, "q");
  const s = prm(p, "statut");
  const statut = s && Object.hasOwn(STATUTS_ETABLISSEMENT, s) ? (s as StatutEtablissement) : undefined;
  const categorie = prm(p, "categorie");
  const id = prm(p, "id");
  const vue = prm(p, "vue");
  if (vue && !modifier) notFound();

  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const [tous, n, fiche] = await Promise.all([
    listeEtablissements(sql, { q, categorie }, LIMITE),
    nomenclatures(sql, ["categorie_etablissement"]),
    id ? ficheEtablissement(sql, id) : null,
  ]);
  if (id && !fiche) notFound();
  const liste = statut ? tous.filter((x) => x.statut === statut) : tous;
  // La note de risque relatif ne se lit qu'avec un droit de l'inspection.
  const inspection = peutVoirInspection(compte);
  const notes = inspection ? await notesRisque(sql, [...new Set([...liste.map((x) => x.id), ...(fiche ? [fiche.id] : [])])]) : new Map<string, NoteEtablissement>();
  const ici = { q, statut, categorie };
  const fermer = lien(CHEMIN, ici);

  let tiroir: React.ReactNode = null;
  if (vue === "nouveau") {
    const organisations = await choixOrganisations(sql);
    tiroir = (
      <Tiroir fermer={fermer} kicker="Répertoire des établissements" titre="Nouvel établissement">
        <EnteteSaisie titre="Nouvel établissement" aide="Le site est inscrit au répertoire ; sa licence ou son agrément s'inscrit ensuite depuis sa fiche." />
        <Formulaire
          action={enregistrerEtablissementAction}
          champs={champsEtablissement(n, organisations)}
          valeurs={{ statut: "actif", categorie: categorie ?? "" }}
          envoyer="Enregistrer l'établissement"
          annuler={fermer}
        />
      </Tiroir>
    );
  } else if (fiche) {
    const ficheL = lien(CHEMIN, { ...ici, id: fiche.id });
    if (vue === "modifier") {
      const organisations = await choixOrganisations(sql);
      tiroir = (
        <Tiroir fermer={fermer} kicker="Répertoire des établissements" titre={`Modifier ${fiche.nom}`}>
          <EnteteSaisie titre={`Modifier ${fiche.nom}`} aide="Chaque correction est inscrite au journal, avec la valeur d'avant." />
          <Formulaire
            action={enregistrerEtablissementAction}
            champs={champsEtablissement(n, organisations)}
            valeurs={{
              nom: fiche.nom,
              categorie: fiche.categorie,
              statut: fiche.statut,
              organisation_id: fiche.organisation?.id ?? "",
              adresse: fiche.adresse ?? "",
              commune: fiche.commune ?? "",
              departement: fiche.departement ?? "",
              latitude: fiche.latitude?.replace(".", ",") ?? "",
              longitude: fiche.longitude?.replace(".", ",") ?? "",
              responsable_nom: fiche.responsable_nom ?? "",
              responsable_qualite: fiche.responsable_qualite ?? "",
            }}
            cache={{ id: fiche.id }}
            envoyer="Enregistrer les corrections"
            annuler={ficheL}
          />
        </Tiroir>
      );
    } else if (vue === "autorisation") {
      const organisations = await choixOrganisations(sql);
      const { champs, valeurs } = champsAutorisation("licence", organisations.map((o) => ({ code: o.id, libelle: o.nom })));
      tiroir = (
        <Tiroir fermer={fermer} kicker={fiche.nom} titre={`Inscrire une autorisation pour ${fiche.nom}`}>
          <EnteteSaisie titre="Inscrire une autorisation" aide={`Pour ${fiche.nom} : licence, agrément, autorisation d'ouverture…`} />
          <Formulaire
            action={inscrireAutorisationAction}
            champs={champs}
            valeurs={{ ...valeurs, organisation_id: fiche.organisation?.id ?? "" }}
            cache={{ etablissement_id: fiche.id }}
            envoyer="Inscrire l'autorisation"
            annuler={ficheL}
          />
        </Tiroir>
      );
    } else {
      const dossiers = await dossiersLies(sql, compte, { etablissement: fiche.id });
      const lieu = [fiche.commune, fiche.departement].filter(Boolean).join(", ");
      tiroir = (
        <Tiroir fermer={fermer} kicker="Fiche établissement" titre={fiche.nom}>
          <header className="ent">
            <div className="chips">
              <span className="v-tag t-neutre">{libelle(n, "categorie_etablissement", fiche.categorie)}</span>
              <span className={`v-tag ${TEINTE[fiche.statut]}`}>{STATUTS_ETABLISSEMENT[fiche.statut]}</span>
            </div>
            <h2 className="v-h2">{fiche.nom}</h2>
            <p className="v-muted">{lieu || "Localisation non renseignée"}</p>
          </header>
          {modifier ? (
            <div className="ref-g">
              <Link className="v-btn sm" href={lien(CHEMIN, { ...ici, id: fiche.id, vue: "modifier" })} scroll={false}>
                Modifier
              </Link>
            </div>
          ) : null}
          <dl className="defs">
            <dt>Exploitant</dt>
            <dd>
              {fiche.organisation ? (
                <Link href={lien("/referentiels/organisations", { id: fiche.organisation.id })}>{fiche.organisation.nom}</Link>
              ) : (
                "Non renseigné"
              )}
            </dd>
            <dt>Adresse</dt>
            <dd>{fiche.adresse ?? "—"}</dd>
            <dt>Commune</dt>
            <dd>{lieu || "—"}</dd>
            <dt>Coordonnées</dt>
            <dd>{fiche.latitude && fiche.longitude ? `${fiche.latitude.replace(".", ",")} ; ${fiche.longitude.replace(".", ",")}` : "—"}</dd>
            <dt>Responsable</dt>
            <dd>{[fiche.responsable_nom, fiche.responsable_qualite].filter(Boolean).join(", ") || "—"}</dd>
          </dl>
          {inspection ? (
            <section className="sec">
              <div className="sec-h">
                <h2>
                  <Icone n="cible" s={18} /> Inspection
                </h2>
                {notes.get(fiche.id) ? (
                  <span className={`v-tag ${TEINTE_RISQUE[notes.get(fiche.id)!.niveau]}`}>
                    Risque {notes.get(fiche.id)!.libelle.toLowerCase()} · note {virgule(notes.get(fiche.id)!.note)}
                  </span>
                ) : (
                  <span className="v-tag t-neutre">Risque non coté</span>
                )}
              </div>
              <p className="v-help">Note de risque relatif, historique des inspections, suites en cours, signalements et contrôles à l&apos;importation.</p>
              <div className="ref-g">
                <Link className="v-btn ghost sm" href={`/inspection/etablissements/${fiche.id}`}>
                  Fiche d&apos;inspection
                </Link>
              </div>
            </section>
          ) : null}
          <Autorisations
            liste={fiche.autorisations}
            jour={jour}
            modifier={modifier}
            inscrire={modifier ? lien(CHEMIN, { ...ici, id: fiche.id, vue: "autorisation" }) : undefined}
          />
          <DossiersLies liste={dossiers} />
        </Tiroir>
      );
    }
  }

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Référentiels" titre="Établissements">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Répertoire des établissements agréés</div>
          <h1 className="titre">Établissements</h1>
        </div>
        {modifier ? (
          <Link className="v-btn" href={lien(CHEMIN, { ...ici, vue: "nouveau" })} scroll={false}>
            <Icone n="plus" s={18} /> Nouvel établissement
          </Link>
        ) : null}
      </div>
      <Recherche chemin={CHEMIN} q={q} garder={{ statut }} exemple="Nom, commune, département, responsable, exploitant…">
        <label className="rech-s">
          <span className="sr">Catégorie</span>
          <select name="categorie" defaultValue={categorie ?? ""} className="v-input">
            <option value="">Toutes catégories</option>
            {n.categorie_etablissement!.map((c) => (
              <option key={c.code} value={c.code}>
                {c.libelle}
              </option>
            ))}
          </select>
        </label>
      </Recherche>
      <div className="chips ref-f" aria-label="Filtrer par statut">
        <Link className="chip" href={lien(CHEMIN, { q, categorie })} aria-pressed={!statut} scroll={false}>
          Tous <span className="o-n">{tous.length}</span>
        </Link>
        {(Object.keys(STATUTS_ETABLISSEMENT) as StatutEtablissement[]).map((x) => (
          <Link key={x} className="chip" href={lien(CHEMIN, { q, categorie, statut: x })} aria-pressed={statut === x} scroll={false}>
            {STATUTS_ETABLISSEMENT[x]} <span className="o-n">{tous.filter((l) => l.statut === x).length}</span>
          </Link>
        ))}
      </div>
      {liste.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Établissement</th>
                <th>Commune</th>
                <th>Exploitant</th>
                <th>Autorisation</th>
                {inspection ? <th>Risque</th> : null}
                <th>Statut</th>
              </tr>
            </thead>
            <tbody>
              {liste.map((x) => (
                <tr key={x.id} className="clic" aria-current={x.id === id || undefined}>
                  <td>
                    <Link href={lien(CHEMIN, { ...ici, id: x.id })} className="t-dos t-lien" scroll={false}>
                      <b>{x.nom}</b>
                      <small>{libelle(n, "categorie_etablissement", x.categorie)}</small>
                    </Link>
                  </td>
                  <td data-l="Commune">{[x.commune, x.departement].filter(Boolean).join(", ") || "—"}</td>
                  <td data-l="Exploitant">{x.organisation ?? "—"}</td>
                  <td className="nw" data-l="Autorisation">
                    {x.autorisation ? (
                      <span className="ref-n">
                        {x.autorisation.numero} <EtatTag a={x.autorisation} jour={jour} />
                      </span>
                    ) : (
                      <EtatTag a={null} jour={jour} />
                    )}
                  </td>
                  {inspection ? (
                    <td className="nw" data-l="Risque">
                      {notes.get(x.id) ? (
                        <span className={`v-tag ${TEINTE_RISQUE[notes.get(x.id)!.niveau]}`}>
                          {notes.get(x.id)!.libelle} · {virgule(notes.get(x.id)!.note)}
                        </span>
                      ) : (
                        <span className="v-help">non coté</span>
                      )}
                    </td>
                  ) : null}
                  <td className="nw" data-l="Statut">
                    <span className={`v-tag ${TEINTE[x.statut]}`}>{STATUTS_ETABLISSEMENT[x.statut]}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="etab" s={28} w={2} />
          <b>{q || statut || categorie ? "Aucun établissement ne correspond" : "Aucun établissement inscrit"}</b>
          <span className="v-help">
            {q || statut || categorie
              ? "Essayez un autre mot ou retirez les filtres."
              : modifier
                ? "Inscrivez le premier avec « Nouvel établissement »."
                : "Le répertoire est encore vide."}
          </span>
        </div>
      )}
      <Limite n={tous.length} limite={LIMITE} />
      {tiroir}
    </Coquille>
  );
}
