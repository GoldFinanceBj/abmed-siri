import Link from "next/link";
import { notFound } from "next/navigation";
import { enregistrerRepresentationAction, finirRepresentationAgentAction } from "@/app/actions/homologation-depot";
import { enregistrerOrganisationAction, inscrireAutorisationAction } from "@/app/actions/referentiels";
import { Coquille } from "@/composants/coquille";
import { Formulaire, type Champ } from "@/composants/formulaire";
import { Representants } from "@/composants/homologation/representants";
import { Icone } from "@/composants/icones";
import {
  Autorisations,
  DossiersLies,
  EnteteSaisie,
  Limite,
  Recherche,
  champsAutorisation,
  lien,
  options,
  prm,
  type Params,
} from "@/composants/referentiels/commun";
import { Tiroir } from "@/composants/tiroir";
import { exigerCompte, peut, peutEnregistrerRepresentants } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { dossiersLies } from "@/modules/dossiers/liste";
import { QUALITES, representantsDe } from "@/modules/homologation/representants";
import {
  TYPES_ORGANISATION,
  ficheOrganisation,
  listeOrganisations,
  nomenclatures,
  type TypeOrganisation,
} from "@/modules/referentiels/referentiels";

export const metadata = { title: "Organisations · SIRI" };

const CHEMIN = "/referentiels/organisations";
const LIMITE = 300;

const CHAMPS: Champ[] = [
  { nom: "raison_sociale", libelle: "Raison sociale", requis: true, max: 300, large: true },
  { nom: "sigle", libelle: "Sigle", max: 40 },
  { nom: "identifiant_national", libelle: "Identifiant national", max: 60, aide: "IFU, RCCM ou équivalent du pays." },
  {
    nom: "types",
    libelle: "Rôles",
    type: "cases",
    options: options(TYPES_ORGANISATION),
    requis: true,
    aide: "Une même organisation peut être titulaire, fabricant et distributeur.",
  },
  { titre: "Coordonnées" },
  { nom: "pays", libelle: "Pays", requis: true, max: 2, span: 3, exemple: "BJ", aide: "Code à deux lettres." },
  { nom: "ville", libelle: "Ville", max: 120, span: 9 },
  { nom: "adresse", libelle: "Adresse", max: 300, large: true },
  { nom: "courriel", libelle: "Courriel", type: "courriel", max: 200 },
  { nom: "telephone", libelle: "Téléphone", type: "tel", max: 40 },
  {
    nom: "actif",
    libelle: "Organisation active",
    type: "case",
    large: true,
    aide: "Désactivée, elle n'est plus proposée dans les formulaires ; son historique reste consultable.",
  },
];

