import Link from "next/link";
import { notFound } from "next/navigation";
import { enregistrerProduitAction, inscrireAutorisationAction } from "@/app/actions/referentiels";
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
import { exigerCompte, peut, peutPrendreMesureAutorisation } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { dossiersLies } from "@/modules/dossiers/liste";
import { histoires } from "@/modules/homologation/vie";
import {
  CATEGORIES_PRODUIT,
  LIBELLES_ETAT,
  choix,
  choixOrganisations,
  etatAutorisation,
  ficheProduit,
  libelle,
  listeProduits,
  nomenclatures,
  type Etat,
  type FicheProduit,
  type Nomenclatures,
} from "@/modules/referentiels/referentiels";

export const metadata = { title: "Produits et AMM · SIRI" };

const CHEMIN = "/referentiels/produits";
const LIMITE = 300;
const ETATS: Etat[] = ["valide", "suspendue", "retiree", "expiree", "aucune"];

function composition(f: Pick<FicheProduit, "substances">, n: Nomenclatures): string | null {
  if (!f.substances.length) return null;
  return f.substances
    .map((s) => [s.dci, s.dosage ? `${s.dosage.replace(".", ",")} ${libelle(n, "unite", s.unite) ?? ""}`.trim() : null].filter(Boolean).join(" "))
    .join(" + ");
}

function champsProduit(n: Nomenclatures, organisations: { id: string; nom: string }[], lignes: number): Champ[] {
  const opt = (l: string) => choix(n, l);
  return [
    { nom: "nom", libelle: "Nom du produit", requis: true, max: 300, large: true, exemple: "Nom de spécialité, tel que sur l'AMM" },
    { nom: "categorie", libelle: "Catégorie", type: "choix", options: options(CATEGORIES_PRODUIT), requis: true },
    {
      nom: "titulaire_id",
      libelle: "Titulaire",
      type: "choix",
      options: organisations.map((o) => ({ code: o.id, libelle: o.nom })),
      vide: "Non renseigné",
      aide: "Absent de la liste : l'inscrire d'abord dans Organisations.",
    },
    { nom: "forme", libelle: "Forme pharmaceutique", type: "choix", options: opt("forme"), vide: "—" },
    { nom: "voie", libelle: "Voie d'administration", type: "choix", options: opt("voie"), vide: "—" },
    { nom: "code_atc", libelle: "Code ATC", max: 7, exemple: "J01CA04", aide: "À n'importe quel niveau (J, J01, J01C…)." },
    { titre: "Composition", aide: "Une ligne par substance active ; les lignes laissées vides sont ignorées." },
    ...Array.from({ length: lignes }, (_, i): Champ[] => [
      { nom: `dci${i}`, libelle: `Substance ${i + 1} (DCI)`, max: 200, span: 6 },
      { nom: `dosage${i}`, libelle: "Dosage", type: "decimal", max: 20, span: 3, exemple: "500" },
      { nom: `unite${i}`, libelle: "Unité", type: "choix", options: opt("unite"), vide: "—", span: 3 },
    ]).flat(),
  ];
}

