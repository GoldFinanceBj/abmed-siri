import Link from "next/link";
import type { CSSProperties } from "react";
import { ouvrirDemandeAction } from "@/app/actions/homologation-depot";
import { Coquille } from "@/composants/coquille";
import { Formulaire, type Champ } from "@/composants/formulaire";
import { champsDuType, champsProduit, listesDuType } from "@/composants/homologation/champs";
import { EtapesDepot } from "@/composants/homologation/etapes-depot";
import { Icone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { autorisationsDuTitulaire, representationsDuCompte, typesAuDepot, type TypeAuDepot } from "@/modules/homologation/depot";
import { surAutorisation } from "@/modules/homologation/depot-regles";
import { LIBELLES_FAMILLE } from "@/modules/homologation/regles";
import { LIGNES_SUBSTANCES } from "@/modules/homologation/saisie";
import { nomenclatures } from "@/modules/referentiels/referentiels";

export const metadata = { title: "Nouvelle demande · SIRI" };

// Nouvelle demande d'homologation, au portail : le titulaire (si le compte en
// représente plusieurs), le type de demande tel que l'agence l'a réglé, puis
// l'identification du produit (ou l'AMM visée) et le formulaire du type. La
// demande naît alors avec son numéro ; pièces, redevance et dépôt se font sur
// sa page de préparation.

const CHEMIN = "/mon-espace/demandes/nouvelle";
const montant = (n: number) => `${n.toLocaleString("fr-FR")} FCFA`;

function ouvertureDe(t: TypeAuDepot): string | null {
  if (!t.type.sessions || !t.session) return null;
  if (t.session.ouverte) return `Session de dépôt ouverte jusqu'au ${formatDate(t.session.ouverte.au)}.`;
  if (t.session.prochaine) return `Hors session : le dépôt ouvre le ${formatDate(t.session.prochaine.du)}. Vous pouvez préparer la demande dès maintenant.`;
  return "Aucune session de dépôt n'est annoncée : vous pouvez préparer la demande, l'agence publiera les dates.";
}

export default async function NouvelleDemande({ searchParams }: { searchParams: Promise<{ rep?: string; type?: string; autorisation?: string }> }) {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const q = await searchParams;
  const jour = aujourdhui(new Date(), infos.fuseau);
  const [representations, depot] = await Promise.all([representationsDuCompte(sql, compte.id), typesAuDepot(sql, jour, "portail")]);
  const rep = representations.length === 1 ? representations[0]! : representations.find((r) => r.id === q.rep) ?? null;
  const choisi = rep && q.type ? depot.types.find((x) => x.type.code === q.type && !x.ferme) ?? null : null;

  let contenu: React.ReactNode;
  if (!representations.length) {
    contenu = (
      <div className="vide-c">
        <Icone n="utilisateur" s={28} w={2} />
        <b>Vous n&apos;agissez pour aucun titulaire</b>
        <span className="v-help">
          Pour déposer au nom d&apos;un laboratoire, son responsable vous invite depuis « Utilisateurs et mandats », ou l&apos;{infos.agence} enregistre votre mandat.
        </span>
      </div>
    );
  } else if (!rep) {
    contenu = (
      <section className="dep-s">
        <h2 className="v-h2">Pour quel titulaire ?</h2>
        <div className="dep-ty">
          {representations.map((r, i) => (
            <Link key={r.id} href={`${CHEMIN}?rep=${r.id}`} style={{ "--i": i } as CSSProperties}>
              <b>{r.organisation}</b>
              <small>{r.qualite === "responsable" ? "Responsable" : r.qualite === "collaborateur" ? "Collaborateur" : "Mandataire"}{r.produits ? ` · ${r.produits.length} produit(s)` : " · tous les produits"}</small>
            </Link>
          ))}
        </div>
      </section>
    );
  } else if (!depot.version) {
    contenu = (
      <div className="vide-c">
        <Icone n="horloge" s={28} w={2} />
        <b>Le dépôt en ligne n&apos;est pas encore ouvert</b>
        <span className="v-help">L&apos;{infos.agence} n&apos;a pas encore publié les types de demande. Réessayez plus tard.</span>
      </div>
    );
  } else if (!choisi) {
    contenu = (
      <section className="dep-s">
        <h2 className="v-h2">Quel type de demande ?</h2>
        <p className="v-help" style={{ margin: 0 }}>
          La liste des pièces et la redevance dépendent du type, telles que l&apos;{infos.agence} les a réglées.
        </p>
        <div className="dep-ty">
          {depot.types.map((x, i) => {
            const corps = (
              <>
                <b>{x.type.libelle}</b>
                <small>
                  {LIBELLES_FAMILLE[x.type.famille]} · {x.type.redevance ? montant(x.type.redevance) : "sans redevance"}
                </small>
                {x.ferme ? <small>Pas en ligne : {x.ferme}.</small> : ouvertureDe(x) ? <small>{ouvertureDe(x)}</small> : null}
              </>
            );
            return x.ferme ? (
              <div key={x.type.code} className="ferme" style={{ "--i": i } as CSSProperties} aria-disabled="true">
                {corps}
              </div>
            ) : (
              <Link key={x.type.code} href={`${CHEMIN}?rep=${rep.id}&type=${x.type.code}`} style={{ "--i": i } as CSSProperties}>
                {corps}
              </Link>
            );
          })}
        </div>
      </section>
    );
  } else {
    const t = choisi.type;
    const sur = surAutorisation(t.famille);
    const statuts = t.famille === "renouvellement" ? ["valide", "expiree"] : ["valide"];
    const [autorisations, n] = await Promise.all([
      sur ? autorisationsDuTitulaire(sql, rep).then((l) => l.filter((a) => statuts.includes(a.statut))) : Promise.resolve([]),
      nomenclatures(sql, listesDuType(t)),
    ]);
    const champs: Champ[] = sur
      ? [
          { titre: "L'autorisation visée" },
          {
            nom: "autorisation",
            libelle: "AMM",
            type: "choix",
            requis: true,
            large: true,
            options: autorisations.map((a) => ({
              code: a.id,
              libelle: `${a.numero} · ${a.produit ?? "produit non renseigné"}${a.expire_le ? ` · fin de validité ${formatDate(a.expire_le)}` : ""}`,
            })),
            aide: autorisations.length ? undefined : "Aucune AMM en vigueur du titulaire dans votre périmètre.",
          },
          ...champsDuType(t, n),
        ]
      : [...champsProduit(LIGNES_SUBSTANCES), ...champsDuType(t, n)];
    const ouverture = ouvertureDe(choisi);
    contenu = (
      <div className="dep-g">
        <section className="v-card boite">
          <Formulaire
            action={ouvrirDemandeAction}
            champs={champs}
            valeurs={q.autorisation ? { autorisation: q.autorisation } : undefined}
            cache={{ representation: rep.id, type: t.code }}
            envoyer="Ouvrir la demande"
            annuler={`${CHEMIN}?rep=${rep.id}`}
          />
        </section>
        <aside className="dep-a">
          <div className="v-card boite">
            <div className="v-kicker">{LIBELLES_FAMILLE[t.famille]}</div>
            <h2>{t.libelle}</h2>
            <div className="dep-r v-num">{t.redevance ? montant(t.redevance) : "Sans redevance"}</div>
            {ouverture ? <p className="v-help">{ouverture}</p> : null}
            <p className="v-help">
              La demande reçoit son numéro dès qu&apos;elle est ouverte. Vous y joignez ensuite les pièces, réglez la redevance et la déposez : rien
              n&apos;est transmis à l&apos;{infos.agence} avant le dépôt.
            </p>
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

  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace" groupe="Mon espace" titre="Nouvelle demande">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/mon-espace" className="lien">
              Mes demandes
            </Link>
            {rep ? ` · ${rep.organisation}` : ""}
          </div>
          <h1 className="titre">Nouvelle demande</h1>
        </div>
      </div>
      {representations.length ? <EtapesDepot courant={choisi ? 1 : 0} /> : null}
      {choisi && representations.length > 1 ? (
        <p className="v-help">
          Pour {rep!.organisation} · <Link href={CHEMIN} className="lien">changer de titulaire</Link>
        </p>
      ) : null}
      {contenu}
    </Coquille>
  );
}
