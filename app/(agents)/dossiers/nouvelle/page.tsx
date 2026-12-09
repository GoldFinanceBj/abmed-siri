import Link from "next/link";
import { notFound } from "next/navigation";
import type { CSSProperties } from "react";
import { ouvrirDemandeAction } from "@/app/actions/homologation-depot";
import { Coquille } from "@/composants/coquille";
import { Formulaire, type Champ } from "@/composants/formulaire";
import { champsDuType, champsProduit, listesDuType } from "@/composants/homologation/champs";
import { EtapesDepot } from "@/composants/homologation/etapes-depot";
import { Icone } from "@/composants/icones";
import { Recherche } from "@/composants/referentiels/commun";
import { exigerCompte, peutOuvrirDemandeHorsPlateforme } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { autorisationsDuTitulaire, typesAuDepot } from "@/modules/homologation/depot";
import { surAutorisation } from "@/modules/homologation/depot-regles";
import { LIBELLES_FAMILLE } from "@/modules/homologation/regles";
import { LIGNES_SUBSTANCES } from "@/modules/homologation/saisie";
import { estUuid, ficheOrganisation, listeOrganisations, nomenclatures } from "@/modules/referentiels/referentiels";

export const metadata = { title: "Demande reçue hors plateforme · SIRI" };

// Demande d'homologation reçue sur papier (ou par courriel), saisie à
// l'agence pour le compte du titulaire : le titulaire, le type de demande
// (tous les types, y compris ceux qui ne se déposent pas en ligne), puis
// l'identification du produit ou l'AMM visée et le formulaire du type. Pièces
// numérisées, quittance et dépôt se font sur la page de saisie du dossier.

const CHEMIN = "/dossiers/nouvelle";
const LIMITE = 60;
const montant = (n: number) => `${n.toLocaleString("fr-FR")} FCFA`;

