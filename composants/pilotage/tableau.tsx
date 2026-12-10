import Link from "next/link";
import { Icone, type NomIcone } from "@/composants/icones";
import { Pastille, type ChoixPastille } from "@/composants/pilotage/pastille";
import { Repli } from "@/composants/pilotage/repli";
import { Tiroir } from "@/composants/tiroir";
import { formatDate } from "@/lib/format";
import { FAMILLES, ISSUE_DEFAVORABLE, libelleFamille, type Contexte, type Famille, type Filtres, type Mesure, type Trajet } from "@/modules/pilotage/regles";
import { ficheTrajet, lienVue, type Option, type Vue } from "@/modules/pilotage/vue";

// L'écran de pilotage (maquette validée, ecrans-pilotage.js) : filtres en
// pastilles, indicateurs comparés à la période précédente, tableau par
// fonction → procédure → étape → dossiers, reçus et clos mois par mois, par
// personne ou par service, ce qui est en retard maintenant, et le trajet
// d'un dossier en panneau. Les filtres vivent dans l'adresse.

const css = (v: Record<string, string | number>) => v as React.CSSProperties;
const pct = (a: number, b: number) => `${Math.min(100, (100 * a) / b)}%`;
const nb = (n: number) => n.toLocaleString("fr-FR").replace(/ /g, " ");

