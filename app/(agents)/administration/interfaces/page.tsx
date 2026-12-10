import Link from "next/link";
import { notFound } from "next/navigation";
import {
  basculerConnecteurAction,
  creerJetonAction,
  reglerConnecteurAction,
  renouvelerJetonAction,
  revoquerJetonAction,
  testerConnecteurAction,
} from "@/app/actions/interfaces";
import { ConsoleInterfaces, type VueConnecteur } from "@/composants/administration/interfaces";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { lien, prm, type Params } from "@/composants/referentiels/commun";
import { exigerCompte, peutGererInterfaces } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { formatHorodatage, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { POINTS } from "@/modules/interfaces/api-v1";
import { appelsRecents, jetonsDuConnecteur, listeConnecteurs } from "@/modules/interfaces/interfaces";
import { AUTHENTIFICATIONS, DUREES_JETON, etiquetteEtat, FREQUENCES, MODES, PORTEES, REFUS, SENS } from "@/modules/interfaces/regles";

export const metadata = { title: "Interfaces · SIRI" };

const CHEMIN = "/administration/interfaces";

// Administration → Interfaces (droit administration.interfaces ; PAR-06,
// TEC-06, TEC-07) : les connecteurs avec les systèmes tiers, leurs jetons,
// le suivi des appels reçus sur l'API et les points de l'API v1.

export default async function Interfaces({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peutGererInterfaces(compte)) notFound();
  const refus = prm(await searchParams, "appels") === "refus";
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const h = (d: Date) => formatHorodatage(d, infos.fuseau);
  const connecteurs = await listeConnecteurs(sql, compte);
  const [jetons, appels] = await Promise.all([
    Promise.all(connecteurs.map((c) => (c.mode === "api" ? jetonsDuConnecteur(sql, compte, c.code) : Promise.resolve(null)))),
    appelsRecents(sql, compte, { refus, limite: 50 }),
  ]);
  const vues: VueConnecteur[] = connecteurs.map((c, i) => {
    const variable = `${pays.toUpperCase()}_CONNECTEUR_${c.code.toUpperCase()}_SECRET`;
    return {
      code: c.code,
      libelle: c.libelle,
      objet: c.objet,
      sens: SENS[c.sens] ?? c.sens,
      mode: c.mode,
      modeLibelle: MODES[c.mode],
      etat: c.etat,
      etiquette: etiquetteEtat(c),
      environnement: c.environnement,
      adresse: c.adresse,
      authentification: c.authentification,
      frequence: c.frequence,
      portees: c.portees,
      limite: c.limite_minute,
      coupe: c.coupe_le ? { le: h(c.coupe_le), par: c.coupe_par, motif: c.motif_coupure ?? "" } : null,
      modifie: c.modifie_par ? `${h(c.modifie_le)} par ${c.modifie_par}` : null,
      activite: {
        recents: c.activite.recents,
        refus: c.activite.refus,
        dernier: c.activite.dernier ? h(c.activite.dernier) : null,
        jetons: c.activite.jetonsValables,
      },
      jetons:
        jetons[i]?.map((j) => ({
          id: j.id,
          libelle: j.libelle,
          prefixe: j.prefixe,
          portees: j.portees,
          cree: h(j.cree_le),
          par: j.cree_par,
          expire: h(j.expire_le),
          etat: j.etat,
          revoque: j.revoque_le ? h(j.revoque_le) : null,
          motif: j.motif_revocation,
          remplace: j.remplace,
          dernierAppel: j.dernier_appel_le ? h(j.dernier_appel_le) : null,
        })) ?? null,
      secret: c.mode === "service" ? { variable, pose: Boolean(process.env[variable]) } : null,
    };
  });
  const nomConnecteur = new Map(connecteurs.map((c) => [c.code, c.libelle]));

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Administration" titre="Interfaces">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Administration · échanges avec les systèmes tiers</div>
          <h1 className="titre">Interfaces</h1>
        </div>
        <a className="v-btn ghost" href="/api/v1/openapi.json" target="_blank" rel="noreferrer">
          <Icone n="fichier" s={18} /> Documentation de l&apos;API (OpenAPI)
        </a>
      </div>
      <p className="v-help par-i">
        Chaque système tiers passe par un connecteur. Le partenaire qui interroge SIRI présente un jeton propre, limité à des
        portées ; l&apos;interrupteur coupe un connecteur seul, aussitôt, sans toucher aux autres. Les réglages prennent effet
        tout de suite et s&apos;inscrivent au journal ; chaque appel reçu s&apos;inscrit ci-dessous.
      </p>

      <ConsoleInterfaces
        connecteurs={vues}
        actions={{
          regler: reglerConnecteurAction,
          basculer: basculerConnecteurAction,
          tester: testerConnecteurAction,
          creer: creerJetonAction,
          renouveler: renouvelerJetonAction,
          revoquer: revoquerJetonAction,
        }}
        libelles={{
          portees: Object.entries(PORTEES).map(([code, libelle]) => ({ code, libelle })),
          authentifications: Object.entries(AUTHENTIFICATIONS),
          frequences: Object.entries(FREQUENCES),
          durees: Object.entries(DUREES_JETON),
        }}
      />

      <section className="itf-s" aria-labelledby="itf-appels">
        <div className="ent-s">
          <h2 className="v-h2" id="itf-appels">
            Appels reçus
          </h2>
          <nav className="frm-b" aria-label="Filtrer les appels">
            <Link className={`v-btn sm${refus ? " ghost" : ""}`} href={lien(CHEMIN, {})} scroll={false} aria-current={refus ? undefined : "page"}>
              Tous
            </Link>
            <Link className={`v-btn sm${refus ? "" : " ghost"}`} href={lien(CHEMIN, { appels: "refus" })} scroll={false} aria-current={refus ? "page" : undefined}>
              Refusés
            </Link>
          </nav>
        </div>
        {appels.length ? (
          <div className="v-card tab-w">
            <table className="t itf-tab">
              <thead>
                <tr>
                  <th>Quand</th>
                  <th>Connecteur</th>
                  <th>Requête</th>
                  <th>Réponse</th>
                  <th>Durée</th>
                </tr>
              </thead>
              <tbody>
                {appels.map((a) => (
                  <tr key={a.id}>
                    <td className="nw" data-l="Quand">
                      {h(a.le)}
                    </td>
                    <td data-l="Connecteur">
                      {a.connecteur ? (nomConnecteur.get(a.connecteur) ?? a.connecteur) : <span className="cir-s">—</span>}
                      {a.jeton ? (
                        <div>
                          <code className="code">{a.jeton}…</code>
                        </div>
                      ) : null}
                    </td>
                    <td data-l="Requête">
                      <code className="code itf-q">
                        {a.methode} {a.chemin}
                      </code>
                    </td>
                    <td data-l="Réponse">
                      <span className={`v-tag ${a.statut < 400 ? "t-fait" : a.statut >= 500 ? "t-alerte" : "t-warn"}`}>{a.statut}</span>{" "}
                      <span className="v-help">{a.motif ? REFUS[a.motif].libelle : a.elements !== null ? pluriel(a.elements, "élément") : "Succès"}</span>
                    </td>
                    <td className="nw" data-l="Durée">
                      {a.duree_ms} ms
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="v-card boite vide-c">
            <p className="v-help">{refus ? "Aucun appel refusé." : "Aucun appel reçu pour l'instant : ouvrez un connecteur et remettez son jeton au partenaire."}</p>
          </div>
        )}
      </section>

      <section className="itf-s" aria-labelledby="itf-points">
        <h2 className="v-h2" id="itf-points">
          Points de l&apos;API v1
        </h2>
        <p className="v-help">
          En lecture seule, sous <code className="code">/api/v1</code>, avec l&apos;en-tête <code className="code">Authorization: Bearer …</code>.
          Les listes se lisent page par page, 200 éléments au plus. Aucune donnée de personne physique, aucun dossier, aucune pièce.
        </p>
        <div className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Chemin</th>
                <th>Portée</th>
                <th>Ce qu&apos;il rend</th>
              </tr>
            </thead>
            <tbody>
              {POINTS.map((p) => (
                <tr key={p.chemin}>
                  <td className="nw" data-l="Chemin">
                    <code className="code">GET /api/v1{p.chemin}</code>
                  </td>
                  <td data-l="Portée">
                    <span className="v-tag t-neutre">{p.portee}</span>
                  </td>
                  <td data-l="Ce qu'il rend">{p.resume}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </Coquille>
  );
}
