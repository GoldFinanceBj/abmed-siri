import Link from "next/link";
import { notFound } from "next/navigation";
import {
  abandonnerProgrammeAction,
  enregistrerProgrammeAction,
  ouvrirProgrammeAction,
  renvoyerProgrammeAction,
  signerProgrammeAction,
  soumettreProgrammeAction,
  viserProgrammeAction,
} from "@/app/actions/inspection";
import { Coquille } from "@/composants/coquille";
import { BoutonAction, Formulaire } from "@/composants/formulaire";
import { Icone } from "@/composants/icones";
import { AvancementMission, periode } from "@/composants/inspection/commun";
import { GesteMotif } from "@/composants/inspection/gestes";
import { exigerCompte, peut, peutVoirInspection } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui, formatDate, formatHorodatage, pluriel } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { ajouterJours } from "@/modules/circuits/jours-ouvres";
import { candidats, feriesEntre, listeMissions } from "@/modules/inspection/missions";
import { parametreEnVigueur } from "@/modules/inspection/parametrage";
import { aProgrammer, grilleDuMois, LIBELLES_STATUT_PROGRAMME, slugMission, trimestreDe } from "@/modules/inspection/programmation";
import { programmeDe, type VersionProgramme } from "@/modules/inspection/programme";
import { libelle, nomenclatures } from "@/modules/referentiels/referentiels";

export const metadata = { title: "Programme d'inspection · SIRI" };

const FAITS: Record<string, string> = {
  ouvert: "Version de travail ouverte : modifiez-la, puis soumettez-la au directeur de l'inspection.",
  enregistre: "Programme enregistré.",
  soumis: "Programme soumis au directeur de l'inspection.",
  renvoye: "Programme renvoyé au projet, avec votre motif.",
  vise: "Programme visé : il attend la signature du directeur général.",
  signe: "Programme signé. Il fait foi pour l'année ; une révision passera par une nouvelle version.",
  abandonne: "Version de travail abandonnée.",
};

const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const JOURS = ["lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim."];

