import Link from "next/link";
import { notFound } from "next/navigation";
import { definirDroitsAction, reglerRoleAction, reprendreRoleAction, retirerRoleAction } from "@/app/actions/roles";
import { Coquille } from "@/composants/coquille";
import { BoutonAction, Formulaire, type Valeurs } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { EnteteSaisie, lien, options, prm, type Params } from "@/composants/referentiels/commun";
import { Tiroir } from "@/composants/tiroir";
import { exigerCompte, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { droitsParFamille, FAMILLES_DROITS, ficheRole, PROFILS, PROFILS_USAGERS, type Profil } from "@/modules/administration/roles";

export const metadata = { title: "Rôle · SIRI" };

const FAITS: Record<string, string> = {
  cree: "Rôle créé, sans droit : cochez ses droits ci-dessous, puis affectez-le aux comptes.",
  reglages: "Réglages enregistrés et inscrits au journal.",
  droits: "Droits enregistrés et inscrits au journal. Ils s'appliquent dès la prochaine page ouverte par les titulaires.",
  retire: "Rôle retiré : ses titulaires perdent ses droits. Les affectations restent, pour l'historique.",
  repris: "Rôle remis en service : ses titulaires retrouvent ses droits.",
};

export default async function RolePage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "administration.roles")) notFound();
  const { code } = await params;
  const p = await searchParams;
  const { pays, infos } = await paysCourant();
  const jour = aujourdhui(new Date(), infos.fuseau);
  const fiche = await ficheRole(base(pays), decodeURIComponent(code), jour);
  if (!fiche) notFound();
  const { role: r, titulaires, usages } = fiche;

  const chemin = `/administration/roles/${encodeURIComponent(r.code)}`;
  const fait = prm(p, "fait");
  const message = fait ? FAITS[fait] : null;
  const vue = prm(p, "vue");
  const enVigueur = usages.filter((u) => u.statut === "publiee");
  const enBrouillon = usages.filter((u) => u.statut === "brouillon");
  const familles = droitsParFamille();
  const coches: Valeurs = Object.fromEntries(
    FAMILLES_DROITS.map(([prefixe]) => [`droits.${prefixe}`, r.droits.filter((d) => d.startsWith(`${prefixe}.`))]),
  );
  const administre = r.droits.includes("administration.roles");
  const usager = r.espace === "usagers";
  const gereComptes = peut(compte, "administration.comptes");

  return (
    <Coquille compte={compte} pays={infos} actif="/administration/roles" groupe="Administration" titre={r.libelle}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/administration/roles">Rôles et droits</Link> · {PROFILS[r.profil]}
          </div>
          <h1 className="titre">{r.libelle}</h1>
        </div>
        <div className="ref-g">
          <Link className="v-btn ghost" href={lien(chemin, { vue: "reglages" })} scroll={false}>
            <Icone n="reglages" s={18} /> Réglages
          </Link>
        </div>
      </div>
      <div className="chips ref-f mdl-tags">
        {r.actif ? <span className="v-tag t-fait">En service</span> : <span className="v-tag t-warn">Retiré</span>}
        <span className={`v-tag ${usager ? "t-cours" : "t-neutre"}`}>{usager ? "Portail des usagers" : "Agents"}</span>
        <span className="cir-s">Code {r.code}</span>
      </div>
      {r.description ? <p className="v-help par-i">{r.description}</p> : null}
      {message ? (
        <p className="frm-ok par-ok" role="status">
          {message}
        </p>
      ) : null}

      <div className="rol-p">
        <section className="v-card par-s">
          <h2 className="cal-h">Droits</h2>
          {usager ? (
            <p className="v-help">
              Un rôle d&apos;usager ne reçoit pas de droits d&apos;agent : il donne accès au portail, où l&apos;usager ne voit que
              ses propres dossiers et ce que les circuits lui demandent.
            </p>
          ) : (
            <>
              <p className="v-help">
                Les droits ouvrent des écrans et des gestes hors des étapes. Ce qu&apos;un agent fait dans un dossier dépend en plus
                des étapes que les circuits confient à ce rôle.
              </p>
              <Formulaire
                action={definirDroitsAction}
                envoyer="Enregistrer les droits"
                cache={{ role: r.code }}
                valeurs={coches}
                compact
                champs={familles.map((f) => ({
                  nom: `droits.${f.prefixe}`,
                  libelle: f.libelle,
                  type: "cases" as const,
                  options: f.droits.map((d) => ({ code: d.code, libelle: d.libelle })),
                }))}
              />
              {administre ? (
                <p className="v-help rol-n">
                  <Icone n="verrou" s={15} /> Ce rôle administre les rôles. SIRI refuse de retirer ce droit, ou ce rôle, s&apos;il
                  n&apos;en reste pas un autre tenu par un compte actif.
                </p>
              ) : null}
            </>
          )}
        </section>

        <div className="rol-c">
          <section className="v-card par-s">
            <h2 className="cal-h">Titulaires aujourd&apos;hui</h2>
            {titulaires.length ? (
              <ul className="cir-v">
                {titulaires.map((t) => (
                  <li key={`${t.compte_id}-${t.debut}`}>
                    <span>
                      {gereComptes ? (
                        <Link href={`/administration/comptes/${t.compte_id}`}>
                          <b>{t.nom || t.courriel}</b>
                        </Link>
                      ) : (
                        <b>{t.nom || t.courriel}</b>
                      )}
                      <small>
                        {t.direction ?? "Sans direction"} · {t.courriel}
                      </small>
                    </span>
                    <span className="cir-s nw">{t.fin ? `jusqu'au ${formatDate(t.fin)}` : `depuis le ${formatDate(t.debut)}`}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="v-help">Aucun compte actif ne tient ce rôle aujourd&apos;hui.</p>
            )}
            <p className="v-help">
              Les affectations se font dans la fiche de chaque compte
              {gereComptes ? (
                <>
                  {" "}
                  (<Link href="/administration/comptes">Comptes des agents</Link>).
                </>
              ) : (
                " (Administration → Comptes des agents)."
              )}
            </p>
          </section>

          {usager ? null : (
            <section className="v-card par-s">
              <h2 className="cal-h">Dans les circuits</h2>
              {enVigueur.length ? (
                <ul className="cir-v">
                  {enVigueur.map((u) => (
                    <li key={`${u.circuit}-${u.etape}-${u.nature}`}>
                      <span>
                        <Link href={`/parametrage/circuits/${encodeURIComponent(u.circuit)}`}>
                          <b>{u.circuit_libelle}</b>
                        </Link>
                        <small>Étape « {u.etape} »</small>
                      </span>
                      <span className={`v-tag ${u.nature === "agit" ? "t-fait" : "t-warn"}`}>
                        {u.nature === "agit" ? "Agit" : "Reçoit l'escalade"}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="v-help">Aucun circuit en vigueur ne lui confie d&apos;étape.</p>
              )}
              {enBrouillon.length ? (
                <p className="v-help">
                  Aussi dans un brouillon de circuit : {[...new Set(enBrouillon.map((u) => u.circuit_libelle))].join(", ")}.
                </p>
              ) : null}
            </section>
          )}

          <section className="v-card par-s">
            <h2 className="cal-h">{r.actif ? "Retirer le rôle" : "Rôle retiré"}</h2>
            <p className="v-help">
              {r.actif
                ? `Ses titulaires perdraient ses droits et ses étapes${titulaires.length ? ` (${pluriel(titulaires.length, "compte")} aujourd'hui)` : ""}. Un rôle ne s'efface pas : il reste dans l'historique des dossiers et du journal.${enVigueur.length ? " Il faut d'abord le remplacer dans les circuits en vigueur." : ""}`
                : "Ses titulaires n'exercent plus ses droits. Le remettre en service les leur rend."}
            </p>
            {r.actif ? (
              <BoutonAction action={retirerRoleAction} cache={{ role: r.code }} libelle="Retirer le rôle" titre={`Retirer le rôle ${r.libelle}`} />
            ) : (
              <BoutonAction action={reprendreRoleAction} cache={{ role: r.code }} libelle="Remettre en service" classe="v-btn sm" />
            )}
          </section>
        </div>
      </div>

      {vue === "reglages" ? (
        <Tiroir fermer={chemin} kicker="Rôles et droits" titre="Réglages du rôle">
          <EnteteSaisie titre="Réglages" aide="Le code ne change plus : il relie le rôle aux affectations et aux étapes des circuits." />
          <Formulaire
            action={reglerRoleAction}
            envoyer="Enregistrer"
            annuler={chemin}
            cache={{ role: r.code }}
            valeurs={{ libelle: r.libelle, profil: r.profil, description: r.description ?? "" }}
            champs={[
              { nom: "libelle", libelle: "Nom", requis: true, max: 200, large: true },
              {
                nom: "profil",
                libelle: "Profil",
                type: "choix",
                options: options(PROFILS).filter((o) => PROFILS_USAGERS.includes(o.code as Profil) === usager),
                requis: true,
                large: true,
                aide: usager ? "Rôle du portail : il garde un profil d'usager." : "Rôle d'agent : il garde un profil d'agent.",
              },
              { nom: "description", libelle: "Ce qu'il fait", type: "zone", max: 1000 },
            ]}
          />
        </Tiroir>
      ) : null}
    </Coquille>
  );
}
