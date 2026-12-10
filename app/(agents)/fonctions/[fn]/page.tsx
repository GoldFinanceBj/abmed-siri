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
import { NATURES_TEXTE } from "@/modules/demarches/decision-regles";
import { resumeFonction } from "@/modules/demarches/demarches";
import { registreEssais } from "@/modules/demarches/essais";
import { LIBELLES_STATUT_ESSAI, TONS_STATUT_ESSAI } from "@/modules/demarches/essais-regles";
import { echantillotheque, type LigneEchantillotheque } from "@/modules/demarches/laboratoire";
import { lotsLiberes, repertoireTextes } from "@/modules/demarches/registres";
import { ECRANS, fonctionDuSlug } from "@/modules/demarches/regles";
import { dossiersVisibles, type FiltreDossiers } from "@/modules/dossiers/liste";

// Écran d'une des six autres fonctions (licences, marché, laboratoire,
// essais, lots, système réglementaire) : compteurs, dossiers de la fonction,
// ouverture d'une démarche pour qui en tient le droit. Hors de ses droits,
// la fonction n'existe pas (404). Le laboratoire y ajoute l'échantillothèque ;
// les essais, leur registre ; les lots, les lots libérés ; le système
// réglementaire, le répertoire des textes.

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
  const [resume, liste, feries, echantillons, essais, lots, textes] = await Promise.all([
    resumeFonction(sql, compte, f),
    dossiersVisibles(sql, compte, filtre, 300, f),
    feriesDuPays(sql),
    f === "lt" ? echantillotheque(sql, compte) : null,
    f === "ct" ? registreEssais(sql, compte) : null,
    f === "lr" ? lotsLiberes(sql, compte) : null,
    f === "nrs" ? repertoireTextes(sql, compte) : null,
  ]);
  const pluriel = (n: number, un: string, plusieurs: string) => `${n} ${n > 1 ? plusieurs : un}`;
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
        <section className="sec fn-sec" id="echantillotheque">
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
      {essais ? (
        <section className="sec fn-sec" id="registre">
          <div className="sec-h">
            <h2>Registre des essais</h2>
            <span className="v-help">
              {essais.length ? `${pluriel(essais.length, "essai inscrit", "essais inscrits")} · ` : ""}
              <Link className="lien" href="/essais">
                Registre public
              </Link>
            </span>
          </div>
          {essais.length ? (
            <div className="v-card tab-w">
              <table className="t">
                <thead>
                  <tr>
                    <th scope="col">Essai</th>
                    <th scope="col">Promoteur</th>
                    <th scope="col">Phase</th>
                    <th scope="col">Autorisé le</th>
                    <th scope="col">EIG</th>
                    <th scope="col">État</th>
                  </tr>
                </thead>
                <tbody>
                  {essais.map((x) => (
                    <tr key={x.id}>
                      <td>
                        <Link className="t-lien" href={`/dossiers/${x.dossier}`}>
                          <b>{x.titre}</b>
                        </Link>
                        <div className="v-help">
                          {x.numero}
                          {x.urgence ? " · autorisation en urgence" : ""}
                          {x.finPrevue ? ` · fin prévue le ${formatDate(x.finPrevue)}` : ""}
                        </div>
                      </td>
                      <td data-l="Promoteur">{x.promoteur}</td>
                      <td className="nw" data-l="Phase">
                        {x.phase}
                      </td>
                      <td className="nw" data-l="Autorisé le">
                        {formatDate(x.autoriseLe)}
                      </td>
                      <td data-l="EIG">{x.eig ? <span className="v-tag t-alerte">{x.eig}</span> : "—"}</td>
                      <td data-l="État">
                        <span className={`v-tag ${TONS_STATUT_ESSAI[x.statut]}`}>{LIBELLES_STATUT_ESSAI[x.statut]}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="vide-c">
              <Icone n={e.icone} s={28} w={2} />
              <b>Aucun essai au registre</b>
              <span className="v-help">Un essai s&apos;inscrit au registre quand son autorisation est délivrée.</span>
            </div>
          )}
        </section>
      ) : null}
      {lots ? (
        <section className="sec fn-sec" id="lots">
          <div className="sec-h">
            <h2>Lots libérés</h2>
            <span className="v-help">{lots.length ? pluriel(lots.length, "certificat", "certificats") : ""}</span>
          </div>
          {lots.length ? (
            <div className="v-card tab-w">
              <table className="t">
                <thead>
                  <tr>
                    <th scope="col">Lot</th>
                    <th scope="col">Demandeur</th>
                    <th scope="col">Libéré le</th>
                    <th scope="col">Péremption</th>
                    <th scope="col">Fondement</th>
                  </tr>
                </thead>
                <tbody>
                  {lots.map((x) => (
                    <tr key={x.certificat}>
                      <td>
                        <Link className="t-lien" href={`/dossiers/${x.dossier}`}>
                          <b>{x.produit}</b>
                        </Link>
                        <div className="v-help">
                          Lot {x.lot} · {x.certificat}
                          {x.doses ? ` · ${x.doses.toLocaleString("fr-FR")} doses` : ""}
                        </div>
                      </td>
                      <td data-l="Demandeur">{x.demandeur ?? "—"}</td>
                      <td className="nw" data-l="Libéré le">
                        {formatDate(x.libereLe)}
                      </td>
                      <td className="nw" data-l="Péremption">
                        {formatDate(x.perimeLe)}
                      </td>
                      <td data-l="Fondement">
                        <span className={`v-tag ${x.apresAnalyse ? "t-fait" : "t-neutre"}`}>{x.apresAnalyse ? "Analyse au laboratoire" : "Protocole résumé"}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="vide-c">
              <Icone n={e.icone} s={28} w={2} />
              <b>Aucun lot libéré</b>
              <span className="v-help">Chaque certificat de libération délivré s&apos;inscrit ici, avec le lot et son fondement.</span>
            </div>
          )}
        </section>
      ) : null}
      {textes ? (
        <section className="sec fn-sec" id="textes">
          <div className="sec-h">
            <h2>Textes et décisions publiés</h2>
            <span className="v-help">
              {textes.length ? `${pluriel(textes.length, "texte", "textes")} · ` : ""}
              <Link className="lien" href="/textes">
                Répertoire public
              </Link>
            </span>
          </div>
          {textes.length ? (
            <div className="v-card tab-w">
              <table className="t">
                <thead>
                  <tr>
                    <th scope="col">Texte</th>
                    <th scope="col">Nature</th>
                    <th scope="col">Publié le</th>
                    <th scope="col">Diffusion</th>
                    <th scope="col">État</th>
                  </tr>
                </thead>
                <tbody>
                  {textes.map((x) => (
                    <tr key={x.reference}>
                      <td>
                        <Link className="t-lien" href={`/dossiers/${x.dossier}`}>
                          <b>{x.titre}</b>
                        </Link>
                        <div className="v-help">
                          {x.reference}
                          {x.abroge ? ` · abroge ${x.abroge}` : ""}
                        </div>
                      </td>
                      <td data-l="Nature">{NATURES_TEXTE[x.nature]}</td>
                      <td className="nw" data-l="Publié le">
                        {formatDate(x.publieLe)}
                      </td>
                      <td data-l="Diffusion">
                        <span className={`v-tag ${x.diffusion === "publique" ? "t-cours" : "t-reserve"}`}>{x.diffusion === "publique" ? "Publique" : "Interne"}</span>
                      </td>
                      <td data-l="État">
                        {x.abrogeLe ? (
                          <span className="v-tag t-neutre" title={x.abrogePar ? `Abrogé par ${x.abrogePar}` : undefined}>
                            Abrogé le {formatDate(x.abrogeLe)}
                          </span>
                        ) : (
                          <span className="v-tag t-fait">En vigueur</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="vide-c">
              <Icone n={e.icone} s={28} w={2} />
              <b>Aucun texte publié</b>
              <span className="v-help">Chaque texte publié par une démarche du système réglementaire s&apos;inscrit ici, en vigueur ou abrogé.</span>
            </div>
          )}
        </section>
      ) : null}
    </Coquille>
  );
}