export default async function Programme({ searchParams }: { searchParams: Promise<{ annee?: string; mois?: string; jour?: string; fait?: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutVoirInspection(compte)) notFound();
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const q = await searchParams;
  const aujour = aujourdhui(new Date(), infos.fuseau);
  const anneeCourante = Number(aujour.slice(0, 4));
  const annee = /^\d{4}$/.test(q.annee ?? "") && Math.abs(Number(q.annee) - anneeCourante) <= 5 ? Number(q.annee) : anneeCourante;
  const moisDefaut = annee === anneeCourante ? Number(aujour.slice(5, 7)) : 1;
  const mois = /^(1[0-2]|[1-9])$/.test(q.mois ?? "") ? Number(q.mois) : moisDefaut;
  const jours = grilleDuMois(annee, mois);
  const jourChoisi = q.jour && /^\d{4}-\d{2}-\d{2}$/.test(q.jour) && jours.includes(q.jour) ? q.jour : null;

  const [prog, missionsAnnee, feries, p, liste, n] = await Promise.all([
    programmeDe(sql, annee),
    listeMissions(sql, { depuis: `${annee}-01-01`, jusqua: `${annee}-12-31` }),
    feriesEntre(sql, jours[0]!, jours[jours.length - 1]!),
    parametreEnVigueur(sql),
    candidats(sql, aujour),
    nomenclatures(sql, ["categorie_etablissement"]),
  ]);
  const v = prog.enCours ?? prog.signe;
  const actives = missionsAnnee.filter((m) => m.statut !== "annulee" && m.debut.startsWith(String(annee)));
  const parTrimestre = [1, 2, 3, 4].map((t) => {
    const l = actives.filter((m) => trimestreDe(m.debut) === t);
    return {
      t,
      prevu: v?.prevus[t - 1] ?? 0,
      programmees: l.reduce((s, m) => s + m.etablissements.length, 0),
      validees: l.filter((m) => m.statut === "validee").reduce((s, m) => s + m.etablissements.length, 0),
    };
  });
  const echelle = Math.max(1, ...parTrimestre.map((x) => Math.max(x.prevu, x.programmees)));
  const totalPrevu = parTrimestre.reduce((s, x) => s + x.prevu, 0);
  const totalProgramme = parTrimestre.reduce((s, x) => s + x.programmees, 0);
  const aFaire = p ? aProgrammer(p.parametre, liste, aujour).slice(0, 8) : [];
  const niveaux = new Map(p?.parametre.risque.niveaux.map((x) => [x.code, x.libelle]) ?? []);
  const duJour = jourChoisi ? missionsAnnee.filter((m) => m.statut !== "annulee" && m.debut <= jourChoisi && m.fin >= jourChoisi) : [];
  const enMois = missionsAnnee.filter((m) => m.statut !== "annulee" && m.fin >= jours[0]! && m.debut <= jours[jours.length - 1]!);
  const moisPrec = mois === 1 ? { a: annee - 1, m: 12 } : { a: annee, m: mois - 1 };
  const moisSuiv = mois === 12 ? { a: annee + 1, m: 1 } : { a: annee, m: mois + 1 };
  const lienMois = (a: number, m: number) => (a === annee ? `/inspection/programme?annee=${a}&mois=${m}` : null);
  const programmer = peut(compte, "inspection.programmer");
  const cache: Record<string, string> = v ? { annee: String(annee), version: String(v.version) } : { annee: String(annee) };

  return (
    <Coquille compte={compte} pays={infos} actif="/inspection/programme" groupe="Inspection" titre={`Programme ${annee}`}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">Inspection · programme annuel fondé sur le risque</div>
          <h1 className="titre">Programme {annee}</h1>
          <p className="v-help">
            {totalPrevu
              ? `${pluriel(totalProgramme, "inspection programmée", "inspections programmées")} sur ${totalPrevu} prévues.`
              : "Les inspections prévues par trimestre se fixent dans le programme."}
          </p>
        </div>
        <div className="chips">
          {[annee - 1, annee, annee + 1].map((a) => (
            <Link key={a} className="chip" href={`/inspection/programme?annee=${a}`} aria-pressed={a === annee}>
              {a}
            </Link>
          ))}
        </div>
      </div>
      {q.fait && FAITS[q.fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[q.fait]}
        </p>
      ) : null}

      <div className="prg-g">
        <section className="v-card par-s prg-carte">
          {v ? (
            <>
              <div className="prg-h">
                <h2 className="cal-h">Version {v.version}</h2>
                <span className={`v-tag ${v.statut === "valide" ? "t-fait" : v.statut === "brouillon" ? "t-neutre" : "t-cours"}`}>{LIBELLES_STATUT_PROGRAMME[v.statut]}</span>
              </div>
              <Jalons v={v} fuseau={infos.fuseau} />
              {v.motif_renvoi && v.statut === "brouillon" ? (
                <p className="mis-motif">
                  <b>Renvoyé :</b> {v.motif_renvoi}
                </p>
              ) : null}
              {prog.enCours && prog.signe ? (
                <p className="v-help">
                  La version {prog.signe.version}, signée le {formatDate(aujourdhui(prog.signe.signe_le!, infos.fuseau))}, fait foi tant que la version {prog.enCours.version} n&apos;est pas signée.
                </p>
              ) : null}
              <Gestes v={v} programmer={programmer} viser={peut(compte, "inspection.valider")} signer={peut(compte, "inspection.signer")} cache={cache} signeExiste={Boolean(prog.signe)} />
            </>
          ) : (
            <div className="prg-vide">
              <Icone n="seance" s={28} w={2} />
              <b>Pas encore de programme pour {annee}</b>
              <span className="v-help">L&apos;inspection le prépare, le directeur de l&apos;inspection le vise, le directeur général le signe.</span>
              {programmer ? <BoutonAction action={ouvrirProgrammeAction} cache={{ annee: String(annee) }} libelle={`Préparer le programme ${annee}`} classe="v-btn" /> : null}
            </div>
          )}
        </section>

        <section className="v-card par-s prg-t" aria-label="Inspections par trimestre">
          <h2 className="cal-h">Par trimestre</h2>
          <p className="v-help">Établissements inspectés : prévus au programme, programmés, validés.</p>
          <ul className="prg-barres">
            {parTrimestre.map((x) => (
              <li key={x.t}>
                <span className="prg-q">T{x.t}</span>
                <span className="prg-b" aria-hidden="true">
                  <i className="prevu" style={{ width: `${(x.prevu / echelle) * 100}%` }} />
                  <i className="prog" style={{ width: `${(x.programmees / echelle) * 100}%` }} />
                  <i className="val" style={{ width: `${(x.validees / echelle) * 100}%` }} />
                </span>
                <span className="prg-n">
                  <b>{x.programmees}</b>
                  {x.prevu ? ` / ${x.prevu}` : ""}
                </span>
              </li>
            ))}
          </ul>
          <p className="prg-leg">
            <span>
              <i className="prevu" /> prévus
            </span>
            <span>
              <i className="prog" /> programmés
            </span>
            <span>
              <i className="val" /> validés
            </span>
          </p>
        </section>
      </div>

      {v && (v.objectifs || v.equipes) ? (
        <div className="prg-g2">
          {v.objectifs ? (
            <section className="v-card par-s">
              <h2 className="cal-h">Objectifs</h2>
              <p className="prg-txt">{v.objectifs}</p>
            </section>
          ) : null}
          {v.equipes ? (
            <section className="v-card par-s">
              <h2 className="cal-h">Équipes et moyens</h2>
              <p className="prg-txt">{v.equipes}</p>
            </section>
          ) : null}
        </div>
      ) : null}

      <div className="cal-g">
        <section className="v-card prg-cal" aria-label={`Calendrier de ${MOIS[mois - 1]} ${annee}`}>
          <div className="prg-calh">
            <h2 className="cal-h">
              {MOIS[mois - 1]} {annee}
            </h2>
            <div className="prg-nav">
              {lienMois(moisPrec.a, moisPrec.m) ? (
                <Link className="v-btn ghost sm" href={lienMois(moisPrec.a, moisPrec.m)!} aria-label="Mois précédent">
                  ‹
                </Link>
              ) : null}
              {lienMois(moisSuiv.a, moisSuiv.m) ? (
                <Link className="v-btn ghost sm" href={lienMois(moisSuiv.a, moisSuiv.m)!} aria-label="Mois suivant">
                  ›
                </Link>
              ) : null}
            </div>
          </div>
          <div className="prg-grille" role="grid">
            {JOURS.map((j) => (
              <span key={j} className="prg-js" role="columnheader">
                {j}
              </span>
            ))}
            {jours.map((j) => {
              const l = enMois.filter((m) => m.debut <= j && m.fin >= j);
              const dehors = Number(j.slice(5, 7)) !== mois;
              const ferie = feries.get(j);
              const we = [0, 6].includes(new Date(`${j}T00:00:00Z`).getUTCDay());
              return (
                <Link
                  key={j}
                  role="gridcell"
                  href={`/inspection/programme?annee=${annee}&mois=${mois}&jour=${j}`}
                  className={`prg-j${dehors ? " dehors" : ""}${ferie || we ? " ferme" : ""}${j === aujour ? " auj" : ""}${j === jourChoisi ? " on" : ""}`}
                  title={ferie}
                  aria-label={`${formatDate(j)}${ferie ? `, ${ferie}` : ""}${l.length ? `, ${pluriel(l.length, "mission")}` : ""}`}
                >
                  <span className="prg-d">{Number(j.slice(8))}</span>
                  {ferie ? <span className="prg-f">{ferie}</span> : null}
                  {l.slice(0, 2).map((m) => (
                    <span key={m.id} className={`prg-m ${m.statut}`}>
                      {m.reference.slice(4)}
                    </span>
                  ))}
                  {l.length > 2 ? <span className="prg-plus">+{l.length - 2}</span> : null}
                </Link>
              );
            })}
          </div>
        </section>

        <aside className="v-card cal-l prg-volet">
          {jourChoisi ? (
            <>
              <h2 className="cal-h">{formatDate(jourChoisi)}</h2>
              {feries.get(jourChoisi) ? <p className="v-help">Férié : {feries.get(jourChoisi)}</p> : null}
              {duJour.length ? (
                <ul className="prg-ml">
                  {duJour.map((m) => (
                    <li key={m.id}>
                      <Link href={`/inspection/missions/${slugMission(m.reference)}`}>
                        <b>{m.reference}</b>
                      </Link>
                      <span className="v-help">
                        {m.type_libelle} · {periode(m.debut, m.fin)}
                      </span>
                      <span>{m.etablissements.map((e) => e.nom).join(", ")}</span>
                      <span className="v-help">{m.equipe.map((x) => x.nom).join(", ")}</span>
                      <AvancementMission m={m} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="v-help">Aucune mission ce jour.</p>
              )}
            </>
          ) : (
            <>
              <h2 className="cal-h">À programmer</h2>
              {p ? (
                aFaire.length ? (
                  <>
                    <p className="v-help">Par note de risque, puis ancienneté de la dernière inspection.</p>
                    <ul className="prg-ml">
                      {aFaire.map((e) => (
                        <li key={e.id}>
                          <Link href={`/inspection/etablissements/${e.id}`}>
                            <b>{e.nom}</b>
                          </Link>
                          <span className="v-help">
                            {libelle(n, "categorie_etablissement", e.categorie) ?? e.categorie}
                            {e.niveau ? ` · risque ${(niveaux.get(e.niveau) ?? e.niveau).toLowerCase()}` : " · risque non coté"}
                            {e.note !== null ? ` · note ${e.note}` : ""}
                          </span>
                          <span className="prg-raison">{e.raison}</span>
                          {programmer ? (
                            <Link className="v-btn ghost sm" href={`/inspection/missions/programmer?etablissement=${e.id}`}>
                              Programmer
                            </Link>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p className="v-help">Tous les établissements dus ont une mission prévue.</p>
                )
              ) : (
                <p className="v-help">
                  Aucun réglage d&apos;inspection en vigueur (<Link href="/parametrage/inspection">Paramétrage → Inspection</Link>).
                </p>
              )}
            </>
          )}
        </aside>
      </div>

      {prog.versions.length > 1 ? (
        <section className="v-card tab-w">
          <table className="t">
            <thead>
              <tr>
                <th>Version</th>
                <th>Statut</th>
                <th>Ouverte</th>
                <th>Signée</th>
              </tr>
            </thead>
            <tbody>
              {prog.versions.map((x) => (
                <tr key={x.id}>
                  <td>Version {x.version}</td>
                  <td data-l="Statut">{LIBELLES_STATUT_PROGRAMME[x.statut]}</td>
                  <td data-l="Ouverte">
                    {formatHorodatage(x.cree_le, infos.fuseau)}
                    {x.cree_par ? ` · ${x.cree_par}` : ""}
                  </td>
                  <td data-l="Signée">{x.signe_le ? `${formatHorodatage(x.signe_le, infos.fuseau)}${x.signe_par ? ` · ${x.signe_par}` : ""}` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
    </Coquille>
  );
}

/** Les quatre jalons du circuit : projet, soumis, visé, signé. */
function Jalons({ v, fuseau }: { v: VersionProgramme; fuseau: string }) {
  const rang = { brouillon: 0, soumis: 1, vise: 2, valide: 3, remplace: 3 }[v.statut];
  const l = [
    { titre: "Projet", le: v.cree_le, par: v.cree_par },
    { titre: "Soumis", le: rang >= 1 ? v.soumis_le : null, par: rang >= 1 ? v.soumis_par : null },
    { titre: "Visé", le: rang >= 2 ? v.vise_le : null, par: rang >= 2 ? v.vise_par : null },
    { titre: "Signé", le: rang >= 3 ? v.signe_le : null, par: rang >= 3 ? v.signe_par : null },
  ];
  return (
    <ol className="prg-jal">
      {l.map((x, i) => (
        <li key={x.titre} className={i < rang || (i === rang && rang === 3) ? "fait" : i === rang ? "cours" : ""}>
          <span className="prg-pt" aria-hidden="true">
            {i < rang || rang === 3 ? <Icone n="check" s={12} w={2.6} /> : null}
          </span>
          <b>{x.titre}</b>
          <span className="v-help">{x.le ? `${formatHorodatage(x.le, fuseau)}${x.par ? ` · ${x.par}` : ""}` : "—"}</span>
        </li>
      ))}
    </ol>
  );
}

/** Ce que chacun peut faire, selon le statut de la version. */
function Gestes({
  v,
  programmer,
  viser,
  signer,
  cache,
  signeExiste,
}: {
  v: VersionProgramme;
  programmer: boolean;
  viser: boolean;
  signer: boolean;
  cache: Record<string, string>;
  signeExiste: boolean;
}) {
  if (v.statut === "brouillon" && programmer) {
    return (
      <div className="prg-gestes">
        <Formulaire
          action={enregistrerProgrammeAction}
          cache={cache}
          compact
          envoyer="Enregistrer"
          valeurs={{ t1: String(v.prevus[0] ?? 0), t2: String(v.prevus[1] ?? 0), t3: String(v.prevus[2] ?? 0), t4: String(v.prevus[3] ?? 0), objectifs: v.objectifs, equipes: v.equipes }}
          champs={[
            { titre: "Inspections prévues", aide: "Nombre d'établissements à inspecter, par trimestre." },
            { nom: "t1", libelle: "T1", type: "decimal", span: 3 },
            { nom: "t2", libelle: "T2", type: "decimal", span: 3 },
            { nom: "t3", libelle: "T3", type: "decimal", span: 3 },
            { nom: "t4", libelle: "T4", type: "decimal", span: 3 },
            { nom: "objectifs", libelle: "Objectifs", type: "zone", large: true, max: 4000, exemple: "Couvrir les grossistes-répartiteurs à risque élevé ; contre-visites des officines en suite majeure…" },
            { nom: "equipes", libelle: "Équipes et moyens", type: "zone", large: true, max: 4000 },
          ]}
        />
        <div className="cir-p">
          <BoutonAction action={soumettreProgrammeAction} cache={cache} libelle="Soumettre au directeur de l'inspection" classe="v-btn" />
          {v.version > 1 ? <BoutonAction action={abandonnerProgrammeAction} cache={cache} libelle="Abandonner cette version" /> : null}
        </div>
      </div>
    );
  }
  if (v.statut === "soumis" && viser) {
    return (
      <div className="prg-gestes">
        <div className="cir-p">
          <BoutonAction action={viserProgrammeAction} cache={cache} libelle="Viser le programme" classe="v-btn" />
        </div>
        <GesteMotif action={renvoyerProgrammeAction} cache={{ ...cache, depuis: "soumis" }} resume="Renvoyer au projet…" aide="Le programme revient à l'inspection avec votre motif." bouton="Renvoyer" />
      </div>
    );
  }
  if (v.statut === "vise" && signer) {
    return (
      <div className="prg-gestes">
        <div className="cir-p">
          <BoutonAction action={signerProgrammeAction} cache={cache} libelle="Signer le programme" classe="v-btn" />
        </div>
        <GesteMotif action={renvoyerProgrammeAction} cache={{ ...cache, depuis: "vise" }} resume="Renvoyer au projet…" aide="Le programme revient à l'inspection avec votre motif." bouton="Renvoyer" />
      </div>
    );
  }
  if (v.statut === "valide" && programmer) {
    return (
      <div className="prg-gestes">
        <p className="v-help">Signé, le programme ne change plus. Une révision ouvre une nouvelle version, qui le remplacera une fois signée.</p>
        <div className="cir-p">
          <BoutonAction action={ouvrirProgrammeAction} cache={{ annee: cache.annee! }} libelle={`Réviser : ouvrir la version ${v.version + 1}`} />
        </div>
      </div>
    );
  }
  if (v.statut !== "valide" && !signeExiste) {
    return <p className="v-help">En attente de {v.statut === "brouillon" ? "soumission par l'inspection" : v.statut === "soumis" ? "visa du directeur de l'inspection" : "signature du directeur général"}.</p>;
  }
  return null;
}