export default async function NouvelleDemandeAgence({ searchParams }: { searchParams: Promise<{ q?: string; org?: string; type?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutOuvrirDemandeHorsPlateforme(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const q = await searchParams;
  const jour = aujourdhui(new Date(), infos.fuseau);
  const [fiche, depot] = await Promise.all([estUuid(q.org) ? ficheOrganisation(sql, q.org) : null, typesAuDepot(sql, jour, "hors_plateforme")]);
  const org = fiche?.actif && fiche.types.includes("titulaire") ? fiche : null;
  const titulaires = org ? [] : (await listeOrganisations(sql, { q: q.q, type: "titulaire" }, LIMITE + 1)).filter((o) => o.actif);
  const choisi = org && q.type ? (depot.types.find((x) => x.type.code === q.type && !x.ferme) ?? null) : null;
  const nomOrg = org ? (org.sigle ? `${org.raison_sociale} (${org.sigle})` : org.raison_sociale) : "";

  let contenu: React.ReactNode;
  if (!depot.version) {
    contenu = (
      <div className="vide-c">
        <Icone n="horloge" s={28} w={2} />
        <b>Les réglages de l&apos;homologation ne sont pas publiés</b>
        <span className="v-help">Publiez-les (Paramétrage → Homologation) : les types de demande, leurs pièces et leurs redevances en viennent.</span>
      </div>
    );
  } else if (!org) {
    contenu = (
      <section className="dep-s">
        <h2 className="v-h2">Pour quel titulaire ?</h2>
        <Recherche chemin={CHEMIN} q={q.q} exemple="Raison sociale, sigle, identifiant national, ville…" />
        {titulaires.length ? (
          <div className="dep-ty">
            {titulaires.slice(0, LIMITE).map((o, i) => (
              <Link key={o.id} href={`${CHEMIN}?org=${o.id}`} style={{ "--i": i } as CSSProperties}>
                <b>{o.raison_sociale}</b>
                <small>{[o.sigle, o.ville, o.pays].filter(Boolean).join(" · ")}</small>
              </Link>
            ))}
          </div>
        ) : (
          <p className="v-help">
            Aucun titulaire ne correspond. Un nouveau titulaire s&apos;inscrit d&apos;abord dans{" "}
            <Link href="/referentiels/organisations?vue=nouveau&type=titulaire" className="lien">
              Référentiels → Organisations
            </Link>
            .
          </p>
        )}
        {titulaires.length > LIMITE ? <p className="v-help">Les {LIMITE} premiers sont affichés : précisez la recherche.</p> : null}
      </section>
    );
  } else if (!choisi) {
    contenu = (
      <section className="dep-s">
        <h2 className="v-h2">Quel type de demande ?</h2>
        <p className="v-help" style={{ margin: 0 }}>
          Tous les types sont proposés, y compris ceux qui ne se déposent pas en ligne. Les pièces et la redevance sont celles des réglages en vigueur
          (version {depot.version.numero}).
        </p>
        <div className="dep-ty">
          {depot.types.map((x, i) => {
            const corps = (
              <>
                <b>{x.type.libelle}</b>
                <small>
                  {LIBELLES_FAMILLE[x.type.famille]} · {x.type.redevance ? montant(x.type.redevance) : "sans redevance"}
                </small>
                {x.ferme ? <small>Indisponible : {x.ferme}.</small> : null}
              </>
            );
            return x.ferme ? (
              <div key={x.type.code} className="ferme" style={{ "--i": i } as CSSProperties} aria-disabled="true">
                {corps}
              </div>
            ) : (
              <Link key={x.type.code} href={`${CHEMIN}?org=${org.id}&type=${x.type.code}`} style={{ "--i": i } as CSSProperties}>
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
      sur ? autorisationsDuTitulaire(sql, { organisation_id: org.id, produits: null }).then((l) => l.filter((a) => statuts.includes(a.statut))) : Promise.resolve([]),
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
            aide: autorisations.length ? undefined : "Le titulaire n'a aucune AMM en vigueur à laquelle ce type s'applique.",
          },
          ...champsDuType(t, n),
        ]
      : [...champsProduit(LIGNES_SUBSTANCES), ...champsDuType(t, n)];
    contenu = (
      <div className="dep-g">
        <section className="v-card boite">
          <Formulaire
            action={ouvrirDemandeAction}
            champs={champs}
            cache={{ organisation: org.id, type: t.code }}
            envoyer="Ouvrir la demande"
            annuler={`${CHEMIN}?org=${org.id}`}
          />
        </section>
        <aside className="dep-a">
          <div className="v-card boite">
            <div className="v-kicker">{LIBELLES_FAMILLE[t.famille]}</div>
            <h2>{t.libelle}</h2>
            <div className="dep-r v-num">{t.redevance ? montant(t.redevance) : "Sans redevance"}</div>
            <p className="v-help">
              La demande reçoit son numéro dès qu&apos;elle est ouverte. Les pièces se numérisent ensuite sur sa page de saisie, avec la quittance de la
              redevance ; le dépôt la fait entrer dans le circuit.
            </p>
          </div>
          {t.pieces.length ? (
            <div className="v-card boite">
              <h2>Pièces du dossier papier</h2>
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
    <Coquille compte={compte} pays={infos} actif="/dossiers" groupe="Dossiers" titre="Demande reçue hors plateforme">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/dossiers" className="lien">
              Dossiers
            </Link>
            {org ? ` · ${nomOrg}` : ""}
          </div>
          <h1 className="titre">Demande d&apos;homologation reçue hors plateforme</h1>
        </div>
      </div>
      {depot.version ? <EtapesDepot courant={choisi ? 1 : 0} /> : null}
      {org ? (
        <p className="v-help">
          Pour {nomOrg} · <Link href={CHEMIN} className="lien">changer de titulaire</Link>
        </p>
      ) : null}
      {contenu}
    </Coquille>
  );
}
