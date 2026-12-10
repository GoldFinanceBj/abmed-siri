import Link from "next/link";
import { Coquille } from "@/composants/coquille";
import { Icone, type NomIcone } from "@/composants/icones";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, jourLong } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { corbeille, type Tache } from "@/modules/circuits/corbeille";
import { questionnaireEnAttente } from "@/modules/support/support";

export const metadata = { title: "Mes tâches · SIRI" };

function Alerte({ titre, liste, niveau, icone, vide }: { titre: string; liste: Tache[]; niveau: string; icone: NomIcone; vide: string }) {
  return (
    <div className={`alerte-c ${niveau}${liste.length ? "" : " calme"}`}>
      <div className="al-h">
        <span className="al-ic">
          <Icone n={icone} s={18} />
        </span>
        <span>{titre}</span>
      </div>
      <div className="al-n">
        <span className="cpt">{liste.length}</span>
      </div>
      <div className="al-s">
        {liste[0] ? (
          <>
            <b>{liste[0].numero}</b> · {liste[0].reste}
          </>
        ) : (
          vide
        )}
      </div>
    </div>
  );
}

export default async function Aujourdhui() {
  const compte = await exigerCompte("agents");
  const { pays, infos } = await paysCourant();
  const jour = aujourdhui(new Date(), infos.fuseau);
  const sql = base(pays);
  const [taches, sus] = await Promise.all([corbeille(sql, compte, jour), questionnaireEnAttente(sql, compte, jour)]);
  const crit = taches.filter((t) => t.niveau === "crit");
  const warn = taches.filter((t) => t.niveau === "warn");
  const groupes = new Map<string, Tache[]>();
  for (const t of taches) groupes.set(t.etapeLibelle, [...(groupes.get(t.etapeLibelle) ?? []), t]);
  const prenom = compte.prenom ?? compte.nom.split(" ")[0];
  return (
    <Coquille compte={compte} pays={infos} actif="/aujourdhui" groupe="Mon travail" titre="Mes tâches" nombres={{ taches: taches.length }}>
      <section className="accueil">
        <div className="acc-t">
          <div className="v-kicker">{jourLong(new Date(), infos.fuseau)}</div>
          <h1 className="titre">Bonjour {prenom}</h1>
          <p className="acc-p">
            {taches.length ? (
              <>
                <b>
                  {taches.length} dossier{taches.length > 1 ? "s vous attendent" : " vous attend"}
                </b>
                {crit.length ? (
                  <>
                    , dont <b className="c-crit">{crit.length} en retard</b>
                  </>
                ) : null}
                .
              </>
            ) : compte.roles.length ? (
              "Rien ne vous attend : vos dossiers sont chez d'autres intervenants."
            ) : (
              "Aucun rôle ne vous est encore attribué : l'administrateur de l'agence vous en donnera un."
            )}
          </p>
        </div>
      </section>
      {sus ? (
        <div className="v-card par-s sup-sus" role="status">
          <div>
            <b>Votre avis sur SIRI</b>
            <p className="v-help">
              « {sus.titre} » : dix affirmations, deux minutes, sans votre nom. Ouvert jusqu&apos;au {formatDate(sus.fermee_le)}.
            </p>
          </div>
          <Link className="v-btn" href="/support/avis">
            Répondre
          </Link>
        </div>
      ) : null}
      <div className="alertes">
        <Alerte titre="En retard" liste={crit} niveau="crit" icone="alerte" vide="Aucun délai dépassé" />
        <Alerte titre="Sous 48 h" liste={warn} niveau="warn" icone="horloge" vide="Rien d'imminent" />
        <Alerte titre="À traiter" liste={taches} niveau="cours" icone="taches" vide="Votre file est vide" />
      </div>
      {taches.length ? (
        <div className="groupes">
          {[...groupes].map(([etape, l]) => (
            <section key={etape} className={`grp-taches${l.length > 1 ? " large" : ""}`}>
              <div className="gt-h">
                <h2>{etape}</h2>
                <span className="gt-n">{l.length}</span>
              </div>
              <div className="cartes">
                {l.map((t) => (
                  <article key={t.etapeId} className={`tc ${t.niveau}`} aria-label={`${t.numero}, ${t.objet}`}>
                    <Link href={`/dossiers/${t.numero}`} className="tc-lien" aria-label={`Ouvrir ${t.numero}`} />
                    <div className="tc-h">
                      <span className="tc-id">{t.numero}</span>
                      <span className={`v-tag t-${t.niveau === "crit" ? "alerte" : t.niveau}`}>{t.reste}</span>
                    </div>
                    <div className="tc-o">{t.objet}</div>
                    <div className="tc-d" title={`À l'étape depuis le ${formatDate(t.dateEntree)}`}>
                      <Icone n="horloge" s={14} />
                      <span>{t.echeance ? `Échéance le ${formatDate(t.echeance)}` : `Depuis le ${formatDate(t.dateEntree)}`}</span>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className="vide-c">
          <Icone n="check" s={28} w={2} />
          <b>Tout est à jour</b>
          <span className="v-help">Les dossiers vous reviendront à l&apos;étape où le circuit vous attend ; la cloche vous prévient.</span>
        </div>
      )}
    </Coquille>
  );
}
