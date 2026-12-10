import Link from "next/link";
import { notFound } from "next/navigation";
import { finMandatAction, instanceAction, mandatAction } from "@/app/actions/commission";
import { Avatar } from "@/composants/avatar";
import { Coquille } from "@/composants/coquille";
import { Formulaire } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { EnteteSaisie, lien, options, prm, type Params } from "@/composants/referentiels/commun";
import { Tiroir } from "@/composants/tiroir";
import { exigerCompte, peutGererInstances } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { ficheInstance, type FicheInstance } from "@/modules/homologation/commission";
import { LIBELLES_ETAT_MANDAT, LIBELLES_QUALITE } from "@/modules/homologation/commission-regles";

export const metadata = { title: "Instance · SIRI" };

const FAITS: Record<string, string> = {
  creee: "Instance créée : nommez maintenant ses membres.",
  reglages: "Réglages enregistrés et inscrits au journal.",
  mandat: "Membre nommé : il sera convoqué d'office aux séances que couvre son mandat.",
  fin: "Mandat terminé : le membre n'est plus convoqué aux séances après cette date.",
};
const ETAT = { a_venir: "t-cours", en_cours: "t-fait", termine: "t-neutre" } as const;

export default async function InstancePage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peutGererInstances(compte)) notFound();
  const { code } = await params;
  const p = await searchParams;
  const { pays, infos } = await paysCourant();
  const jour = aujourdhui(new Date(), infos.fuseau);
  let f: FicheInstance;
  try {
    f = await ficheInstance(base(pays), compte, decodeURIComponent(code), jour);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const i = f.instance;
  const chemin = `/administration/instances/${encodeURIComponent(i.code)}`;
  const fait = prm(p, "fait");
  const vue = prm(p, "vue");
  const mandatFin = vue === "fin" ? f.mandats.find((m) => m.id === prm(p, "m") && m.etat !== "termine" && !m.termineLe) : undefined;
  const enCours = f.mandats.filter((m) => m.etat === "en_cours");
  const nommes = new Set(f.mandats.filter((m) => m.etat !== "termine").map((m) => m.compteId));

  return (
    <Coquille compte={compte} pays={infos} actif="/administration/instances" groupe="Administration" titre={i.sigle}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/administration/instances">Instances et mandats</Link> · {i.actif ? "en service" : "retirée"}
          </div>
          <h1 className="titre">{i.libelle}</h1>
          <div className="stats">
            <span>
              <b>{enCours.length}</b>
              {enCours.length > 1 ? "membres en fonction" : "membre en fonction"}
            </span>
            <span>
              <b>{i.quorum}</b>quorum
            </span>
          </div>
        </div>
        <div className="ref-g">
          <Link className="v-btn ghost" href={lien(chemin, { vue: "reglages" })} scroll={false}>
            Réglages
          </Link>
          <Link className="v-btn" href={lien(chemin, { vue: "mandat" })} scroll={false}>
            <Icone n="plus" s={18} /> Nommer un membre
          </Link>
        </div>
      </div>
      {fait && FAITS[fait] ? <p className="frm-ok">{FAITS[fait]}</p> : null}
      <p className="v-help par-i">
        Secrétariat : <b>{i.roleLibelle}</b> — ses titulaires préparent les séances, convoquent et arrêtent les avis (écran Séances).
        {enCours.length < i.quorum ? ` Le quorum (${i.quorum}) n'est pas atteint par les membres en fonction : nommez-en d'autres.` : ""}
      </p>
      {f.mandats.length ? (
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Membre</th>
                <th>Qualité</th>
                <th>Mandat</th>
                <th>Acte</th>
                <th>État</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {f.mandats.map((m) => (
                <tr key={m.id} className={m.etat === "termine" ? "retire" : undefined}>
                  <td>
                    <span className="pt-l" style={{ border: 0, padding: 0 }}>
                      <Avatar nom={m.nom} s={28} />
                      <span className="pt-t">
                        <b>{m.nom}</b>
                        <small>{m.discipline}</small>
                      </span>
                    </span>
                  </td>
                  <td data-l="Qualité">{LIBELLES_QUALITE[m.qualite]}</td>
                  <td className="nw" data-l="Mandat">
                    {formatDate(m.debut)} – {formatDate(m.fin)}
                    {m.motifFin ? <div className="v-help">Fin anticipée : {m.motifFin}</div> : null}
                  </td>
                  <td data-l="Acte">{m.acte ?? <span className="cir-s">—</span>}</td>
                  <td data-l="État">
                    <span className={`v-tag ${ETAT[m.etat]}`}>{LIBELLES_ETAT_MANDAT[m.etat]}</span>
                  </td>
                  <td>
                    {m.etat !== "termine" && !m.termineLe ? (
                      <Link className="lien" href={lien(chemin, { vue: "fin", m: m.id })} scroll={false}>
                        Mettre fin
                      </Link>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="equipe" s={28} w={2} />
          <b>Aucun membre</b>
          <span className="v-help">Nommez les membres avec « Nommer un membre ». Un membre sans compte est d&apos;abord invité (Comptes des agents).</span>
        </div>
      )}
      <p className="v-help">{pluriel(f.mandats.length, "mandat")} au total, terminés compris : un mandat ne s&apos;efface pas.</p>

      {vue === "mandat" ? (
        <Tiroir fermer={chemin} kicker={i.sigle} titre="Nommer un membre">
          <EnteteSaisie
            titre="Nommer un membre"
            aide="Le membre siège pour la durée du mandat : il est convoqué d'office aux séances que celui-ci couvre, et ne voit que les dossiers de leur ordre du jour."
          />
          <Formulaire
            action={mandatAction}
            envoyer="Nommer"
            annuler={chemin}
            cache={{ instance: i.id, code: i.code }}
            champs={[
              {
                nom: "compte_id",
                libelle: "Compte",
                type: "choix",
                vide: "Choisir un compte",
                requis: true,
                large: true,
                options: f.comptes.filter((x) => !nommes.has(x.id)).map((x) => ({ code: x.id, libelle: `${x.nom} · ${x.courriel}` })),
                aide: "Un compte de l'espace des agents. Une personne extérieure à l'agence est d'abord invitée (Comptes des agents).",
              },
              { nom: "qualite", libelle: "Qualité", type: "choix", requis: true, options: options(LIBELLES_QUALITE) },
              { nom: "discipline", libelle: "Discipline ou institution représentée", requis: true, max: 120, exemple: "Pharmacologie" },
              { nom: "debut", libelle: "Début du mandat", type: "date", requis: true },
              { nom: "fin", libelle: "Fin du mandat", type: "date", requis: true },
              { nom: "acte", libelle: "Acte de nomination", max: 200, large: true, exemple: "Arrêté n° … du …" },
            ]}
            valeurs={{ qualite: "membre", debut: jour }}
          />
        </Tiroir>
      ) : null}

      {vue === "reglages" ? (
        <Tiroir fermer={chemin} kicker={i.sigle} titre="Réglages de l'instance">
          <EnteteSaisie titre="Réglages" aide="Le secrétariat est le rôle de l'étape du circuit où l'instance rend son avis. Le code ne change pas." />
          <Formulaire
            action={instanceAction}
            envoyer="Enregistrer"
            annuler={chemin}
            cache={{ id: i.id, code: i.code }}
            valeurs={{ libelle: i.libelle, sigle: i.sigle, quorum: String(i.quorum), role_secretariat: i.roleSecretariat, actif: i.actif ? "on" : undefined }}
            champs={[
              { nom: "libelle", libelle: "Nom", requis: true, max: 160, large: true },
              { nom: "sigle", libelle: "Sigle", requis: true, max: 16 },
              { nom: "quorum", libelle: "Quorum (membres présents)", type: "decimal", requis: true },
              { nom: "role_secretariat", libelle: "Secrétariat", type: "choix", options: f.roles, requis: true, large: true },
              { nom: "actif", libelle: "En service", type: "case", aide: "Retirée, l'instance ne tient plus de séance ; son historique reste." },
            ]}
          />
        </Tiroir>
      ) : null}

      {mandatFin ? (
        <Tiroir fermer={chemin} kicker={i.sigle} titre="Mettre fin au mandat">
          <EnteteSaisie
            titre={`Mandat de ${mandatFin.nom}`}
            aide={`Prévu jusqu'au ${formatDate(mandatFin.fin)}. La fin anticipée est définitive et motivée ; le membre n'est plus convoqué après cette date.`}
          />
          <Formulaire
            action={finMandatAction}
            envoyer="Mettre fin au mandat"
            annuler={chemin}
            cache={{ mandat: mandatFin.id, code: i.code }}
            valeurs={{ fin: jour < mandatFin.debut ? mandatFin.debut : jour }}
            champs={[
              { nom: "fin", libelle: "Dernier jour du mandat", type: "date", requis: true },
              { nom: "motif", libelle: "Motif", type: "zone", requis: true, max: 500, exemple: "Démission, changement de fonction…" },
            ]}
          />
        </Tiroir>
      ) : null}
    </Coquille>
  );
}
