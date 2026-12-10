import Form from "next/form";
import Link from "next/link";
import { changerStatutAction } from "@/app/actions/referentiels";
import { Formulaire, type Champ, type Option } from "@/composants/formulaire";
import { HistoireAutorisation, PrixEnVigueur } from "@/composants/homologation/histoire";
import { Icone } from "@/composants/icones";
import { formatDate } from "@/lib/format";
import type { DossierLie } from "@/modules/dossiers/liste";
import type { Histoire } from "@/modules/homologation/vie";
import {
  LIBELLES_ETAT,
  STATUTS_AUTORISATION,
  TEINTE_ETAT,
  TYPES_AUTORISATION,
  etatAutorisation,
  type Autorisation,
  type Etat,
  type TypeAutorisation,
} from "@/modules/referentiels/referentiels";

// Pièces communes aux trois écrans des référentiels : adresses, recherche,
// autorisations (avec changement de statut motivé), dossiers rattachés.

export type Params = Record<string, string | string[] | undefined>;

/** Un paramètre d'adresse simple (les répétitions sont ignorées). */
export const prm = (p: Params, k: string): string | undefined => {
  const v = p[k];
  return typeof v === "string" && v ? v : undefined;
};

/** L'adresse de l'écran avec ces paramètres (les vides sont retirés). */
export function lien(chemin: string, p: Record<string, string | undefined | null>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${chemin}?${s}` : chemin;
}

export const options = (o: Record<string, string>): Option[] => Object.entries(o).map(([code, libelle]) => ({ code, libelle }));

export function EtatTag({ a, jour }: { a: { statut: Autorisation["statut"]; expire_le: string | null } | null; jour: string }) {
  const e: Etat = etatAutorisation(a, jour);
  return <span className={`v-tag ${TEINTE_ETAT[e]}`}>{LIBELLES_ETAT[e]}</span>;
}

/** Recherche et filtres de l'écran ; les autres paramètres sont gardés. */
export function Recherche({
  chemin,
  q,
  garder,
  exemple,
  children,
}: {
  chemin: string;
  q?: string;
  garder?: Record<string, string | undefined>;
  exemple: string;
  children?: React.ReactNode;
}) {
  return (
    <Form action={chemin} className="rech" role="search" scroll={false}>
      {Object.entries(garder ?? {}).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
      <label className="rech-c">
        <Icone n="recherche" s={18} />
        <span className="sr">Chercher</span>
        <input type="search" name="q" defaultValue={q} placeholder={exemple} maxLength={80} autoComplete="off" />
      </label>
      {children}
      <button type="submit" className="v-btn ghost">
        Chercher
      </button>
    </Form>
  );
}

/** Message de bas de liste quand la limite d'affichage est atteinte. */
export function Limite({ n, limite }: { n: number; limite: number }) {
  return n >= limite ? <p className="v-help lim">Seuls les {limite} premiers sont affichés : affinez la recherche.</p> : null;
}

const DATE_OU_TIRET = (d: string | null) => (d ? formatDate(d) : "—");

/** Les autorisations d'une fiche ; avec le droit de modifier, le statut se change avec un motif. */
/** Les mesures qu'une AMM peut encore recevoir, selon son statut. */
const MESURES_POSSIBLES: Record<string, string> = {
  valide: "Suspendre ou retirer",
  suspendue: "Lever la suspension ou retirer",
  expiree: "Retirer",
};

export function Autorisations({
  liste,
  jour,
  modifier,
  inscrire,
  histoires,
  mesures,
}: {
  liste: Autorisation[];
  jour: string;
  modifier: boolean;
  /** Le compte peut ouvrir une mesure (suspension, retrait, levée) sur une AMM. */
  mesures?: boolean;
  /** Histoire et prix en vigueur des AMM, quand l'écran les a lus. */
  histoires?: Record<string, Histoire>;
  /** Adresse du formulaire d'inscription, si le droit le permet. */
  inscrire?: string;
}) {
  const statuts = options(STATUTS_AUTORISATION);
  return (
    <section className="sec">
      <div className="sec-h">
        <h2>
          <Icone n="tampon" s={18} /> Autorisations
        </h2>
        {inscrire ? (
          <Link className="v-btn ghost sm" href={inscrire} scroll={false}>
            <Icone n="plus" s={16} /> Inscrire
          </Link>
        ) : null}
      </div>
      {liste.length ? (
        <ul className="ref-a">
          {liste.map((a) => (
            <li key={a.id} className="v-card">
              <div className="ref-a-h">
                <span>
                  <b>
                    {TYPES_AUTORISATION[a.type]} {a.numero}
                  </b>
                  {a.organisation ? <small>{a.organisation}</small> : null}
                </span>
                <EtatTag a={a} jour={jour} />
              </div>
              <dl className="defs">
                <dt>Délivrée le</dt>
                <dd>{DATE_OU_TIRET(a.delivree_le)}</dd>
                <dt>Fin de validité</dt>
                <dd>{a.expire_le ? formatDate(a.expire_le) : "Sans échéance"}</dd>
                {a.conditions ? (
                  <>
                    <dt>Conditions</dt>
                    <dd className="pre">{a.conditions}</dd>
                  </>
                ) : null}
                <PrixEnVigueur h={histoires?.[a.id]} />
              </dl>
              <HistoireAutorisation h={histoires?.[a.id]} espace="agents" />
              {mesures && a.type === "amm" && MESURES_POSSIBLES[a.statut] ? (
                <p className="ref-a-m">
                  <Link className="v-btn ghost sm" href={`/dossiers/mesure?autorisation=${a.id}`}>
                    <Icone n="tampon" s={15} /> {MESURES_POSSIBLES[a.statut]}
                  </Link>
                </p>
              ) : null}
              {modifier ? (
                <details className="ref-d">
                  <summary>Changer le statut</summary>
                  <Formulaire
                    action={changerStatutAction}
                    cache={{ id: a.id }}
                    compact
                    envoyer="Changer le statut"
                    champs={[
                      { nom: "statut", libelle: "Nouveau statut", type: "choix", options: statuts.filter((s) => s.code !== a.statut), requis: true },
                      {
                        nom: "motif",
                        libelle: "Motif",
                        type: "zone",
                        requis: true,
                        max: 1000,
                        exemple: "Décision n°…, courrier du titulaire du …",
                        aide: "Inscrit au journal avec le changement.",
                      },
                    ]}
                  />
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="v-help">Aucune autorisation inscrite.</p>
      )}
    </section>
  );
}

const STATUT_DOSSIER = { en_cours: ["En cours", "t-cours"], clos: ["Clos", "t-fait"], abandonne: ["Abandonné", "t-neutre"] } as const;

export function DossiersLies({ liste }: { liste: DossierLie[] }) {
  return (
    <section className="sec">
      <div className="sec-h">
        <h2>
          <Icone n="dossiers" s={18} /> Dossiers
        </h2>
      </div>
      {liste.length ? (
        <ul className="ref-l">
          {liste.map((d) => (
            <li key={d.numero}>
              <Link href={`/dossiers/${d.numero}`} className="ref-l-a">
                <span>
                  <b>{d.numero}</b>
                  <small>
                    {d.objet} · déposé le {formatDate(d.date_depot)}
                  </small>
                </span>
                <span className={`v-tag ${STATUT_DOSSIER[d.statut][1]}`}>{STATUT_DOSSIER[d.statut][0]}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="v-help">Aucun dossier que vous puissiez ouvrir.</p>
      )}
    </section>
  );
}

/** Formulaire d'inscription d'une autorisation, pour un produit, un établissement ou une organisation. */
export function champsAutorisation(type: TypeAutorisation, organisations: Option[] | null): { champs: Champ[]; valeurs: Record<string, string> } {
  const champs: Champ[] = [
    { nom: "type", libelle: "Type", type: "choix", options: options(TYPES_AUTORISATION), requis: true },
    { nom: "numero", libelle: "Numéro", requis: true, max: 60, exemple: "Tel qu'il figure sur la décision" },
    { nom: "statut", libelle: "Statut", type: "choix", options: options(STATUTS_AUTORISATION), requis: true },
    ...(organisations
      ? [{ nom: "organisation_id", libelle: "Titulaire", type: "choix", options: organisations, vide: "Non renseigné" } as Champ]
      : []),
    { nom: "delivree_le", libelle: "Délivrée le", type: "date" },
    { nom: "expire_le", libelle: "Fin de validité", type: "date", aide: "Vide : sans échéance." },
    { nom: "conditions", libelle: "Conditions particulières", type: "zone", max: 2000 },
  ];
  return { champs, valeurs: { type, statut: "valide" } };
}

/** En-tête d'un panneau de saisie. */
export function EnteteSaisie({ titre, aide }: { titre: string; aide: string }) {
  return (
    <header className="ent">
      <h2 className="v-h2">{titre}</h2>
      <p className="v-muted">{aide}</p>
    </header>
  );
}
