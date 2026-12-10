import Link from "next/link";
import type { CSSProperties } from "react";
import { ouvrirDemarcheAction } from "@/app/actions/demarches";
import { Formulaire, type Champ, type Option } from "@/composants/formulaire";
import { champsDuType } from "@/composants/homologation/champs";
import { Icone } from "@/composants/icones";
import type { ChoixDemarche, TypeOuvert } from "@/modules/demarches/demarches";
import { ECRANS, FONCTIONS_DEMARCHES, type Presence, type TypeDemarche } from "@/modules/demarches/regles";
import { PREFIXE_CHAMP } from "@/modules/homologation/saisie";
import type { Nomenclatures } from "@/modules/referentiels/referentiels";

// Ouverture d'une démarche, à l'agence comme au portail : d'abord le type
// (cartes, groupées par fonction au portail), puis ce sur quoi elle porte et
// son formulaire. Les contrôles sont ceux du module (ouvrirDemarche) : ici,
// on ne fait que proposer ce que le compte peut désigner.

export function ChoixType({ types, chemin, parFonction }: { types: TypeOuvert[]; chemin: string; parFonction: boolean }) {
  const groupes = parFonction ? FONCTIONS_DEMARCHES.map((f) => [f, types.filter((x) => x.type.fonction === f)] as const).filter(([, l]) => l.length) : [[null, types] as const];
  return (
    <>
      {groupes.map(([f, liste]) => (
        <section key={f ?? "tous"} className="dep-s">
          {f ? <h2 className="v-h2">{ECRANS[f].titre}</h2> : null}
          <div className="dep-ty">
            {liste.map((x, i) => {
              const corps = (
                <>
                  <b>{x.type.libelle}</b>
                  <small>{x.mode === "office" ? "Ouverte d'office par l'agence" : x.type.en_ligne ? "Se dépose en ligne" : "Reçue sur papier, saisie à l'agence"}</small>
                  {x.ferme ? <small>Indisponible : {x.ferme}.</small> : x.type.aide ? <small>{x.type.aide}</small> : null}
                </>
              );
              return x.ferme ? (
                <div key={x.type.code} className="ferme" style={{ "--i": i } as CSSProperties} aria-disabled="true">
                  {corps}
                </div>
              ) : (
                <Link key={x.type.code} href={`${chemin}?type=${x.type.code}`} style={{ "--i": i } as CSSProperties}>
                  {corps}
                </Link>
              );
            })}
          </div>
        </section>
      ))}
    </>
  );
}

function partie(nom: string, libelle: string, presence: Presence, options: Option[], vide: string, aide?: string, deduite = false): Champ[] {
  if (presence === "aucune") return [];
  return [
    {
      nom,
      libelle,
      type: "choix",
      large: true,
      requis: presence === "requise" && !deduite,
      vide: presence === "facultative" || deduite ? vide : undefined,
      options,
      aide: options.length ? aide : `Aucun choix possible : ${libelle.toLowerCase()} doit d'abord être inscrit au référentiel.`,
    },
  ];
}

/**
 * Champs de l'ouverture. Au portail, l'organisation se désigne par la
 * représentation sous laquelle on agit. D'office, le formulaire part à
 * l'ouverture : ses champs obligatoires le sont tout de suite.
 */
function champsOuverture(t: TypeDemarche, mode: "depot" | "office", choix: ChoixDemarche, n: Nomenclatures, portail: boolean): Champ[] {
  const obligatoires = new Set(t.champs.filter((c) => c.obligatoire).map((c) => PREFIXE_CHAMP + c.code));
  const formulaire = champsDuType(t, n).map((c): Champ =>
    mode === "office" && "nom" in c && obligatoires.has(c.nom) ? { ...c, requis: true, aide: c.aide?.replace("Obligatoire pour déposer.", "").trim() || undefined } : c,
  );
  // À l'agence, l'organisation se déduit de l'établissement quand le type en désigne un.
  const deduite = !portail && t.etablissement !== "aucune";
  const parties: Champ[] = [
    ...partie(
      "organisation",
      portail ? "Au nom de" : "Organisation demanderesse",
      t.organisation,
      choix.organisations.map((o) => ({ code: o.id, libelle: o.libelle })),
      portail ? "En mon nom propre" : deduite ? "Celle de l'établissement" : "Aucune",
      portail
        ? "L'organisation que vous représentez auprès de l'agence."
        : deduite
          ? "Laissée vide, c'est l'exploitant de l'établissement choisi ci-dessous."
          : undefined,
      deduite,
    ),
    ...partie(
      "etablissement",
      "Établissement",
      t.etablissement,
      choix.etablissements.map((e) => ({ code: e.id, libelle: e.libelle })),
      "Aucun",
      t.etablissement === "requise" ? "L'établissement sur lequel porte la démarche." : undefined,
    ),
    ...partie("produit", "Produit", t.produit, choix.produits.map((p) => ({ code: p.id, libelle: p.libelle })), "Aucun"),
    {
      nom: "precision",
      libelle: "Précision",
      large: true,
      max: 120,
      exemple: "Pharmacie du Lac · lot 24A118 · protocole ABC-301",
      aide: "Reprise dans l'intitulé du dossier, pour le retrouver d'un coup d'œil.",
    },
  ];
  return [{ titre: "Sur quoi porte la démarche" }, ...parties, ...formulaire];
}

export function FormulaireOuverture({
  choisi,
  choix,
  nomenclatures,
  portail,
  annuler,
}: {
  choisi: TypeOuvert & { mode: "depot" | "office" };
  choix: ChoixDemarche;
  nomenclatures: Nomenclatures;
  portail: boolean;
  annuler: string;
}) {
  const t = choisi.type;
  const office = choisi.mode === "office";
  return (
    <div className="dep-g">
      <section className="v-card boite">
        <Formulaire
          action={ouvrirDemarcheAction}
          champs={champsOuverture(t, choisi.mode, choix, nomenclatures, portail)}
          cache={{ type: t.code }}
          envoyer={office ? "Ouvrir et lancer le circuit" : "Ouvrir la démarche"}
          annuler={annuler}
        />
      </section>
      <aside className="dep-a">
        <div className="v-card boite">
          <div className="v-kicker">{ECRANS[t.fonction].titre}</div>
          <h2>{t.libelle}</h2>
          <p className="v-help">
            {office
              ? "Ouverte d'office : le dossier entre aussitôt dans son circuit. Les pièces se joignent ensuite sur sa page."
              : portail
                ? "La démarche reçoit son numéro dès qu'elle est ouverte. Vous joignez ensuite les pièces sur sa page, puis vous la déposez : l'instruction commence au dépôt."
                : "Reçue sur papier : la démarche reçoit son numéro, les pièces numérisées se joignent sur sa page, puis le dépôt la fait entrer dans le circuit."}
          </p>
          {t.aide ? <p className="v-help">{t.aide}</p> : null}
        </div>
        {t.pieces.length ? (
          <div className="v-card boite">
            <h2>Pièces à joindre</h2>
            <ul>
              {t.pieces.map((p) => (
                <li key={p.code}>
                  <Icone n="fichier" s={15} />
                  <span>
                    {p.libelle}
                    {p.obligatoire ? null : <span className="v-help"> (facultative)</span>}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </aside>
    </div>
  );
}
