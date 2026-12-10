import Link from "next/link";
import { notFound } from "next/navigation";
import type { CSSProperties } from "react";
import { ouvrirMesureAction } from "@/app/actions/homologation-depot";
import { Coquille } from "@/composants/coquille";
import { Formulaire, type Champ } from "@/composants/formulaire";
import { champsDuType, listesDuType } from "@/composants/homologation/champs";
import { Icone } from "@/composants/icones";
import { exigerCompte, peutPrendreMesureAutorisation } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { mesuresPossibles } from "@/modules/homologation/depot";
import { PREFIXE_CHAMP } from "@/modules/homologation/saisie";
import { LIBELLES_MESURE } from "@/modules/homologation/regles";
import { nomenclatures, STATUTS_AUTORISATION, type StatutAutorisation } from "@/modules/referentiels/referentiels";
import { mesureATransmettre } from "@/modules/vigilance/signaux";
import { lienSignal } from "@/modules/vigilance/signaux-regles";

export const metadata = { title: "Prendre une mesure · SIRI" };

// Mesure sur une AMM (HO-PC-0011) : suspension, retrait, levée de la
// suspension, ouverte d'office par l'agence depuis la fiche de l'autorisation.
// Le type de mesure (réglages de l'homologation, famille « mesure »), puis
// son origine et les champs du type. Le dossier naît déposé et suit le
// circuit du type ; l'acte se prépare à son étape d'édition. Venue d'un
// signal de vigilance (?signal=, 0032), elle porte la mesure du signal : même
// AMM, type de même effet, origine proposée.

const CHEMIN = "/dossiers/mesure";

