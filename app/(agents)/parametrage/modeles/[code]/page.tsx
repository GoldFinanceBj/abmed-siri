import Link from "next/link";
import { notFound } from "next/navigation";
import {
  apercuModeleAction,
  enregistrerVersionAction,
  reglerModeleAction,
  reprendreModeleAction,
  retirerModeleAction,
} from "@/app/actions/modeles";
import { Coquille } from "@/composants/coquille";
import { BoutonAction, Formulaire } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { EditeurModele, type FamilleChamps } from "@/composants/parametrage/editeur-modele";
import { EnteteSaisie, lien, options, prm, type Params } from "@/composants/referentiels/commun";
import { Tiroir } from "@/composants/tiroir";
import { exigerCompte, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatHorodatage, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { LIBELLES_FONCTIONS } from "@/modules/circuits/definition";
import { CHAMPS, FAMILLES_CHAMPS } from "@/modules/documents/gabarit";
import { ficheModele, VISIBILITES } from "@/modules/parametrage/modeles";

export const metadata = { title: "Modèle de document · SIRI" };

const FAITS: Record<string, string> = {
  cree: "Modèle créé en version 1 : rédigez son texte, l'aperçu se remplit à mesure.",
  reglages: "Réglages enregistrés et inscrits au journal. Les documents déjà produits gardent leur titre.",
  retire: "Modèle retiré : il n'est plus proposé ni produit. Les documents déjà produits restent valables.",
  repris: "Modèle remis en service.",
};

const familles: FamilleChamps[] = FAMILLES_CHAMPS.map(([prefixe, libelle]) => ({
  libelle,
  champs: Object.entries(CHAMPS)
    .filter(([cle]) => cle.startsWith(`${prefixe}.`))
    .map(([cle, l]) => ({ cle, libelle: l })),
}));

export default async function ModelePage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "parametrage.modeles")) notFound();
  const { code } = await params;
  const p = await searchParams;
  const { pays, infos } = await paysCourant();
  const fiche = await ficheModele(base(pays), decodeURIComponent(code));
  if (!fiche) notFound();
  const { modele: m, versions, usages } = fiche;
  const derniere = versions[0];
  if (!derniere) notFound();

  const chemin = `/parametrage/modeles/${encodeURIComponent(m.code)}`;
  const depuisN = Number(prm(p, "depuis"));
  const depuis = versions.find((v) => v.numero === depuisN && v.numero !== derniere.numero) ?? null;
  const fait = prm(p, "fait");
  const message = fait === "version" ? `Version ${prm(p, "n") ?? ""} enregistrée et inscrite au journal. Les prochains documents la suivront.` : fait ? FAITS[fait] : null;
  const vue = prm(p, "vue");
  const enVigueur = usages.filter((u) => u.statut === "publiee");
  const enBrouillon = usages.filter((u) => u.statut === "brouillon");

  return (
    <Coquille compte={compte} pays={infos} actif="/parametrage/modeles" groupe="Paramétrage" titre={m.libelle}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/parametrage/modeles">Modèles de documents</Link> · {LIBELLES_FONCTIONS[m.fonction]}
          </div>
          <h1 className="titre">{m.libelle}</h1>
        </div>
        <div className="ref-g">
          <Link className="v-btn ghost" href={lien(chemin, { vue: "reglages" })} scroll={false}>
            <Icone n="reglages" s={18} /> Réglages
          </Link>
          <a className="v-btn ghost" href={`/api/modeles/${encodeURIComponent(m.code)}/essai?v=${derniere.numero}`} target="_blank" rel="noopener">
            <Icone n="telecharger" s={18} /> PDF d&apos;essai
          </a>
        </div>
      </div>
      <div className="chips ref-f mdl-tags">
        <span className="v-tag t-fait">Version {derniere.numero} en vigueur</span>
        <span className={`v-tag ${m.visibilite === "dossier" ? "t-cours" : "t-neutre"}`}>
          {m.visibilite === "dossier" ? "Remis au demandeur" : "Reste à l'agence"}
        </span>
        {m.actif ? null : <span className="v-tag t-warn">Retiré</span>}
        <span className="cir-s">Code {m.code}</span>
      </div>
      {message ? (
        <p className="frm-ok par-ok" role="status">
          {message}
        </p>
      ) : null}

      <EditeurModele
        key={`${derniere.numero}-${depuis?.numero ?? ""}`}
        code={m.code}
        titre={m.libelle}
        numero={derniere.numero}
        initial={(depuis ?? derniere).gabarit}
        depuis={depuis?.numero ?? null}
        familles={familles}
        enregistrer={enregistrerVersionAction}
        apercu={apercuModeleAction}
      />

      <div className="mdl-bas">
        <section className="v-card par-s">
          <h2 className="cal-h">Où il est produit</h2>
          {enVigueur.length ? (
            <ul className="cir-v">
              {enVigueur.map((u) => (
                <li key={`${u.circuit}-${u.etape}-${u.action}`}>
                  <span>
                    <Link href={`/parametrage/circuits/${encodeURIComponent(u.circuit)}`}>
                      <b>{u.circuit_libelle}</b>
                    </Link>
                    <small>
                      Étape « {u.etape} », action « {u.action} »
                    </small>
                  </span>
                  <span className="v-tag t-fait">Version {u.version}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="v-help">
              Aucun circuit en vigueur ne le produit. Il reste proposé dans « Produire un document » de la fiche des dossiers{" "}
              {m.fonction === "transverse" ? "de toutes les fonctions" : `de la fonction ${LIBELLES_FONCTIONS[m.fonction]}`}
              {m.actif ? "" : " — une fois remis en service"}.
            </p>
          )}
          {enBrouillon.length ? (
            <p className="v-help">
              Aussi dans un brouillon de circuit :{" "}
              {[...new Set(enBrouillon.map((u) => u.circuit_libelle))].join(", ")}.
            </p>
          ) : null}
          <p className="v-help">Pour le relier à une étape : Paramétrage → Circuits, suite de l&apos;étape, « Documents produits ».</p>
        </section>
        <section className="v-card par-s">
          <h2 className="cal-h">Versions</h2>
          <ul className="cir-v">
            {versions.map((v) => (
              <li key={v.numero}>
                <span>
                  <b>Version {v.numero}</b>
                  <small>
                    {formatHorodatage(v.cree_le, infos.fuseau)}
                    {v.auteur ? ` · ${v.auteur}` : ""}
                  </small>
                  <small>{v.documents ? pluriel(v.documents, "document produit", "documents produits") : "Aucun document produit"}</small>
                  <span className="mdl-vl">
                    <a href={`/api/modeles/${encodeURIComponent(m.code)}/essai?v=${v.numero}`} target="_blank" rel="noopener">
                      PDF d&apos;essai
                    </a>
                    {v.numero !== derniere.numero ? (
                      <Link href={lien(chemin, { depuis: String(v.numero) })} scroll={false}>
                        Repartir de cette version
                      </Link>
                    ) : null}
                  </span>
                </span>
                {v.numero === derniere.numero ? <span className="v-tag t-fait">En vigueur</span> : <span className="v-tag t-neutre">Remplacée</span>}
              </li>
            ))}
          </ul>
          <div className="cir-danger">
            {m.actif ? (
              <>
                <span className="v-help">Retiré, il n&apos;est plus proposé ni produit ; les documents déjà produits restent valables.</span>
                <BoutonAction action={retirerModeleAction} cache={{ modele: m.code }} libelle="Retirer le modèle" />
              </>
            ) : (
              <>
                <span className="v-help">Ce modèle est retiré : il n&apos;est plus proposé ni produit.</span>
                <BoutonAction action={reprendreModeleAction} cache={{ modele: m.code }} libelle="Remettre en service" classe="v-btn sm" />
              </>
            )}
          </div>
        </section>
      </div>

      {vue === "reglages" ? (
        <Tiroir fermer={chemin} kicker={m.libelle} titre="Réglages du modèle">
          <EnteteSaisie titre="Réglages du modèle" aide="Les documents déjà produits gardent leur titre et leur destinataire." />
          <Formulaire
            action={reglerModeleAction}
            envoyer="Enregistrer"
            annuler={chemin}
            cache={{ modele: m.code }}
            valeurs={{ libelle: m.libelle, fonction: m.fonction, visibilite: m.visibilite }}
            champs={[
              { nom: "libelle", libelle: "Nom", requis: true, max: 200, large: true, aide: "C'est aussi le titre des documents produits." },
              { nom: "fonction", libelle: "Fonction GBT", type: "choix", options: options(LIBELLES_FONCTIONS), requis: true },
              { nom: "visibilite", libelle: "Remis à", type: "choix", options: options(VISIBILITES), requis: true },
            ]}
          />
        </Tiroir>
      ) : null}
    </Coquille>
  );
}
