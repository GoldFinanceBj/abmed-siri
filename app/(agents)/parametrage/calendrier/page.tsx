import Link from "next/link";
import { notFound } from "next/navigation";
import { ajouterFerieAction, reprendreFeriesAction, retirerFerieAction } from "@/app/actions/parametrage";
import { Coquille } from "@/composants/coquille";
import { BoutonAction, Formulaire } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { lien, prm, type Params } from "@/composants/referentiels/commun";
import { exigerCompte, peut } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import {
  ANNEE_MAX,
  ANNEE_MIN,
  PORTEE_CALENDRIER,
  anneeSuivante,
  anneesRenseignees,
  joursFeries,
} from "@/modules/parametrage/listes";

export const metadata = { title: "Jours fériés · SIRI" };

const CHEMIN = "/parametrage/calendrier";

const UTC = (jour: string) => new Date(`${jour}T00:00:00Z`);
const SEMAINE = new Intl.DateTimeFormat("fr-FR", { weekday: "long", timeZone: "UTC" });
const MOIS = new Intl.DateTimeFormat("fr-FR", { month: "short", timeZone: "UTC" });

export default async function Calendrier({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peut(compte, "parametrage.referentiels")) notFound();
  const p = await searchParams;
  const { pays, infos } = await paysCourant();
  const courante = Number(aujourdhui(new Date(), infos.fuseau).slice(0, 4));
  const a = Number(prm(p, "annee") ?? courante);
  const annee = Number.isInteger(a) && a >= ANNEE_MIN && a <= ANNEE_MAX ? a : courante;
  const retire = prm(p, "retire");
  const repris = Number(prm(p, "repris") ?? 0);
  const ecartes = Number(prm(p, "ecartes") ?? 0);

  const sql = base(pays);
  const [jours, avant, comptes] = await Promise.all([joursFeries(sql, annee), joursFeries(sql, annee - 1), anneesRenseignees(sql)]);
  const annees = [...new Set([...comptes.keys(), courante, courante + 1, annee])].sort((x, y) => x - y);
  const deja = new Set(jours.map((j) => j.jour));
  const aReprendre = avant.filter((j) => {
    const s = anneeSuivante(j.jour);
    return s && !deja.has(s);
  });
  const ouvresPerdus = jours.filter((j) => ![0, 6].includes(UTC(j.jour).getUTCDay())).length;

  return (
    <Coquille compte={compte} pays={infos} actif={CHEMIN} groupe="Paramétrage" titre="Jours fériés">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Paramétrage sans code · délais en jours ouvrés</div>
          <h1 className="titre">Jours fériés</h1>
        </div>
      </div>
      <div className="chips ref-f" aria-label="Choisir l'année">
        {annees.map((x) => (
          <Link key={x} className="chip" href={lien(CHEMIN, { annee: String(x) })} aria-pressed={x === annee} scroll={false}>
            {x} <span className="o-n">{comptes.get(x) ?? 0}</span>
          </Link>
        ))}
      </div>
      <p className="v-help par-i">
        Les délais des circuits se comptent en jours ouvrés : samedis, dimanches et jours de ce calendrier sont exclus. {PORTEE_CALENDRIER}
      </p>
      {retire ? (
        <p className="frm-ok par-ok" role="status">
          Le {formatDate(retire)} a été retiré du calendrier, inscrit au journal.
        </p>
      ) : repris > 0 ? (
        <p className="frm-ok par-ok" role="status">
          Reprise de {annee - 1} inscrite au journal : {pluriel(repris, "jour repris", "jours repris")}
          {ecartes > 0 ? `, ${pluriel(ecartes, "laissé de côté", "laissés de côté")} (déjà férié ou 29 février)` : ""}. Ajoutez maintenant
          les fêtes mobiles de {annee}.
        </p>
      ) : null}
      <div className="cal-g">
        <section className="v-card cal-l" aria-labelledby="cal-t">
          <div className="sec-h">
            <h2 id="cal-t">
              <Icone n="soleil" s={18} /> {annee}
            </h2>
            <span className="v-help">
              {jours.length ? `${pluriel(jours.length, "jour férié", "jours fériés")} · ${pluriel(ouvresPerdus, "en semaine", "en semaine")}` : null}
            </span>
          </div>
          {jours.length ? (
            <ul className="cal-j">
              {jours.map((j) => {
                const d = UTC(j.jour);
                const weekend = [0, 6].includes(d.getUTCDay());
                return (
                  <li key={j.jour}>
                    <span className="cal-d" aria-hidden>
                      <b>{String(d.getUTCDate()).padStart(2, "0")}</b>
                      <small>{MOIS.format(d)}</small>
                    </span>
                    <span className="cal-n">
                      <b>{j.libelle}</b>
                      <small>
                        {SEMAINE.format(d)} {formatDate(j.jour)}
                        {weekend ? " · tombe un week-end, sans effet sur les délais" : ""}
                      </small>
                    </span>
                    <BoutonAction
                      action={retirerFerieAction}
                      cache={{ jour: j.jour }}
                      libelle="Retirer"
                      titre={`Retirer le ${formatDate(j.jour)} (${j.libelle}) du calendrier`}
                    />
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="vide-c petit">
              <Icone n="soleil" s={26} w={2} />
              <b>Aucun jour férié en {annee}</b>
              <span className="v-help">
                {avant.length
                  ? `Ajoutez-les ci-contre, ou reprenez ceux de ${annee - 1}.`
                  : "Ajoutez-les ci-contre : sans eux, les délais les comptent comme des jours ouvrés."}
              </span>
            </div>
          )}
        </section>
        <div className="cal-c">
          <section className="v-card cal-s" aria-labelledby="cal-a">
            <h2 id="cal-a" className="cal-h">
              Ajouter un jour férié
            </h2>
            <Formulaire
              action={ajouterFerieAction}
              compact
              envoyer="Ajouter au calendrier"
              champs={[
                { nom: "jour", libelle: "Date", type: "date", requis: true, span: 12 },
                { nom: "libelle", libelle: "Nom", requis: true, max: 120, span: 12, exemple: "Fête de l'indépendance" },
              ]}
            />
          </section>
          {avant.length ? (
            <section className="v-card cal-s" aria-labelledby="cal-r">
              <h2 id="cal-r" className="cal-h">
                Reprendre {annee - 1}
              </h2>
              {aReprendre.length ? (
                <Formulaire
                  action={reprendreFeriesAction}
                  compact
                  cache={{ depuis: String(annee - 1) }}
                  envoyer={`Reprendre en ${annee}`}
                  champs={[
                    {
                      nom: "jours",
                      libelle: `Même date en ${annee}`,
                      type: "cases",
                      options: aReprendre.map((j) => ({ code: j.jour, libelle: `${formatDate(j.jour).slice(0, 5)} · ${j.libelle}` })),
                      aide: "Cochez les fêtes à date fixe. Les fêtes mobiles (Pâques, Ascension, Pentecôte, Ramadan, Tabaski, Maouloud…) changent de date : ajoutez-les une à une.",
                    },
                  ]}
                />
              ) : (
                <p className="v-help">Tous les jours de {annee - 1} ont leur pendant en {annee}, ou tombaient un 29 février.</p>
              )}
            </section>
          ) : null}
        </div>
      </div>
    </Coquille>
  );
}
