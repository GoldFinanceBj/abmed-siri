import Link from "next/link";
import { notFound } from "next/navigation";
import { completerDepuisPortailAction } from "@/app/actions/vigilance";
import { Coquille } from "@/composants/coquille";
import { SaisieCas } from "@/composants/vigilance/saisie-cas";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { ficheCasPortail, medicamentsAuChoix, organisationsDuDeclarant, type FicheCasPortail } from "@/modules/vigilance/cas";
import {
  ageEnClair,
  ETAT_POUR_LE_DECLARANT,
  LIBELLES_CRITERE,
  LIBELLES_ISSUE,
  LIBELLES_NATURE_CAS,
  LIBELLES_ROLE_PRODUIT,
  LIBELLES_SEXE,
  slugCas,
} from "@/modules/vigilance/cas-regles";

export const metadata = { title: "Déclaration de vigilance · SIRI" };

// Une déclaration du titulaire : son état en clair, ce qu'il a déclaré
// (versions successives), la demande d'information de l'agence s'il y en a
// une, et le complément, qui devient la version suivante.

const FAITS: Record<string, string> = {
  declare: "Déclaration reçue et numérotée. Un pharmacien de l'agence va l'examiner ; vous pourrez la compléter ici.",
  complete: "Complément reçu : il devient une nouvelle version de votre déclaration.",
};

export default async function DeclarationDuTitulaire({ params, searchParams }: { params: Promise<{ cas: string }>; searchParams: Promise<{ fait?: string; completer?: string }> }) {
  const compte = await exigerCompte("usagers");
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  let f: FicheCasPortail;
  try {
    f = await ficheCasPortail(sql, compte, (await params).cas);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  const q = await searchParams;
  const quand = (d: Date) => formatHorodatage(d, infos.fuseau);
  const derniere = f.versions.at(-1)!;
  const completer = f.peutCompleter && (Boolean(f.demande) || q.completer === "1");
  const medicaments = completer ? await medicamentsAuChoix(sql, (await organisationsDuDeclarant(sql, compte)).map((o) => o.id)) : [];
  const c = derniere.contenu;
  const age = ageEnClair(c.patient);

  return (
    <Coquille compte={compte} pays={infos} actif="/mon-espace/vigilance" groupe="Mon espace" titre={f.numero}>
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href="/mon-espace/vigilance">Déclarations de vigilance</Link> · {f.organisation}
          </div>
          <h1 className="titre">{f.numero}</h1>
          <p className="v-help">
            {LIBELLES_NATURE_CAS[f.nature]} · reçue le {quand(f.recuLe)}
          </p>
        </div>
      </div>
      {q.fait && FAITS[q.fait] ? (
        <p className="frm-ok par-ok" role="status">
          {FAITS[q.fait]}
        </p>
      ) : null}
      <section className="v-card par-s sgn-s">
        <h2 className="cal-h">État</h2>
        <p className="vig-et">{f.demande ? "L'agence vous demande une information complémentaire." : ETAT_POUR_LE_DECLARANT[f.etat]}</p>
        {f.demande ? (
          <>
            {f.demande.motif ? <p className="sgn-d">{f.demande.motif}</p> : null}
            {f.demande.avant ? <p className="v-help">Réponse attendue avant le {formatDate(f.demande.avant)}.</p> : null}
          </>
        ) : null}
      </section>

      {completer ? (
        <section className="sgn-s">
          <div className="sec-h">
            <h2>{f.demande ? "Répondre : compléter la déclaration" : "Compléter la déclaration"}</h2>
          </div>
          <SaisieCas
            action={completerDepuisPortailAction}
            mode={{ t: "complement", cas: f.numero, origine: "complément du déclarant" }}
            initial={c}
            medicaments={medicaments}
            jour={aujourdhui(new Date(), infos.fuseau)}
            bouton="Envoyer le complément"
          />
        </section>
      ) : null}

      <section className="v-card par-s sgn-s">
        <div className="vig-vh">
          <h2 className="cal-h">Ce que vous avez déclaré{f.versions.length > 1 ? ` · version ${derniere.numero}` : ""}</h2>
          {f.peutCompleter && !completer ? (
            <Link className="v-btn ghost sm" href={`/mon-espace/vigilance/${slugCas(f.numero)}?completer=1`}>
              Compléter
            </Link>
          ) : null}
        </div>
        <dl className="defs">
          <dt>Patient</dt>
          <dd>{[c.patient.initiales, c.patient.sexe ? LIBELLES_SEXE[c.patient.sexe] : null, age].filter(Boolean).join(" · ") || "non précisé"}</dd>
          <dt>Médicaments</dt>
          <dd>
            {c.produits.map((p, k) => (
              <div key={k}>
                {p.nom} <span className="v-help">({LIBELLES_ROLE_PRODUIT[p.role].toLowerCase()}{p.lot ? `, lot ${p.lot}` : ""})</span>
              </div>
            ))}
          </dd>
          <dt>Effets</dt>
          <dd>
            {c.effets.map((e, k) => (
              <div key={k}>
                {e.description}{" "}
                <span className="v-help">
                  ({[LIBELLES_ISSUE[e.issue].toLowerCase(), ...e.criteres.map((x) => LIBELLES_CRITERE[x].toLowerCase())].join(", ")})
                </span>
              </div>
            ))}
          </dd>
        </dl>
        {c.recit ? <p className="sgn-d">{c.recit}</p> : null}
        {f.versions.length > 1 ? (
          <p className="v-help">
            {f.versions.length} versions : {f.versions.map((v) => `${v.numero} (${quand(v.recuLe)})`).join(", ")}.
          </p>
        ) : null}
      </section>
    </Coquille>
  );
}
