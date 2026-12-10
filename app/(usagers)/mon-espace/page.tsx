import Link from "next/link";
import type { CSSProperties } from "react";
import { Anneau, BarreEtapes } from "@/composants/avancement";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { dossiersDuDemandeur, type DossierUsager } from "@/modules/circuits/corbeille";
import { representationsDuCompte } from "@/modules/homologation/depot";

export const metadata = { title: "Mes demandes · SIRI" };

// Portail du demandeur (maquette « Mes demandes ») : ce qui attend un geste de
// sa part en tête — tant qu'il n'a pas répondu, le délai de l'agence est
// suspendu —, puis ce qui est en cours à l'agence, puis ce qui est terminé.

function CarteEnCours({ d, i }: { d: DossierUsager; i: number }) {
  return (
    <Link href={`/mon-espace/${d.numero}`} className="us-c" style={{ "--i": i } as CSSProperties}>
      <Anneau rang={d.rang} total={d.total} />
      <span className="us-t">
        <b>{d.numero}</b>
        <span>{d.objet}</span>
        <small>{d.statut === "en_cours" ? `${d.etapeLibelle} · depuis le ${formatDate(d.dateDepot)}` : "Terminée"}</small>
      </span>
      <span className="us-p">
        <BarreEtapes rang={d.rang} total={d.total} libelle={d.etapeLibelle} />
      </span>
    </Link>
  );
}

export default async function MonEspace() {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const [dossiers, representations] = await Promise.all([dossiersDuDemandeur(sql, compte), representationsDuCompte(sql, compte.id)]);
  const aFaire = dossiers.filter((d) => d.statut === "en_cours" && (d.chezMoi || d.aDeposer));
  const enCours = dossiers.filter((d) => d.statut === "en_cours" && !aFaire.includes(d));
  const finis = dossiers.filter((d) => d.statut !== "en_cours");
  const titulaires = [...new Set(representations.map((r) => r.organisation))];
  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace" groupe="Mon espace" titre="Mes demandes">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Portail des usagers{titulaires.length ? ` · ${titulaires.join(", ")}` : ""}</div>
          <h1 className="titre">Mes demandes</h1>
        </div>
        {representations.length ? (
          <Link className="v-btn" href="/mon-espace/demandes/nouvelle">
            <Icone n="plus" s={16} w={2.2} />
            Nouvelle demande
          </Link>
        ) : null}
      </div>

      {aFaire.length ? (
        <>
          <div className="gt-h">
            <h2>À faire de votre part</h2>
            <span className="gt-n">{aFaire.length}</span>
            <span className="v-help">Tant que vous n&apos;avez pas répondu, le délai de l&apos;{infos.agence} est suspendu.</span>
          </div>
          <div className="cartes">
            {aFaire.map((d, i) => {
              const lien = d.aDeposer && d.fonction === "rs" ? `/mon-espace/demandes/${d.numero}` : `/mon-espace/${d.numero}`;
              return (
                <article key={d.id} className="tc warn" style={{ "--i": i } as CSSProperties} aria-label={`${d.numero}, ${d.objet}`}>
                  <Link href={lien} className="tc-lien" aria-label={`Ouvrir ${d.numero}`} />
                  <div className="tc-h">
                    <span className="tc-id">{d.numero}</span>
                    <span className="v-tag t-warn">{d.aDeposer ? "À déposer" : "À vous"}</span>
                  </div>
                  <div className="tc-o">{d.objet}</div>
                  <div className="tc-d">
                    <Icone n={d.aDeposer ? "depot" : "horloge"} s={14} />
                    <span>{d.aDeposer ? (d.fonction === "rs" ? "Pièces, formulaire et redevance, puis dépôt" : "Pièces et formulaire, puis dépôt") : d.etapeLibelle}</span>
                  </div>
                  <div className="tc-f">
                    <span className="v-help">Ouverte le {formatDate(d.dateDepot)}</span>
                    <span className="v-btn sm">{d.aDeposer ? "Compléter et déposer" : "Répondre"}</span>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      ) : null}

      {enCours.length ? (
        <>
          <div className="gt-h">
            <h2>En cours à l&apos;{infos.agence}</h2>
            <span className="gt-n">{enCours.length}</span>
            <span className="v-help">SIRI vous prévient à chaque étape qui vous revient.</span>
          </div>
          <div className="cartes">
            {enCours.map((d, i) => (
              <CarteEnCours key={d.id} d={d} i={i} />
            ))}
          </div>
        </>
      ) : null}

      {finis.length ? (
        <>
          <div className="gt-h">
            <h2>Terminées</h2>
            <span className="gt-n">{finis.length}</span>
          </div>
          <div className="cartes">
            {finis.map((d, i) => (
              <CarteEnCours key={d.id} d={d} i={i} />
            ))}
          </div>
        </>
      ) : null}

      {!dossiers.length ? (
        <div className="vide-c">
          <Icone n="dossiers" s={28} w={2} />
          <b>Aucune demande pour l&apos;instant</b>
          <span className="v-help">
            {representations.length
              ? "« Nouvelle demande » ouvre une demande : vous y joignez les pièces, réglez la redevance et la déposez."
              : `Vos demandes à l'${infos.agence} apparaîtront ici, avec l'étape où elles se trouvent. Pour déposer au nom d'un laboratoire, son responsable ou l'agence vous y habilite.`}
          </span>
        </div>
      ) : null}
    </Coquille>
  );
}
