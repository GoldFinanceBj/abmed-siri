import Link from "next/link";
import { notFound } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { TableDossiers } from "@/composants/dossier/table-dossiers";
import { Icone, type NomIcone } from "@/composants/icones";
import { exigerCompte, peutOuvrirDemarche, peutVoirFonction } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { feriesDuPays } from "@/modules/circuits/corbeille";
import { resumeFonction } from "@/modules/demarches/demarches";
import { echantillotheque, type LigneEchantillotheque } from "@/modules/demarches/laboratoire";
import { ECRANS, fonctionDuSlug } from "@/modules/demarches/regles";
import { dossiersVisibles, type FiltreDossiers } from "@/modules/dossiers/liste";

// Écran d'une des six autres fonctions (licences, marché, laboratoire,
// essais, lots, système réglementaire) : compteurs, dossiers de la fonction,
// ouverture d'une démarche pour qui en tient le droit. Hors de ses droits,
// la fonction n'existe pas (404). Le laboratoire y ajoute l'échantillothèque.

const TONS: Record<LigneEchantillotheque["ton"], string> = { ok: "t-fait", crit: "t-alerte", warn: "t-warn", info: "t-cours", neutre: "t-neutre" };

export async function generateMetadata({ params }: { params: Promise<{ fn: string }> }) {
  const f = fonctionDuSlug((await params).fn);
  return { title: `${f ? ECRANS[f].titre : "Fonction"} · SIRI` };
}

export default async function Fonction({ params, searchParams }: { params: Promise<{ fn: string }>; searchParams: Promise<{ f?: string }> }) {
  const compte = await exigerCompte("agents");
  const f = fonctionDuSlug((await params).fn);
  if (!f || !peutVoirFonction(compte, f)) notFound();
  const e = ECRANS[f];
  const chemin = `/fonctions/${e.slug}`;
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const filtre: FiltreDossiers = (await searchParams).f === "termines" ? "termines" : "en_cours";
  const jour = aujourdhui(new Date(), infos.fuseau);
  const [resume, liste, feries, echantillons] = await Promise.all([
    resumeFonction(sql, compte, f),
    dossiersVisibles(sql, compte, filtre, 300, f),
    feriesDuPays(sql),
    f === "lt" ? echantillotheque(sql, compte) : null,
  ]);
  const r = resume ?? { enCours: 0, aDeposer: 0, terminees30j: 0 };
  const kpis: [string, number, string, NomIcone][] = [
    ["En cours", r.enCours, "dossiers dans leur circuit", "flux"],
    ["À déposer", r.aDeposer, "ouverts, pas encore déposés", "depot"],
    ["Terminés", r.terminees30j, "ces trente derniers jours", "check"],
  ];

  return (
    <Coquille compte={compte} pays={infos} actif={chemin} groupe="Autres fonctions" titre={e.titre}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">Fonction GBT · {f.toUpperCase()}</div>
          <h1 className="titre">{e.titre}</h1>
        </div>
        <div className="ref-g">
          {peutOuvrirDemarche(compte, f) ? (
            <Link className="v-btn" href={`${chemin}/ouvrir`}>
              <Icone n="plus" s={18} /> Ouvrir une démarche
            </Link>
          ) : null}
        </div>
      </div>
      <p className="v-help par-i">{e.intro}</p>
      <div className="kpis">
        {kpis.map(([t, n, note, ic], i) => (
          <div key={t} className="v-card kpi" style={{ "--i": i } as React.CSSProperties}>
            <div className="kpi-h">
              <span className="kpi-ic">
                <Icone n={ic} s={16} />
              </span>
              <span className="v-kicker">{t}</span>
            </div>
            <div className="n">{n}</div>
            <div className="v-help">{note}</div>
          </div>
        ))}
      </div>
      <div className="chips ref-f">
        <Link className="chip" href={chemin} aria-pressed={filtre === "en_cours"}>
          En cours
        </Link>
        <Link className="chip" href={`${chemin}?f=termines`} aria-pressed={filtre === "termines"}>
          Terminés
        </Link>
      </div>
      {liste.length ? (
        <TableDossiers liste={liste} roles={compte.roles} jour={jour} feries={feries} />
      ) : (
        <div className="vide-c">
          <Icone n={e.icone} s={28} w={2} />
          <b>{filtre === "en_cours" ? "Aucun dossier en cours" : "Aucun dossier terminé"}</b>
          <span className="v-help">
            {peutOuvrirDemarche(compte, f)
              ? "Une démarche s'ouvre ici, pour un demandeur ou d'office ; celles déposées au portail arrivent d'elles-mêmes."
              : "Les démarches déposées au portail ou ouvertes par l'agence apparaîtront ici."}
          </span>
        </div>
      )}
      {echantillons ? (
        <section className="sec" id="echantillotheque">
          <div className="sec-h">
            <h2>Échantillothèque</h2>
            <span className="v-help">{echantillons.length ? `${echantillons.length} échantillon${echantillons.length > 1 ? "s" : ""} tenu${echantillons.length > 1 ? "s" : ""} par l'agence` : ""}</span>
          </div>
          {echantillons.length ? (
            <div className="v-card tab-w">
              <table className="t">
                <thead>
                  <tr>
                    <th scope="col">Échantillon</th>
                    <th scope="col">Reçu le</th>
                    <th scope="col">Emplacement</th>
                    <th scope="col">État</th>
                  </tr>
                </thead>
                <tbody>
                  {echantillons.map((x) => (
                    <tr key={`${x.source}-${x.numero}`}>
                      <td>
                        <Link className="t-lien" href={`/dossiers/${x.numero}`}>
                          <b>{x.designation}</b>
                        </Link>
                        <div className="v-help">
                          {x.numero}
                          {x.lot ? ` · lot ${x.lot}` : ""}
                          {x.source === "homologation" ? " · échantillons d'homologation" : x.origine ? ` · pour ${x.origine}` : ""}
                        </div>
                      </td>
                      <td className="nw" data-l="Reçu le">
                        {x.recuLe ? formatDate(x.recuLe) : "—"}
                      </td>
                      <td data-l="Emplacement">{x.emplacement ?? <span className="v-help">Non rangé</span>}</td>
                      <td data-l="État">
                        <span className={`v-tag ${TONS[x.ton]}`}>{x.etat}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="vide-c">
              <Icone n="echantillons" s={28} w={2} />
              <b>Aucun échantillon</b>
              <span className="v-help">Les échantillons des demandes d&apos;analyse et ceux reçus à l&apos;homologation apparaîtront ici, avec leur emplacement.</span>
            </div>
          )}
        </section>
      ) : null}
    </Coquille>
  );
}
