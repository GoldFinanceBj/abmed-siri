import Link from "next/link";
import { notFound } from "next/navigation";
import { Coquille } from "@/composants/coquille";
import { Icone } from "@/composants/icones";
import { Engagements, FicheDemandeSupport, ListeDemandes, VideDemandes } from "@/composants/support/demandes";
import { NouvelleDemande } from "@/composants/support/nouvelle-demande";
import { exigerCompte } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate } from "@/lib/format";
import { paysCourant } from "@/lib/requete-pays";
import { gabarit, libelleGabarit } from "@/modules/support/regles";
import { ficheDemande, lireReglageSupport, mesDemandes, questionnaireEnAttente, type FicheDemande } from "@/modules/support/support";

// « Aide et support » des agents (/support) et des usagers
// (/mon-espace/support) : les mêmes écrans, chacun dans son espace. Une
// demande ne se lit que par qui l'a écrite et par le support (EXP-02,
// EXP-03, OF-14).

type Espace = "agents" | "usagers";
const BASE: Record<Espace, string> = { agents: "/support", usagers: "/mon-espace/support" };
const GROUPE: Record<Espace, string> = { agents: "Mon travail", usagers: "Mon espace" };
const NUMERO = /^SUP-\d{4,}$/;

export async function PageMesDemandes({ espace }: { espace: Espace }) {
  const compte = await exigerCompte(espace);
  const { pays, infos } = await paysCourant();
  const sql = base(pays);
  const jour = aujourdhui(new Date(), infos.fuseau);
  const [demandes, reglage, sus] = await Promise.all([mesDemandes(sql, compte), lireReglageSupport(sql), questionnaireEnAttente(sql, compte, jour)]);
  const b = BASE[espace];
  const ouvertes = demandes.filter((d) => d.statut !== "resolue").length;
  return (
    <Coquille compte={compte} pays={infos} actif={b} groupe={GROUPE[espace]} titre="Aide et support">
      <div className="ent-p">
        <div>
          <div className="v-kicker">Assistance · {infos.agence}</div>
          <h1 className="titre">Aide et support</h1>
          <p className="v-help">
            Un écran bloque, un chiffre paraît faux, une question sur SIRI : écrivez au support. Chaque réponse arrive ici et dans la cloche.
          </p>
        </div>
        <Link className="v-btn primary" href={`${b}/nouvelle`}>
          <Icone n="plus" s={16} w={2} />
          Nouvelle demande
        </Link>
      </div>
      {sus ? (
        <div className="v-card par-s sup-sus" role="status">
          <div>
            <b>{sus.titre}</b>
            <p className="v-help">Dix affirmations, deux minutes, sans votre nom : dites-nous si SIRI vous facilite le travail. Ouvert jusqu&apos;au {formatDate(sus.fermee_le)}.</p>
          </div>
          <Link className="v-btn" href="/support/avis">
            Répondre
          </Link>
        </div>
      ) : null}
      <div className="sup-g2">
        <section aria-labelledby="sup-mes">
          <div className="sec-h">
            <h2 id="sup-mes" className="v-h2">
              Mes demandes
            </h2>
            {ouvertes ? <span className="v-help">{ouvertes === 1 ? "une en cours" : `${ouvertes} en cours`}</span> : null}
          </div>
          {demandes.length ? <ListeDemandes demandes={demandes} base={b} fuseau={infos.fuseau} /> : <VideDemandes nouvelle={`${b}/nouvelle`} />}
        </section>
        <Engagements r={reglage} jour={jour} />
      </div>
    </Coquille>
  );
}

export async function PageNouvelleDemande({ espace, depuis }: { espace: Espace; depuis?: string }) {
  const compte = await exigerCompte(espace);
  const { pays, infos } = await paysCourant();
  const reglage = await lireReglageSupport(base(pays));
  const g = depuis ? gabarit(depuis) : null;
  const b = BASE[espace];
  return (
    <Coquille compte={compte} pays={infos} actif={b} groupe={GROUPE[espace]} titre="Nouvelle demande">
      <div className="ent-p">
        <div>
          <div className="v-kicker">
            <Link href={b}>Aide et support</Link> · nouvelle demande
          </div>
          <h1 className="titre">Écrire au support</h1>
        </div>
      </div>
      <div className="sup-g2">
        <div className="v-card par-s">
          <NouvelleDemande depuis={g} depuisLibelle={g ? libelleGabarit(g) : null} retour={depuis && g ? depuis : b} />
        </div>
        <Engagements r={reglage} jour={aujourdhui(new Date(), infos.fuseau)} />
      </div>
    </Coquille>
  );
}

export async function PageDemande({ espace, numero, fait, admin = false }: { espace: Espace; numero: string; fait?: string; admin?: boolean }) {
  if (!NUMERO.test(numero)) notFound();
  const compte = await exigerCompte(espace);
  const { pays, infos } = await paysCourant();
  let f: FicheDemande;
  try {
    f = await ficheDemande(base(pays), compte, numero);
  } catch (e) {
    if (e instanceof Introuvable) notFound();
    throw e;
  }
  // Côté administration, seul le support lit la fiche.
  if (admin && !f.estSupport) notFound();
  const liste = admin ? { href: "/administration/support", libelle: "Support et usages" } : { href: BASE[espace], libelle: "Aide et support" };
  return (
    <Coquille compte={compte} pays={infos} actif={admin ? "/administration/support" : BASE[espace]} groupe={admin ? "Administration" : GROUPE[espace]} titre={f.numero}>
      <FicheDemandeSupport f={f} fuseau={infos.fuseau} liste={liste} fait={fait} />
    </Coquille>
  );
}
