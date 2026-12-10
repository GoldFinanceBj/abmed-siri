import type { Sql } from "@/lib/base";
import { formatDate } from "@/lib/format";
import { journaliser, type Evenement } from "@/lib/journal";
import { parametreEnVigueur } from "@/modules/homologation/parametrage";
import type { Executeur } from "@/modules/parametrage/reglages";

// Échéances des AMM, tenues chaque jour par l'échéancier (modules/echeancier/
// taches.ts) :
// - une suspension à durée fixée prend fin d'elle-même le lendemain de son
//   dernier jour : l'AMM revient en vigueur (ou échue, si son terme est passé
//   entre-temps) ;
// - une AMM en vigueur dont le terme est passé devient échue (hypothèse de
//   travail : l'agence peut préférer un délai de grâce, à trancher) ;
// - avant le terme, les représentants du titulaire sont prévenus aux seuils
//   des réglages (« alertes d'expiration », 180, 90, 30 jours par exemple),
//   une fois par seuil et par échéance, sauf si un renouvellement est déjà
//   en cours. Plusieurs seuils atteints le même jour (premier passage, ou
//   seuils ajoutés) ne donnent qu'une alerte, la plus pressante.
// Rejouable : chaque passage ne traite que ce qui reste à faire.

export type BilanEcheances = { finsSuspension: number; expirations: number; alertes: number };

const LIEN_PRODUITS = "/mon-espace/produits";

/** Comptes des représentants du titulaire qui couvrent le produit de l'autorisation. */
async function representants(tx: Executeur, organisationId: string, produitId: string | null): Promise<string[]> {
  const l = await tx<{ compte_id: string }[]>`
    select distinct r.compte_id from representation r join compte c on c.id = r.compte_id
    where r.organisation_id = ${organisationId} and c.actif and c.espace = 'usagers'
      and r.debut <= now() and (r.fin is null or r.fin > now())
      and (r.produits is null or ${produitId}::uuid = any (r.produits))`;
  return l.map((x) => x.compte_id);
}

export async function traiterEcheancesAutorisations(sql: Sql, jour: string): Promise<BilanEcheances> {
  const seuils = (await parametreEnVigueur(sql))?.parametre.alertes_expiration ?? [];
  return sql.begin(async (tx) => {
    const evenements: Evenement[] = [];
    const trace = (id: string, details: Record<string, unknown>): Evenement => ({ action: "homologation", compteId: null, entite: "autorisation", entiteId: id, details });

    // Fins de suspension.
    const suspendues = await tx<{ id: string; numero: string; fin: string; le: string; expire_le: string | null }[]>`
      select id, numero, suspension_fin::text as fin, (suspension_fin + 1)::text as le, expire_le::text
      from autorisation
      where statut = 'suspendue' and suspension_fin is not null and suspension_fin < ${jour}::date
      order by numero
      for update`;
    for (const a of suspendues) {
      const statut = a.expire_le && a.expire_le < a.le ? "expiree" : "valide";
      await tx`update autorisation set statut = ${statut}, suspension_fin = null where id = ${a.id}`;
      await tx`
        insert into vie_autorisation (autorisation_id, nature, le, statut, expire_le, details)
        values (${a.id}, 'fin_suspension', ${a.le}, ${statut}, ${a.expire_le}, ${tx.json({ fin: a.fin })})`;
      evenements.push(trace(a.id, { operation: "fin_suspension", numero: a.numero, le: a.le, statut }));
    }

    // Expirations.
    const echues = await tx<{ id: string; numero: string; expire_le: string; le: string }[]>`
      select id, numero, expire_le::text, (expire_le + 1)::text as le
      from autorisation
      where type = 'amm' and statut = 'valide' and expire_le is not null and expire_le < ${jour}::date
      order by numero
      for update`;
    for (const a of echues) {
      await tx`update autorisation set statut = 'expiree' where id = ${a.id}`;
      await tx`
        insert into vie_autorisation (autorisation_id, nature, le, statut, expire_le, details)
        values (${a.id}, 'expiration', ${a.le}, 'expiree', ${a.expire_le}, ${tx.json({ echeance: a.expire_le })})`;
      evenements.push(trace(a.id, { operation: "expiration", numero: a.numero, echeance: a.expire_le }));
    }

    // Alertes avant l'échéance.
    let alertes = 0;
    if (seuils.length) {
      const max = Math.max(...seuils);
      const proches = await tx<{ id: string; numero: string; expire_le: string; reste: number; organisation_id: string | null; produit_id: string | null; produit: string | null; deja: number[] }[]>`
        select a.id, a.numero, a.expire_le::text, (a.expire_le - ${jour}::date) as reste, a.organisation_id, a.produit_id, p.nom as produit,
               coalesce((select array_agg(x.jours) from alerte_expiration x where x.autorisation_id = a.id and x.echeance = a.expire_le), '{}') as deja
        from autorisation a left join produit p on p.id = a.produit_id
        where a.type = 'amm' and a.statut = 'valide' and a.expire_le >= ${jour}::date and a.expire_le - ${jour}::date <= ${max}
          and not exists (
            select 1 from demande_homologation h join dossier d on d.id = h.dossier_id
            where h.autorisation_id = a.id and h.famille = 'renouvellement' and d.statut = 'en_cours')
        order by a.expire_le, a.numero`;
      for (const a of proches) {
        const nouveaux = seuils.filter((j) => a.reste <= j && !a.deja.includes(j));
        if (!nouveaux.length) continue;
        const comptes = a.organisation_id ? await representants(tx, a.organisation_id, a.produit_id) : [];
        const titre = `AMM ${a.numero}${a.produit ? ` (${a.produit})` : ""} : échéance le ${formatDate(a.expire_le)}${
          a.reste === 0 ? ", aujourd'hui" : `, dans ${a.reste} jour${a.reste > 1 ? "s" : ""}`
        }. Pensez à demander son renouvellement.`;
        for (const c of comptes) {
          await tx`insert into notification (compte_id, type, titre, lien) values (${c}, 'echeance_amm', ${titre.slice(0, 300)}, ${LIEN_PRODUITS})`;
        }
        for (const j of nouveaux) {
          await tx`insert into alerte_expiration (autorisation_id, echeance, jours, le, prevenus) values (${a.id}, ${a.expire_le}, ${j}, ${jour}, ${comptes.length})`;
        }
        evenements.push(trace(a.id, { operation: "alerte_expiration", numero: a.numero, echeance: a.expire_le, reste: a.reste, seuils: nouveaux, prevenus: comptes.length }));
        alertes++;
      }
    }

    await journaliser(tx, evenements);
    return { finsSuspension: suspendues.length, expirations: echues.length, alertes };
  });
}