export function TableauPilotage({ v, c, base, vue: vue0, d, trajet }: { v: Vue; c: Contexte; base: string; vue: string; d: string; trajet: Trajet | null }) {
  const { f, m, tutelle, agence, per, niveau } = v;
  const vue = tutelle || !v.personnes.length ? "svc" : vue0 === "svc" ? "svc" : "ag";
  const garder = vue0 === "svc" || vue0 === "ag" ? { vue: vue0 } : {};
  const lien = (o: Partial<Filtres> & { d?: string; vue?: string } = {}) => lienVue(base, f, { ...garder, ...o });
  const choix = (k: keyof Filtres, opts: Option[], efface: Partial<Filtres> = {}): ChoixPastille[] => opts.map((o) => ({ ...o, href: lien({ [k]: o.v, ...efface }) }));
  const jj = formatDate(c.jour).slice(0, 5);
  const libU = m.unite === "p" ? ["Entrées à l'étape", "Sorties", "Dans les délais", "En attente"] : ["Dossiers reçus", "Dossiers clos", "Dans les délais", "En cours"];
  type Kpi = [string, string, number | null, NomIcone, string, string | null, "%" | "pt" | "j"];
  const kpis: Kpi[] = [
    [libU[0]!, nb(m.entres), v.ecarts.entres, "depot", "", null, "%"],
    [libU[1]!, nb(m.sortis), v.ecarts.sortis, "check", "", null, "%"],
    [libU[2]!, m.delais == null ? "—" : `${m.delais} %`, v.ecarts.delais, "horloge", m.delais != null && m.delais < 75 ? "warn" : "", null, "pt"],
    ...(v.delaiMoyen
      ? [["Délai moyen", `${m.moyen} j`, v.ecarts.moyen, "activite", m.cible != null && m.moyen > m.cible ? "warn" : "", m.cible != null ? `cible ${m.cible} j` : null, "j"] satisfies Kpi]
      : []),
    [`${libU[3]} au ${jj}`, nb(m.cours), null, "dossiers", m.retard ? "warn" : "", m.retard ? `${m.retard} en retard` : "aucun en retard", "%"],
  ];
  const groupes = vue === "ag" ? v.personnes : v.services;
  const avecDem = niveau < 2 && !v.parEtape;

  return (
    <div className="pl">
      <div className="v-kicker">
        {tutelle ? "Lecture seule · sans nom d'agent ni objet de dossier · " : ""}Au {formatDate(c.jour)} · jours ouvrés, horloge arrêtée déduite
      </div>
      <h1 className="titre">{tutelle ? "Tableaux de la tutelle" : "Pilotage"}</h1>

      <div className="pl-f">
        <nav className="pl-chemin" aria-label="Niveau">
          <Pastille libelle="Fonction" valeur={f.fn} choix={choix("fn", v.options.fn, { pr: "", et: "", voie: "" })} />
          {f.fn ? (
            <>
              <span className="pl-sep" aria-hidden="true">
                ›
              </span>
              <Pastille libelle="Procédure" valeur={f.pr} choix={choix("pr", v.options.pr, { et: "" })} />
            </>
          ) : null}
          {f.pr ? (
            <>
              <span className="pl-sep" aria-hidden="true">
                ›
              </span>
              <Pastille libelle="Étape" valeur={f.et} choix={choix("et", v.options.et)} />
            </>
          ) : null}
        </nav>
        <div className="pl-x">
          <Pastille libelle="Période" valeur={per.code} choix={choix("per", v.options.per)} />
          {v.options.voie.length ? <Pastille libelle="Voie" valeur={f.voie} choix={choix("voie", v.options.voie)} /> : null}
          <Pastille libelle="Service" valeur={f.svc} choix={choix("svc", v.options.svc)} />
          {v.options.ag.length ? <Pastille libelle="Agent" valeur={f.ag} choix={choix("ag", v.options.ag)} /> : null}
          {v.filtre ? (
            <Link className="lien pl-eff" href={lienVue(base, { ...f, fn: "", pr: "", et: "", voie: "", svc: "", ag: "" }, garder)} scroll={false}>
              Effacer
            </Link>
          ) : null}
        </div>
      </div>

      <div className="kpis pl-kpis">
        {kpis.map(([t, n, e, ic, niv, note, unite], i) => {
          const sens = e == null ? 0 : unite === "j" ? -e : e;
          return (
            <div key={t} className={`v-card kpi ${niv}`} style={css({ "--i": i })}>
              <div className="kpi-h">
                <span className="kpi-ic">
                  <Icone n={ic} s={16} />
                </span>
                <span className="v-kicker">{t}</span>
              </div>
              <div className="n">{n}</div>
              <div className="v-help pl-d">
                {note ? <span>{note}</span> : null}
                {e != null ? (
                  <span>
                    <span className={`pl-ev${sens > 0 ? " mieux" : sens < 0 ? " moins" : ""}`}>
                      {e > 0 ? "+" : ""}
                      {e}
                      {unite === "pt" ? " pt" : unite === "j" ? " j" : " %"}
                    </span>{" "}
                    vs {per.vs}
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      <div className="pl-g">
        <section className="v-card pl-c" aria-labelledby="pl-t1">
          <div className="pl-h">
            <h2 id="pl-t1">{v.titre}</h2>
            <span className="v-help">{v.aide}</span>
          </div>
          {niveau < 3 ? (
            <>
              <div className="pl-l">
                {v.lignes.map((x, i) => {
                  const contenu = (
                    <>
                      <span className="pl-rt">
                        <b>{x.titre}</b>
                        <small>{x.sous}</small>
                      </span>
                      {x.mesure ? (
                        <>
                          <span className="pl-v">
                            {x.mesure.sortis ? (
                              <>
                                <Barre m={x.mesure} e={v.echelle} cible={x.cible} famille={x.famille} dem={avecDem} agence={agence} />
                                <span className={`pl-n${x.cible != null && x.mesure.moyen > x.cible ? " dep" : ""}`}>
                                  <b>{x.mesure.moyen} j</b>
                                  {x.mesure.delais != null ? <small>{x.mesure.delais} % dans les délais</small> : null}
                                </span>
                              </>
                            ) : (
                              <span className="v-help">aucune sortie sur la période</span>
                            )}
                          </span>
                          {x.mesure.retard > 0 ? (
                            <span className="pl-ret" title="En retard maintenant">
                              {x.mesure.retard}
                            </span>
                          ) : (
                            <span />
                          )}
                          <Icone n="chevron" s={16} />
                        </>
                      ) : null}
                    </>
                  );
                  if (!x.mesure) {
                    return (
                      <div key={x.cle} className="pl-r prevu">
                        {contenu}
                      </div>
                    );
                  }
                  return x.vers && (x.mesure.sortis || x.mesure.cours) ? (
                    <Link key={x.cle} className="pl-r" href={lien(x.vers)} scroll={false} style={css({ "--i": i })}>
                      {contenu}
                    </Link>
                  ) : (
                    <div key={x.cle} className="pl-r off" style={css({ "--i": i })}>
                      {contenu}
                    </div>
                  );
                })}
              </div>
              <div className="pl-leg">
                {v.legende.map((k) => (
                  <span key={k}>
                    <i className={`f-${k}`} />
                    {libelleFamille(k, agence)}
                  </span>
                ))}
                <span>
                  <i className="cb" />
                  Cible
                </span>
              </div>
            </>
          ) : (
            <Detail v={v} c={c} lien={lien} />
          )}
        </section>

        <aside className="pl-d2">
          <section className="v-card pl-c" aria-labelledby="pl-t2">
            <div className="pl-h">
              <h2 id="pl-t2">{m.unite === "p" ? "Entrées et sorties" : "Reçus et clos"}</h2>
              <span className="pl-cle">
                <i className="a" />
                {m.unite === "p" ? "entrées" : "reçus"}
                <i className="s" />
                {m.unite === "p" ? "sorties" : "clos"}
              </span>
            </div>
            <div className="pl-m" style={css({ "--n": v.serie.length })}>
              {v.serie.map((b, i) => {
                const titre = `${b.cle ? `${b.libelle}${b.annee ? ` ${b.annee}` : ""}` : `Semaine du ${b.libelle}`} : ${b.entres} ${m.unite === "p" ? "entrées" : "reçus"}, ${b.sortis} ${m.unite === "p" ? "sorties" : "clos"}`;
                const contenu = (
                  <>
                    <span className="pl-mc">
                      <i className="a" style={{ height: `${(100 * b.entres) / v.haut}%` }} />
                      <i className="s" style={{ height: `${(100 * b.sortis) / v.haut}%` }} />
                    </span>
                    <span className="pl-ml">
                      {b.libelle}
                      {b.annee ? <small>{b.annee}</small> : null}
                    </span>
                  </>
                );
                return b.cle && b.cle !== f.per ? (
                  <Link key={b.du} className="pl-mb" href={lien({ per: b.cle })} scroll={false} title={titre} aria-label={titre} style={css({ "--i": i })}>
                    {contenu}
                  </Link>
                ) : (
                  <span key={b.du} className="pl-mb off" title={titre} aria-label={titre} style={css({ "--i": i })}>
                    {contenu}
                  </span>
                );
              })}
            </div>
            {per.parMois ? <p className="v-help pl-astuce">Touchez un mois pour n&apos;afficher que lui.</p> : null}
          </section>

          <section className="v-card pl-c">
            {tutelle || !v.personnes.length ? (
              <div className="pl-h">
                <h2>Par service</h2>
              </div>
            ) : (
              <div className="onglets" role="tablist">
                <Link role="tab" href={lienVue(base, f, { vue: "ag" })} aria-selected={vue === "ag"} scroll={false}>
                  <Icone n="equipe" s={16} />
                  Par personne<span className="o-n">{v.personnes.length}</span>
                </Link>
                <Link role="tab" href={lienVue(base, f, { vue: "svc" })} aria-selected={vue === "svc"} scroll={false}>
                  <Icone n="instance" s={16} />
                  Par service
                </Link>
              </div>
            )}
            <div className="pl-tb">
              {groupes.length ? (
                <Repli n={7}>
                  {groupes.map((g, i) => {
                    const sel = (vue === "ag" ? f.ag : f.svc) === g.cle;
                    const vers = vue === "ag" ? { ag: sel ? "" : g.cle, vue: "ag" } : { svc: sel ? "" : g.cle, vue: "svc" };
                    return (
                      <Link key={g.cle} className={`pl-tl${sel ? " sel" : ""}`} href={lienVue(base, f, vers)} scroll={false} aria-current={sel || undefined} style={css({ "--i": Math.min(i, 7) })}>
                        <span className="pl-tn">
                          <b>{g.cle}</b>
                          <small>
                            {vue === "svc" ? `${v.tempsServices ? Math.round((100 * g.temps) / v.tempsServices) : 0} % du temps` : `${nb(g.sortis)} ${g.sortis > 1 ? "étapes" : "étape"}`}
                            {g.attente ? ` · ${g.attente} en attente` : ""}
                            {g.retard ? (
                              <>
                                {" · "}
                                <em>{g.retard} en retard</em>
                              </>
                            ) : null}
                          </small>
                        </span>
                        {g.delais != null ? (
                          <span className="pl-tp">
                            <span className={`barre ${g.delais < 70 ? "warn" : "ok"}`}>
                              <i style={{ width: `${g.delais}%` }} />
                            </span>
                            <small>{g.delais} % dans les délais</small>
                          </span>
                        ) : (
                          <span className="pl-tp">
                            <small>sans délai fixé</small>
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </Repli>
              ) : (
                <p className="v-help">Rien sur la période.</p>
              )}
            </div>
          </section>
        </aside>
      </div>

      {v.retards.length ? (
        <section className="sec pl-hd">
          <div className="sec-h">
            <div>
              <h2>
                <Icone n="alerte" s={18} />
                En retard maintenant <span className="o-n">{v.retards.length}</span>
              </h2>
            </div>
          </div>
          <div className="v-card pl-hl">
            <Repli n={6}>
              {v.retards.map(({ trajet: t, passage: p, jours, surLeTotal }, i) => (
                <Link key={t.id} className="pl-hr" href={lien({ d: t.id })} scroll={false} style={css({ "--i": Math.min(i, 6) })}>
                  <span className="pl-ht">
                    <b>{t.numero}</b>
                    <small>{tutelle ? t.procedureLibelle : t.objet}</small>
                  </span>
                  <span className="pl-he">
                    <span>{p?.libelle ?? "—"}</span>
                    <small>{p ? (tutelle ? p.service : (p.agent ?? p.service)) : ""}</small>
                  </span>
                  <span className="pl-hs">
                    +{jours} j{surLeTotal ? <small>sur le total</small> : null}
                  </span>
                  <Icone n="chevron" s={16} />
                </Link>
              ))}
            </Repli>
          </div>
        </section>
      ) : null}

      <div className="acts pl-a">
        <a
          className="v-btn ghost"
          href={`${base}/rapport${(tutelle ? /^trimestre:/ : /^mois:/).test(v.per.code) ? `?per=${encodeURIComponent(v.per.code)}` : ""}`}
          target="_blank"
          rel="noopener"
          title={tutelle ? "Le trimestre choisi, sinon le dernier trimestre terminé" : "Le mois choisi, sinon le dernier mois terminé"}
        >
          <Icone n="fichier" s={16} />
          {tutelle ? "Rapport trimestriel (PDF)" : "Rapport mensuel (PDF)"}
        </a>
        <a className="v-btn ghost" href={lienVue(`${base}/export`, f)}>
          <Icone n="telecharger" s={16} />
          Exporter cette vue
        </a>
      </div>

      {trajet ? <PanneauTrajet t={trajet} c={c} tutelle={tutelle} agence={agence} fermer={lien({ d: "" })} /> : d ? <PanneauIntrouvable fermer={lien({ d: "" })} /> : null}
    </div>
  );
}

/** Barre : temps moyen (empilé par famille d'acteurs), repère de la cible. */
function Barre({ m, e, cible, famille, dem, agence }: { m: Mesure; e: number; cible: number | null; famille: Famille | null; dem: boolean; agence: string }) {
  const segs: [Famille, number][] = famille ? [[famille, m.moyen]] : FAMILLES.filter(([k]) => k !== "dem" || dem).map(([k]) => [k, m.familles[k]]);
  return (
    <span className="pl-b">
      {segs
        .filter(([, x]) => x > 0)
        .map(([k, x]) => (
          <i key={k} className={`f-${k}`} style={{ width: pct(x, e) }} title={`${libelleFamille(k, agence)} : ${Math.round(x)} j`} />
        ))}
      {cible ? <span className="cb" style={{ left: pct(cible, e) }} /> : null}
    </span>
  );
}

/** Dernier niveau : les dossiers passés par l'étape, en attente d'abord, les plus longs d'abord. */
function Detail({ v, c, lien }: { v: Vue; c: Contexte; lien: (o: { d: string }) => string }) {
  if (!v.detail.length) return <p className="v-help">Aucun dossier à cette étape sur la période.</p>;
  const e = Math.max(1, ...v.detail.map((x) => Math.max(x.jours, x.cible ?? 0)));
  return (
    <div className="pl-l">
      <Repli n={12} pas={30}>
        {v.detail.map(({ trajet: t, passage: p, enCours, jours, cible }, i) => {
          const depasse = p.limite != null && (p.sortieLe ?? c.maintenant) > p.limite;
          return (
            <Link key={`${t.id}-${p.entree}-${i}`} className="pl-r pl-dos" href={lien({ d: t.id })} scroll={false} style={css({ "--i": Math.min(i, 12) })}>
              <span className="pl-rt">
                <b>{t.numero}</b>
                <small>{v.tutelle ? (t.voie ?? t.procedureLibelle) : `${t.objet}${p.agent ? ` · ${p.agent}` : ""}`}</small>
              </span>
              <span className="pl-v">
                <span className="pl-b">
                  <i className={`f-${p.famille}${enCours ? " cours" : ""}`} style={{ width: pct(jours, e) }} />
                  {cible != null ? <span className="cb" style={{ left: pct(cible, e) }} /> : null}
                </span>
                <span className={`pl-n${depasse ? " dep" : ""}`}>
                  <b>{jours} j</b>
                  <small>{enCours ? `depuis le ${formatDate(p.entree)}` : `sorti le ${formatDate(p.sortie)}`}</small>
                </span>
              </span>
              <span />
              <Icone n="chevron" s={16} />
            </Link>
          );
        })}
      </Repli>
    </div>
  );
}

/** Le trajet d'un dossier : chaque étape, son temps, sa cible. */
function PanneauTrajet({ t, c, tutelle, agence, fermer }: { t: Trajet; c: Contexte; tutelle: boolean; agence: string; fermer: string }) {
  const x = ficheTrajet(t, c);
  const e = Math.max(1, ...x.etapes.map((y) => Math.max(y.jours, y.cible ?? 0)));
  const tags: [string, string][] = [
    t.fin ? [t.issue ?? "Clos", ISSUE_DEFAVORABLE.test(t.issue ?? "") ? "t-crit" : "t-fait"] : ["En cours", "t-cours"],
    x.horsDelai == null ? ["Sans délai fixé", ""] : x.horsDelai ? ["Hors délai", "t-warn"] : ["Dans les délais", "t-fait"],
  ];
  return (
    <Tiroir fermer={fermer} kicker="Trajet du dossier" titre={`Trajet du dossier ${t.numero}`} large>
      <div className="dl-h">
        <div className="dl-id">{t.numero}</div>
        <div className="dl-o">{tutelle ? t.procedureLibelle : t.objet}</div>
        <div className="v-help">
          {tutelle ? null : `${t.procedureLibelle}`}
          {t.voie ? `${tutelle ? "" : " · "}voie ${t.voie.toLowerCase()}` : null}
        </div>
        <div className="chips">
          {tags.map(([s, niv]) => (
            <span key={s} className={`v-tag ${niv}`}>
              {s}
            </span>
          ))}
        </div>
      </div>
      <div className="pl-tj-k">
        <div>
          <span className="v-kicker">Délai de l&apos;{agence}</span>
          <b className={t.cible != null && x.temps.agence > t.cible ? "dep" : ""}>{x.temps.agence} j</b>
          <small>{t.cible != null ? `cible ${t.cible} j` : "sans délai global"}</small>
        </div>
        <div>
          <span className="v-kicker">Horloge arrêtée</span>
          <b>{x.temps.dem} j</b>
          <small>chez le demandeur</small>
        </div>
        <div>
          <span className="v-kicker">{t.fin ? "Clos le" : "Reçu le"}</span>
          <b>{formatDate(t.fin ?? t.depot)}</b>
          <small>{t.fin ? `reçu le ${formatDate(t.depot)}` : `${x.etapes.length} ${x.etapes.length > 1 ? "étapes" : "étape"} à ce jour`}</small>
        </div>
      </div>
      <div className="pl-tj">
        {x.etapes.length ? (
          x.etapes.map(({ p, jours, cible, depasse }, i) => (
            <div key={`${p.etape}-${i}`} className={`pl-tr${p.sortie ? "" : " cours"}`} style={css({ "--i": i })}>
              <span className="pl-rt">
                <b>{p.libelle}</b>
                <small>
                  {tutelle || p.famille === "dem" || !p.agent ? p.service : p.agent}
                  {p.sortie ? ` · ${formatDate(p.sortie)}` : ` · depuis le ${formatDate(p.entree)}`}
                </small>
              </span>
              <span className="pl-b">
                <i className={`f-${p.famille}${p.sortie ? "" : " cours"}`} style={{ width: pct(jours, e) }} />
                {cible != null ? <span className="cb" style={{ left: pct(cible, e) }} /> : null}
              </span>
              <span className={`pl-n${depasse ? " dep" : ""}`}>
                <b>{jours} j</b>
                <small>{cible != null ? `cible ${cible} j` : p.famille === "dem" ? "horloge arrêtée" : "—"}</small>
              </span>
            </div>
          ))
        ) : (
          <p className="v-help">Aucune étape franchie pour l&apos;instant.</p>
        )}
      </div>
      {!tutelle && t.lien ? (
        <div className="acts">
          <Link className="v-btn" href={t.lien}>
            <Icone n="dossiers" s={16} />
            Ouvrir la fiche
          </Link>
        </div>
      ) : null}
    </Tiroir>
  );
}

function PanneauIntrouvable({ fermer }: { fermer: string }) {
  return (
    <Tiroir fermer={fermer} kicker="Trajet du dossier" titre="Dossier introuvable">
      <p className="v-help">Ce dossier n&apos;existe pas ou n&apos;est plus suivi par le pilotage.</p>
    </Tiroir>
  );
}