export default async function Organisations({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "referentiels.lire")) notFound();
  const modifier = peut(compte, "referentiels.modifier");
  const p = await searchParams;
  const q = prm(p, "q");
  const t = prm(p, "type");
  const type = t && Object.hasOwn(TYPES_ORGANISATION, t) ? (t as TypeOrganisation) : undefined;
  const id = prm(p, "id");
  const vue = prm(p, "vue");
  const fait = prm(p, "fait");
  // Les représentants se gèrent avec leur propre droit, pas celui de modifier le référentiel.
  const gereReps = peutEnregistrerRepresentants(compte);
  const vueRep = vue === "representant" || vue === "fin";
  if (vue && !(vueRep ? gereReps : modifier)) notFound();

  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const [tous, fiche, n] = await Promise.all([
    listeOrganisations(sql, { q }, LIMITE),
    id ? ficheOrganisation(sql, id) : null,
    nomenclatures(sql, ["categorie_etablissement"]),
  ]);
  if (id && !fiche) notFound();
  const reps = fiche && gereReps ? await representantsDe(sql, fiche.id) : null;
  const liste = type ? tous.filter((x) => x.types.includes(type)) : tous;
  const ici = { q, type };
  const fermer = lien(CHEMIN, ici);
  const categorie = (c: string) => n.categorie_etablissement!.find((x) => x.code === c)?.libelle ?? c;

  let tiroir: React.ReactNode = null;
  if (vue === "nouveau") {
    tiroir = (
      <Tiroir fermer={fermer} kicker="Organisations" titre="Nouvelle organisation">
        <EnteteSaisie titre="Nouvelle organisation" aide="Titulaire, fabricant, distributeur, laboratoire, promoteur d'essai ou partenaire." />
        <Formulaire
          action={enregistrerOrganisationAction}
          champs={CHAMPS}
          valeurs={{ pays: pays.toUpperCase(), actif: "on", types: type ? [type] : [] }}
          envoyer="Enregistrer l'organisation"
          annuler={fermer}
        />
      </Tiroir>
    );
  } else if (fiche) {
    const ficheL = lien(CHEMIN, { ...ici, id: fiche.id });
    if (vue === "modifier") {
      tiroir = (
        <Tiroir fermer={fermer} kicker="Organisations" titre={`Modifier ${fiche.raison_sociale}`}>
          <EnteteSaisie titre={`Modifier ${fiche.raison_sociale}`} aide="Chaque correction est inscrite au journal, avec la valeur d'avant." />
          <Formulaire
            action={enregistrerOrganisationAction}
            champs={CHAMPS}
            valeurs={{
              raison_sociale: fiche.raison_sociale,
              sigle: fiche.sigle ?? "",
              identifiant_national: fiche.identifiant_national ?? "",
              types: fiche.types,
              pays: fiche.pays,
              ville: fiche.ville ?? "",
              adresse: fiche.adresse ?? "",
              courriel: fiche.courriel ?? "",
              telephone: fiche.telephone ?? "",
              actif: fiche.actif ? "on" : "",
            }}
            cache={{ id: fiche.id }}
            envoyer="Enregistrer les corrections"
            annuler={ficheL}
          />
        </Tiroir>
      );
    } else if (vue === "representant" && reps) {
      tiroir = (
        <Tiroir fermer={fermer} kicker={fiche.raison_sociale} titre={`Enregistrer un représentant de ${fiche.raison_sociale}`}>
          <EnteteSaisie
            titre="Enregistrer un représentant"
            aide={`La personne agira pour ${fiche.raison_sociale} au portail, connectée avec cette adresse. Citez le mandat ou la lettre reçue : la représentation est inscrite au journal avec lui.`}
          />
          <Formulaire
            action={enregistrerRepresentationAction}
            champs={[
              { nom: "courriel", libelle: "Adresse électronique", type: "courriel", requis: true, max: 200, large: true, aide: "Celle avec laquelle la personne se connectera au portail." },
              { nom: "prenom", libelle: "Prénom", max: 200 },
              { nom: "nom", libelle: "Nom", requis: true, max: 200 },
              { nom: "qualite", libelle: "Qualité", type: "choix", options: options(QUALITES), requis: true, large: true },
              {
                nom: "reference",
                libelle: "Mandat ou lettre",
                requis: true,
                max: 300,
                large: true,
                exemple: "Mandat du 02/12/2026 signé par le directeur général",
                aide: "Référence et date du document qui fonde la représentation ; joignez-le au courrier du titulaire.",
              },
              ...(reps.produits.length
                ? [
                    {
                      nom: "produits",
                      libelle: "Produits confiés",
                      type: "cases" as const,
                      options: reps.produits.map((x) => ({ code: x.id, libelle: x.nom })),
                      large: true,
                      aide: "Aucune case cochée : tous les produits du titulaire, présents et à venir. Un responsable représente toujours tout le titulaire ou ce périmètre.",
                    },
                  ]
                : []),
            ]}
            valeurs={{ qualite: reps.enCours.some((x) => x.qualite === "responsable") ? "mandataire" : "responsable" }}
            cache={{ organisation: fiche.id }}
            envoyer="Enregistrer le représentant"
            annuler={ficheL}
          />
        </Tiroir>
      );
    } else if (vue === "fin" && reps) {
      const cible = reps.enCours.find((x) => x.id === prm(p, "rep"));
      if (!cible) notFound();
      tiroir = (
        <Tiroir fermer={fermer} kicker={fiche.raison_sociale} titre={`Mettre fin à la représentation de ${cible.courriel}`}>
          <EnteteSaisie
            titre={`Mettre fin à la représentation de ${[cible.prenom, cible.nom].filter(Boolean).join(" ")}`}
            aide={`Dès maintenant, ${cible.courriel} n'agit plus pour ${fiche.raison_sociale} : ses demandes en cours restent suivies par les autres représentants. La fin ne s'annule pas ; une nouvelle représentation peut être enregistrée.`}
          />
          <Formulaire
            action={finirRepresentationAgentAction}
            champs={[{ nom: "motif", libelle: "Motif", type: "zone", requis: true, max: 500, large: true, exemple: "Mandat révoqué par lettre du 05/12/2026" }]}
            cache={{ representation: cible.id }}
            envoyer="Mettre fin"
            annuler={ficheL}
          />
        </Tiroir>
      );
    } else if (vue === "autorisation") {
      const { champs, valeurs } = champsAutorisation("agrement", null);
      tiroir = (
        <Tiroir fermer={fermer} kicker={fiche.raison_sociale} titre={`Inscrire une autorisation pour ${fiche.raison_sociale}`}>
          <EnteteSaisie
            titre="Inscrire une autorisation"
            aide={`Délivrée à ${fiche.raison_sociale} elle-même (agrément, licence d'importateur…). Celle d'un produit ou d'un site s'inscrit sur sa fiche.`}
          />
          <Formulaire
            action={inscrireAutorisationAction}
            champs={champs}
            valeurs={valeurs}
            cache={{ organisation_id: fiche.id }}
            envoyer="Inscrire l'autorisation"
            annuler={ficheL}
          />
        </Tiroir>
      );
    } else {
      const dossiers = await dossiersLies(sql, compte, { organisation: fiche.id });
      tiroir = (
        <Tiroir fermer={fermer} kicker="Fiche organisation" titre={fiche.raison_sociale}>
          {fait === "representant" || fait === "fin" ? (
            <p className="frm-ok" role="status">
              {fait === "representant"
                ? "Représentant enregistré : la personne se connecte au portail avec cette adresse."
                : "Représentation terminée : la personne n'agit plus pour le titulaire."}
            </p>
          ) : null}
          <header className="ent">
            <div className="chips">
              {fiche.types.map((x) => (
                <span key={x} className="v-tag t-neutre">
                  {TYPES_ORGANISATION[x]}
                </span>
              ))}
              {fiche.actif ? null : <span className="v-tag t-alerte">Désactivée</span>}
            </div>
            <h2 className="v-h2">
              {fiche.raison_sociale}
              {fiche.sigle ? ` (${fiche.sigle})` : ""}
            </h2>
            <p className="v-muted">{[fiche.ville, fiche.pays].filter(Boolean).join(", ")}</p>
          </header>
          {modifier ? (
            <div className="ref-g">
              <Link className="v-btn sm" href={lien(CHEMIN, { ...ici, id: fiche.id, vue: "modifier" })} scroll={false}>
                Modifier
              </Link>
            </div>
          ) : null}
          <dl className="defs">
            <dt>Identifiant national</dt>
            <dd>{fiche.identifiant_national ?? "—"}</dd>
            <dt>Adresse</dt>
            <dd>{[fiche.adresse, fiche.ville, fiche.pays].filter(Boolean).join(", ") || "—"}</dd>
            <dt>Courriel</dt>
            <dd>{fiche.courriel ?? "—"}</dd>
            <dt>Téléphone</dt>
            <dd>{fiche.telephone ?? "—"}</dd>
          </dl>
          <section className="sec">
            <div className="sec-h">
              <h2>
                <Icone n="produits" s={18} /> Produits dont elle est titulaire
              </h2>
            </div>
            {fiche.produits.length ? (
              <ul className="ref-l">
                {fiche.produits.map((x) => (
                  <li key={x.id}>
                    <Link className="ref-l-a" href={lien("/referentiels/produits", { id: x.id })}>
                      <span>
                        <b>{x.nom}</b>
                      </span>
                      <Icone n="chevron" s={16} />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="v-help">Aucun produit.</p>
            )}
          </section>
          <section className="sec">
            <div className="sec-h">
              <h2>
                <Icone n="etab" s={18} /> Établissements exploités
              </h2>
            </div>
            {fiche.etablissements.length ? (
              <ul className="ref-l">
                {fiche.etablissements.map((x) => (
                  <li key={x.id}>
                    <Link className="ref-l-a" href={lien("/referentiels/etablissements", { id: x.id })}>
                      <span>
                        <b>{x.nom}</b>
                        <small>{categorie(x.categorie)}</small>
                      </span>
                      <Icone n="chevron" s={16} />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="v-help">Aucun établissement.</p>
            )}
          </section>
          {reps ? (
            <Representants
              r={reps}
              fuseau={infos.fuseau}
              enregistrer={lien(CHEMIN, { ...ici, id: fiche.id, vue: "representant" })}
              finir={(rep) => lien(CHEMIN, { ...ici, id: fiche.id, vue: "fin", rep })}
            />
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
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Référentiels" titre="Organisations">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Titulaires, fabricants, distributeurs, partenaires</div>
          <h1 className="titre">Organisations</h1>
        </div>
        {modifier ? (
          <Link className="v-btn" href={lien(CHEMIN, { ...ici, vue: "nouveau" })} scroll={false}>
            <Icone n="plus" s={18} /> Nouvelle organisation
          </Link>
        ) : null}
      </div>
      <Recherche chemin={CHEMIN} q={q} garder={{ type }} exemple="Raison sociale, sigle, identifiant, ville…" />
      <div className="chips ref-f" aria-label="Filtrer par rôle">
        <Link className="chip" href={lien(CHEMIN, { q })} aria-pressed={!type} scroll={false}>
          Toutes <span className="o-n">{tous.length}</span>
        </Link>
        {(Object.keys(TYPES_ORGANISATION) as TypeOrganisation[])
          .map((x) => [x, tous.filter((l) => l.types.includes(x)).length] as const)
          .filter(([x, k]) => k > 0 || x === type)
          .map(([x, k]) => (
            <Link key={x} className="chip" href={lien(CHEMIN, { q, type: x })} aria-pressed={type === x} scroll={false}>
              {TYPES_ORGANISATION[x]} <span className="o-n">{k}</span>
            </Link>
          ))}
      </div>
      {liste.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Organisation</th>
                <th>Rôles</th>
                <th>Pays</th>
                <th>Rattachés</th>
                <th>Statut</th>
              </tr>
            </thead>
            <tbody>
              {liste.map((x) => (
                <tr key={x.id} className="clic" aria-current={x.id === id || undefined}>
                  <td>
                    <Link href={lien(CHEMIN, { ...ici, id: x.id })} className="t-dos t-lien" scroll={false}>
                      <b>{x.raison_sociale}</b>
                      {x.sigle ? <small>{x.sigle}</small> : null}
                    </Link>
                  </td>
                  <td data-l="Rôles">{x.types.map((r) => TYPES_ORGANISATION[r]).join(", ")}</td>
                  <td className="nw" data-l="Pays">
                    {[x.ville, x.pays].filter(Boolean).join(", ")}
                  </td>
                  <td className="nw" data-l="Rattachés">
                    {[x.produits ? pluriel(x.produits, "produit") : null, x.etablissements ? pluriel(x.etablissements, "site") : null]
                      .filter(Boolean)
                      .join(" · ") || "—"}
                  </td>
                  <td className="nw" data-l="Statut">
                    {x.actif ? <span className="v-tag t-fait">Active</span> : <span className="v-tag t-neutre">Désactivée</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="equipe" s={28} w={2} />
          <b>{q || type ? "Aucune organisation ne correspond" : "Aucune organisation inscrite"}</b>
          <span className="v-help">
            {q || type ? "Essayez un autre mot ou retirez le filtre." : modifier ? "Inscrivez la première avec « Nouvelle organisation »." : "Le référentiel est encore vide."}
          </span>
        </div>
      )}
      <Limite n={tous.length} limite={LIMITE} />
      {tiroir}
    </Coquille>
  );
}