export default async function PrendreUneMesure({ searchParams }: { searchParams: Promise<{ autorisation?: string; type?: string; signal?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutPrendreMesureAutorisation(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const q = await searchParams;
  const jour = aujourdhui(new Date(), infos.fuseau);
  const m = q.autorisation ? await mesuresPossibles(sql, q.autorisation, jour) : null;
  if (!m) notFound();
  const a = m.autorisation;
  const ms = q.signal ? await mesureATransmettre(sql, q.signal) : null;
  const signal = ms && ms.autorisationId === a.id ? ms : null;
  // Un signal demande un effet : les types d'un autre effet sont fermés.
  const types = signal
    ? m.types.map((x) => (x.ferme || x.type.mesure === signal.effet ? x : { ...x, ferme: `le signal ${signal.signal} demande « ${signal.libelle} »` }))
    : m.types;
  const choisi = q.type && !m.enCours ? (types.find((x) => x.type.code === q.type && !x.ferme) ?? null) : null;
  const ici = `${CHEMIN}?autorisation=${a.id}${signal ? `&signal=${signal.id}` : ""}`;

  let contenu: React.ReactNode;
  if (!m.version) {
    contenu = (
      <div className="vide-c">
        <Icone n="horloge" s={28} w={2} />
        <b>Les réglages de l&apos;homologation ne sont pas publiés</b>
        <span className="v-help">Publiez-les (Paramétrage → Homologation) : les types de mesure et leurs circuits en viennent.</span>
      </div>
    );
  } else if (m.enCours) {
    contenu = (
      <div className="vide-c">
        <Icone n="dossiers" s={28} w={2} />
        <b>Une mesure est déjà en cours sur cette AMM</b>
        <span className="v-help">
          « {m.enCours.libelle} »,{" "}
          <Link href={`/dossiers/${m.enCours.numero}`} className="lien">
            dossier {m.enCours.numero}
          </Link>{" "}
          : la mener à son terme avant d&apos;en ouvrir une autre.
        </span>
      </div>
    );
  } else if (!types.length) {
    contenu = (
      <div className="vide-c">
        <Icone n="reglages" s={28} w={2} />
        <b>Aucun type de mesure dans les réglages</b>
        <span className="v-help">
          Ajoutez-en dans Paramétrage → Homologation (nature « Mesure sur une autorisation »), avec le circuit qu&apos;elle suit, puis publiez.
        </span>
      </div>
    );
  } else if (!choisi) {
    contenu = (
      <section className="dep-s">
        <h2 className="v-h2">Quelle mesure ?</h2>
        <div className="dep-ty">
          {types.map((x, i) => {
            const corps = (
              <>
                <b>{x.type.libelle}</b>
                <small>{x.type.mesure ? LIBELLES_MESURE[x.type.mesure] : "Mesure"}</small>
                {x.ferme ? <small>Indisponible : {x.ferme}.</small> : null}
              </>
            );
            return x.ferme ? (
              <div key={x.type.code} className="ferme" style={{ "--i": i } as CSSProperties} aria-disabled="true">
                {corps}
              </div>
            ) : (
              <Link key={x.type.code} href={`${ici}&type=${x.type.code}`} style={{ "--i": i } as CSSProperties}>
                {corps}
              </Link>
            );
          })}
        </div>
      </section>
    );
  } else {
    const t = choisi.type;
    const n = await nomenclatures(sql, listesDuType(t));
    const champs: Champ[] = [
      {
        nom: "origine",
        libelle: "Origine de la mesure",
        requis: true,
        max: 120,
        large: true,
        exemple: "Direction de la pharmacovigilance, signal n° …",
        aide: "Le service, l'instance ou le signalement qui la demande : repris dans l'acte.",
      },
      // Ouverte d'office, la mesure est déposée aussitôt : ses champs obligatoires le sont dès maintenant.
      ...champsDuType(t, n).map((c): Champ => {
        const def = "nom" in c ? t.champs.find((x) => PREFIXE_CHAMP + x.code === c.nom) : undefined;
        return def?.obligatoire && "nom" in c ? { ...c, requis: true, aide: def.aide || undefined } : c;
      }),
    ];
    contenu = (
      <div className="dep-g">
        <section className="v-card boite">
          <Formulaire
            action={ouvrirMesureAction}
            champs={champs}
            valeurs={signal ? { origine: `Vigilance, signal ${signal.signal}` } : undefined}
            cache={{ autorisation: a.id, type: t.code, ...(signal ? { mesure_signal: signal.id } : {}) }}
            envoyer="Ouvrir la mesure"
            annuler={ici}
          />
        </section>
        <aside className="dep-a">
          <div className="v-card boite">
            <div className="v-kicker">{t.mesure ? LIBELLES_MESURE[t.mesure] : "Mesure"}</div>
            <h2>{t.libelle}</h2>
            <p className="v-help">
              La mesure est ouverte d&apos;office : ni demandeur ni redevance. Le dossier reçoit son numéro et entre aussitôt dans son circuit ; l&apos;acte
              se prépare à l&apos;étape d&apos;édition, se signe au parapheur, puis est notifié au titulaire. Il prend effet à sa signature.
            </p>
          </div>
        </aside>
      </div>
    );
  }

  return (
    <Coquille compte={compte} pays={infos} actif="/referentiels/produits" groupe="Référentiels" titre="Prendre une mesure">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/referentiels/produits" className="lien">
              Produits et AMM
            </Link>
            {` · AMM ${a.numero}`}
          </div>
          <h1 className="titre">Mesure sur une autorisation</h1>
        </div>
      </div>
      <p className="v-help">
        {a.produit ?? "Produit non renseigné"}
        {a.titulaire ? ` · ${a.titulaire}` : ""} · {(STATUTS_AUTORISATION[a.statut as StatutAutorisation] ?? a.statut).toLowerCase()}
        {a.statut === "suspendue" && a.suspension_fin ? ` jusqu'au ${formatDate(a.suspension_fin)}` : ""}
        {a.expire_le ? ` · valable jusqu'au ${formatDate(a.expire_le)}` : ""}
        {choisi ? (
          <>
            {" · "}
            <Link href={ici} className="lien">
              changer de mesure
            </Link>
          </>
        ) : null}
      </p>
      {signal ? (
        <div className="v-card boite" style={{ marginBottom: 16 }}>
          <div className="v-kicker">Demandée par la vigilance</div>
          <p>
            <Link href={lienSignal(signal.signal)} className="lien">
              Signal {signal.signal}
            </Link>{" "}
            : {signal.libelle}. {signal.description}
          </p>
          <p className="v-help">Le dossier ouvert ici porte la mesure du signal ; son pilote est prévenu et constatera la mise en œuvre une fois l&apos;acte signé.</p>
        </div>
      ) : null}
      {contenu}
    </Coquille>
  );
}
