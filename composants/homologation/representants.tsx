import Link from "next/link";
import { Icone } from "@/composants/icones";
import { aujourdhui, formatDate } from "@/lib/format";
import { type RepresentantAgence, type RepresentantsDuTitulaire } from "@/modules/homologation/representants";

// Fiche organisation, côté agence : qui agit pour le titulaire au portail, sur
// la foi de quel mandat, sur quels produits. L'agence enregistre le premier
// responsable et les mandataires ; le responsable ajoute ensuite ses
// collaborateurs lui-même.

const QUALITE_COURTE = { responsable: "Responsable", collaborateur: "Collaborateur", mandataire: "Mandataire" } as const;

function nomDe(r: Pick<RepresentantAgence, "prenom" | "nom">): string {
  return [r.prenom, r.nom].filter(Boolean).join(" ");
}

function perimetre(r: RepresentantAgence, produits: RepresentantsDuTitulaire["produits"]): string {
  if (!r.produits) return "Tous les produits";
  const noms = r.produits.map((id) => produits.find((p) => p.id === id)?.nom ?? "Produit retiré");
  return noms.join(", ");
}

export function Representants({
  r,
  fuseau,
  enregistrer,
  finir,
}: {
  r: RepresentantsDuTitulaire;
  fuseau: string;
  /** Lien du formulaire d'enregistrement. */
  enregistrer: string;
  /** Lien du formulaire de fin, pour une représentation. */
  finir: (id: string) => string;
}) {
  return (
    <section className="sec">
      <div className="sec-h">
        <h2>
          <Icone n="equipe" s={18} /> Représentants au portail
        </h2>
        <Link className="v-btn sm" href={enregistrer} scroll={false}>
          <Icone n="plus" s={16} /> Enregistrer un représentant
        </Link>
      </div>
      {r.enCours.length ? (
        <ul className="ref-l">
          {r.enCours.map((x) => (
            <li key={x.id} className="rep-l">
              <span>
                <b>{nomDe(x)}</b>
                <small>
                  {x.courriel} · {QUALITE_COURTE[x.qualite]} · {perimetre(x, r.produits)}
                </small>
                <small>
                  {x.reference ? `Mandat : ${x.reference}` : x.par ? `Ajouté au portail par ${x.par}` : "Ajouté au portail"} · depuis le {formatDate(aujourdhui(x.debut, fuseau))}
                </small>
              </span>
              <span className="rep-a">
                {x.jamais_connecte ? <span className="v-tag t-neutre">Pas encore connecté</span> : null}
                <Link className="v-btn ghost sm" href={finir(x.id)} scroll={false}>
                  Mettre fin
                </Link>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="v-help">
          Personne n&apos;agit encore pour ce titulaire au portail. Enregistrez son responsable sur la foi du mandat ou de la lettre reçue : il
          ajoutera ensuite ses collaborateurs lui-même.
        </p>
      )}
      {r.termines.length ? (
        <details className="rep-t">
          <summary>Représentations terminées ({r.termines.length})</summary>
          <ul className="ref-l">
            {r.termines.map((x) => (
              <li key={x.id} className="rep-l">
                <span>
                  <b>{nomDe(x)}</b>
                  <small>
                    {QUALITE_COURTE[x.qualite]} · du {formatDate(aujourdhui(x.debut, fuseau))} au {formatDate(x.fin ? aujourdhui(x.fin, fuseau) : null)}
                  </small>
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