export default async function Produits({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "referentiels.lire")) notFound();
  const modifier = peut(compte, "referentiels.modifier");
  const p = await searchParams;
  const q = prm(p, "q");
  const e = prm(p, "etat");
  const etat = e && Object.hasOwn(LIBELLES_ETAT, e) ? (e as Etat) : undefined;
  const id = prm(p, "id");
  const vue = prm(p, "vue");
  if (vue && !modifier) notFound();

  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const [tous, n, fiche] = await Promise.all([
    listeProduits(sql, { q }, jour, LIMITE),
    nomenclatures(sql, ["forme", "voie", "unite"]),
    id ? ficheProduit(sql, id) : null,
  ]);
  if (id && !fiche) notFound();
  const liste = etat ? tous.filter((x) => etatAutorisation(x.autorisation, jour) === etat) : tous;
  const compte_ = (x: Etat) => tous.filter((l) => etatAutorisation(l.autorisation, jour) === x).length;
  const ici = { q, etat };
  const fermer = lien(CHEMIN, ici);

  let tiroir: React.ReactNode = null;
  if (vue === "nouveau") {
    const organisations = await choixOrganisations(sql);
    tiroir = (
      <Tiroir fermer={fermer} kicker="Référentiel produits" titre="Nouveau produit">
        <EnteteSaisie titre="Nouveau produit" aide="Le produit est inscrit au référentiel ; son AMM s'inscrit ensuite depuis sa fiche." />
        <Formulaire
          action={enregistrerProduitAction}
          champs={champsProduit(n, organisations, 3)}
          valeurs={{ categorie: "medicament" }}
          envoyer="Enregistrer le produit"
          annuler={fermer}
        />
      </Tiroir>
    );
  } else if (fiche) {
    const ficheL = lien(CHEMIN, { ...ici, id: fiche.id });
    if (vue === "modifier") {
      const organisations = await choixOrganisations(sql);
      const valeurs: Record<string, string> = {
        nom: fiche.nom,
        categorie: fiche.categorie,
        titulaire_id: fiche.titulaire?.id ?? "",
        forme: fiche.forme ?? "",
        voie: fiche.voie ?? "",
        code_atc: fiche.code_atc ?? "",
      };
      fiche.substances.forEach((s, i) => {
        valeurs[`dci${i}`] = s.dci;
        valeurs[`dosage${i}`] = s.dosage?.replace(".", ",") ?? "";
        valeurs[`unite${i}`] = s.unite ?? "";
      });
      tiroir = (
        <Tiroir fermer={fermer} kicker="Référentiel produits" titre={`Modifier ${fiche.nom}`}>
          <EnteteSaisie titre={`Modifier ${fiche.nom}`} aide="Chaque correction est inscrite au journal, avec la valeur d'avant." />
          <Formulaire
            action={enregistrerProduitAction}
            champs={champsProduit(n, organisations, Math.min(10, Math.max(3, fiche.substances.length + 1)))}
            valeurs={valeurs}
            cache={{ id: fiche.id }}
            envoyer="Enregistrer les corrections"
            annuler={ficheL}
          />
        </Tiroir>
      );
    } else if (vue === "autorisation") {
      const organisations = await choixOrganisations(sql);
      const { champs, valeurs } = champsAutorisation("amm", organisations.map((o) => ({ code: o.id, libelle: o.nom })));
      tiroir = (
        <Tiroir fermer={fermer} kicker={fiche.nom} titre={`Inscrire une autorisation pour ${fiche.nom}`}>
          <EnteteSaisie titre="Inscrire une autorisation" aide={`Pour ${fiche.nom}. Le numéro est unique pour un type d'autorisation.`} />
          <Formulaire
            action={inscrireAutorisationAction}
            champs={champs}
            valeurs={{ ...valeurs, organisation_id: fiche.titulaire?.id ?? "" }}
            cache={{ produit_id: fiche.id }}
            envoyer="Inscrire l'autorisation"
            annuler={ficheL}
          />
        </Tiroir>
      );
    } else {
      const [dossiers, vies] = await Promise.all([
        dossiersLies(sql, compte, { produit: fiche.id }),
        histoires(sql, fiche.autorisations.filter((a) => a.type === "amm").map((a) => a.id), jour, true),
      ]);
      const amm = fiche.autorisations.find((a) => a.type === "amm") ?? null;
      const comp = composition(fiche, n);
      tiroir = (
        <Tiroir fermer={fermer} kicker="Fiche produit" titre={fiche.nom}>
          <header className="ent">
            <div className="chips">
              <span className="v-tag t-neutre">{CATEGORIES_PRODUIT[fiche.categorie]}</span>
              <EtatTag a={amm} jour={jour} />
            </div>
            <h2 className="v-h2">{fiche.nom}</h2>
            <p className="v-muted">
              {[comp, libelle(n, "forme", fiche.forme), libelle(n, "voie", fiche.voie)].filter(Boolean).join(" · ") || "Composition non renseignée"}
            </p>
          </header>
          {modifier ? (
            <div className="ref-g">
              <Link className="v-btn sm" href={lien(CHEMIN, { ...ici, id: fiche.id, vue: "modifier" })} scroll={false}>
                Modifier
              </Link>
            </div>
          ) : null}
          <dl className="defs">
            <dt>Titulaire</dt>
            <dd>
              {fiche.titulaire ? <Link href={lien("/referentiels/organisations", { id: fiche.titulaire.id })}>{fiche.titulaire.nom}</Link> : "Non renseigné"}
            </dd>
            <dt>Composition</dt>
            <dd>{comp ?? "Non renseignée"}</dd>
            <dt>Forme</dt>
            <dd>{libelle(n, "forme", fiche.forme) ?? "—"}</dd>
            <dt>Voie</dt>
            <dd>{libelle(n, "voie", fiche.voie) ?? "—"}</dd>
            <dt>Code ATC</dt>
            <dd>{fiche.code_atc ?? "—"}</dd>
            {fiche.fabricants.length ? (
              <>
                <dt>Fabricants</dt>
                <dd>
                  {fiche.fabricants.map((f) => (
                    <div key={`${f.id}-${f.operation}`}>
                      <Link href={lien("/referentiels/organisations", { id: f.id })}>{f.nom}</Link> ({f.pays}) · {f.operation}
                    </div>
                  ))}
                </dd>
              </>
            ) : null}
            {fiche.presentations.length ? (
              <>
                <dt>Présentations</dt>
                <dd>
                  {fiche.presentations.map((x) => (
                    <div key={x.id}>
                      {x.libelle}
                      {x.code_gtin ? ` · GTIN ${x.code_gtin}` : ""}
                      {x.statut === "retiree" ? " · retirée" : ""}
                    </div>
                  ))}
                </dd>
              </>
            ) : null}
          </dl>
          <Autorisations
            liste={fiche.autorisations}
            jour={jour}
            modifier={modifier}
            inscrire={modifier ? lien(CHEMIN, { ...ici, id: fiche.id, vue: "autorisation" }) : undefined}
            histoires={vies}
            mesures={peutPrendreMesureAutorisation(compte)}
          />
          <DossiersLies liste={dossiers} />
        </Tiroir>
      );
    }
  }

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Référentiels" titre="Produits et AMM">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Référentiel national · fait foi pour la traçabilité</div>
          <h1 className="titre">Produits et AMM</h1>
        </div>
        {modifier ? (
          <Link className="v-btn" href={lien(CHEMIN, { ...ici, vue: "nouveau" })} scroll={false}>
            <Icone n="plus" s={18} /> Nouveau produit
          </Link>
        ) : null}
      </div>
      <Recherche chemin={CHEMIN} q={q} garder={{ etat }} exemple="Nom, DCI, numéro d'AMM, code ATC, titulaire…" />
      <div className="chips ref-f" aria-label="Filtrer par état de l'AMM">
        <Link className="chip" href={lien(CHEMIN, { q })} aria-pressed={!etat} scroll={false}>
          Tous <span className="o-n">{tous.length}</span>
        </Link>
        {ETATS.map((x) => (
          <Link key={x} className="chip" href={lien(CHEMIN, { q, etat: x })} aria-pressed={etat === x} scroll={false}>
            {LIBELLES_ETAT[x]} <span className="o-n">{compte_(x)}</span>
          </Link>
        ))}
      </div>
      {liste.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Produit</th>
                <th>AMM</th>
                <th>Titulaire</th>
                <th>Fin de validité</th>
                <th>État</th>
              </tr>
            </thead>
            <tbody>
              {liste.map((x) => (
                <tr key={x.id} className="clic" aria-current={x.id === id || undefined}>
                  <td>
                    <Link href={lien(CHEMIN, { ...ici, id: x.id })} className="t-dos t-lien" scroll={false}>
                      <b>{x.nom}</b>
                      <small>{[x.dci, libelle(n, "forme", x.forme)].filter(Boolean).join(" · ") || CATEGORIES_PRODUIT[x.categorie]}</small>
                    </Link>
                  </td>
                  <td className="nw" data-l="AMM">{x.autorisation?.numero ?? "—"}</td>
                  <td data-l="Titulaire">{x.titulaire ?? "—"}</td>
                  <td className="nw" data-l="Fin de validité">
                    {x.autorisation ? (x.autorisation.expire_le ? formatDate(x.autorisation.expire_le) : "Sans échéance") : "—"}
                  </td>
                  <td className="nw" data-l="État">
                    <EtatTag a={x.autorisation} jour={jour} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="produits" s={28} w={2} />
          <b>{q || etat ? "Aucun produit ne correspond" : "Aucun produit inscrit"}</b>
          <span className="v-help">
            {q || etat ? "Essayez un autre mot ou retirez le filtre." : modifier ? "Inscrivez le premier avec « Nouveau produit »." : "Le référentiel est encore vide."}
          </span>
        </div>
      )}
      <Limite n={tous.length} limite={LIMITE} />
      {tiroir}
    </Coquille>
  );
}
