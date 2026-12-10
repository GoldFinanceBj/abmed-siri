import { formatDate } from "@/lib/format";
import {
  LIBELLES_CADRE_VACCINATION,
  LIBELLES_CONSTAT,
  LIBELLES_HYPOTHESE,
  type Constat,
  type RapportInvestigation,
} from "@/modules/vigilance/comites-regles";

// Le rapport d'investigation d'une MAPI, rendu et figé : lu sur la fiche du
// cas par l'agence. Il n'entre ni dans la déclaration, ni dans le suivi public.

const NIVEAU: Record<Constat, string> = { conforme: "t-fait", non_conforme: "t-alerte", non_verifie: "t-neutre" };

export function RapportInvestigationLu({ r }: { r: RapportInvestigation }) {
  return (
    <div className="vig-inv">
      <dl className="defs">
        <dt>Équipe</dt>
        <dd>
          {r.equipe}, à partir du {formatDate(r.debut)}
        </dd>
        <dt>Vaccination</dt>
        <dd>
          le {formatDate(r.vaccination.date)} · {r.vaccination.lieu} · {LIBELLES_CADRE_VACCINATION[r.vaccination.cadre]}
        </dd>
        {r.vaccines_meme_lot !== null ? (
          <>
            <dt>Même lot</dt>
            <dd>
              {r.vaccines_meme_lot} personne{r.vaccines_meme_lot > 1 ? "s" : ""} vaccinée{r.vaccines_meme_lot > 1 ? "s" : ""}
              {r.autres_cas !== null ? `, dont ${r.autres_cas} cas semblable${r.autres_cas > 1 ? "s" : ""}` : ""}
            </dd>
          </>
        ) : null}
      </dl>
      <h3>Vaccins administrés</h3>
      <ul className="vig-p">
        {r.vaccins.map((v, k) => (
          <li key={k}>
            <span className="v-tag t-warn">Vaccin</span>
            <div>
              <b>{v.nom}</b>
              <div className="v-help">
                {[`lot ${v.lot}`, v.fabricant, v.peremption ? `péremption ${formatDate(v.peremption)}` : null, v.diluant_lot ? `diluant lot ${v.diluant_lot}` : null]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
          </li>
        ))}
      </ul>
      <h3>Constats</h3>
      <ul className="vig-cst">
        <li>
          <span className={`v-tag ${NIVEAU[r.chaine_froid]}`}>{LIBELLES_CONSTAT[r.chaine_froid]}</span>
          <div>
            <b>Chaîne du froid</b>
            {r.chaine_froid_constat ? <div className="v-help">{r.chaine_froid_constat}</div> : null}
          </div>
        </li>
        <li>
          <span className={`v-tag ${NIVEAU[r.pratiques]}`}>{LIBELLES_CONSTAT[r.pratiques]}</span>
          <div>
            <b>Pratiques de vaccination</b>
            {r.pratiques_constat ? <div className="v-help">{r.pratiques_constat}</div> : null}
          </div>
        </li>
      </ul>
      {r.prelevements ? (
        <>
          <h3>Prélèvements</h3>
          <p>{r.prelevements}</p>
        </>
      ) : null}
      <p className="sgn-d">{r.constats}</p>
      <div className="vig-hyp">
        <span className="v-help">Hypothèse de l&apos;enquêteur</span>
        <b>{LIBELLES_HYPOTHESE[r.hypothese]}</b>
      </div>
      {r.recommandations ? (
        <>
          <h3>Recommandations</h3>
          <p>{r.recommandations}</p>
        </>
      ) : null}
    </div>
  );
}
