import "server-only";
import { base, type Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { PAYS, type CodePays } from "@/lib/pays";
import { adresseIp } from "@/lib/requete";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { openapi, point, POINTS, type Resultat } from "@/modules/interfaces/api-v1";
import { empreinteJeton, jetonPresente, REFUS, refusAppel, type EtatConnecteur, type MotifRefus } from "@/modules/interfaces/regles";

// La passerelle de l'API v1 (TEC-06) : le pays de l'hôte, le jeton (forme,
// empreinte, expiration, révocation), le connecteur (ouvert, pas coupé), la
// portée (au jeton ET au connecteur), la limite d'appels par minute ; puis
// la lecture, et l'inscription de l'appel, accepté ou refusé, au suivi des
// appels. Un appel dont l'inscription échoue ne rend pas ses données.

const ENTETES = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };

function json(statut: number, corps: unknown, plus: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(corps), { status: statut, headers: { ...ENTETES, ...plus } });
}

type JetonAppel = {
  id: string;
  connecteur: string;
  expire_le: Date;
  revoque_le: Date | null;
  portees: string[];
  etat: EtatConnecteur;
  portees_connecteur: string[];
  limite_minute: number;
};

/** Contrôle et sert un appel ; `chemin` désigne le point (POINTS), `id` l'objet demandé. */
export async function servirApi(requete: Request, chemin: string, id?: string, maintenant = new Date()): Promise<Response> {
  const debut = performance.now();
  const p = paysDeLaRequete(requete);
  if (!p) return json(404, { message: REFUS.introuvable.message });
  return traiterAppel(base(p.pays), p.pays, requete, chemin, id, maintenant, debut);
}

/** Le cœur de la passerelle, sans Next (testé sur une base réelle). */
export async function traiterAppel(
  sql: Sql,
  pays: CodePays,
  requete: Request,
  chemin: string,
  id: string | undefined,
  maintenant = new Date(),
  debut = performance.now(),
): Promise<Response> {
  const pt = point(chemin);
  const url = new URL(requete.url);
  let motif: MotifRefus | null = null;
  let message: string | null = null;
  let jeton: JetonAppel | null = null;
  let resultat: Resultat | null = null;

  const presente = jetonPresente(requete.headers.get("authorization"), pays);
  if (!presente) motif = requete.headers.has("authorization") ? "jeton_inconnu" : "jeton_absent";
  else {
    [jeton = null] = await sql<JetonAppel[]>`
      select j.id, j.connecteur, j.expire_le, j.revoque_le, j.portees, c.etat, c.portees as portees_connecteur, c.limite_minute
      from jeton_api j join connecteur c on c.code = j.connecteur
      where j.empreinte = ${empreinteJeton(presente)}`;
    if (!jeton) motif = "jeton_inconnu";
    else {
      motif = refusAppel({ etat: jeton.etat, portees: jeton.portees_connecteur }, jeton, pt.portee, maintenant);
      if (!motif) {
        const [x] = await sql<{ n: number }[]>`
          select count(*)::int as n from appel_api where jeton_id = ${jeton.id} and le > ${maintenant}::timestamptz - interval '1 minute'`;
        if (x!.n >= jeton.limite_minute) motif = "limite";
      }
    }
  }

  if (!motif) {
    try {
      resultat = await pt.lire(sql, url, id);
    } catch (e) {
      if (e instanceof Introuvable) motif = "introuvable";
      else if (e instanceof ErreurMetier) {
        motif = "requete";
        message = e.message;
      } else {
        console.error("[api v1]", e);
        motif = "erreur";
      }
    }
  }

  const statut = motif ? REFUS[motif].statut : 200;
  try {
    await sql`
      insert into appel_api (le, connecteur, jeton_id, methode, chemin, statut, duree_ms, elements, motif, adresse_ip)
      values (${maintenant}, ${jeton?.connecteur ?? null}, ${jeton?.id ?? null}, ${requete.method.toUpperCase()},
              ${`${url.pathname}${url.search}`.slice(0, 500)}, ${statut}, ${Math.max(0, Math.round(performance.now() - debut))},
              ${motif ? null : (resultat?.elements ?? null)}, ${motif}, ${adresseIp(requete.headers)})`;
    if (jeton && !motif) {
      await sql`
        update jeton_api set dernier_appel_le = ${maintenant}
        where id = ${jeton.id} and (dernier_appel_le is null or dernier_appel_le < ${maintenant}::timestamptz - interval '1 minute')`;
    }
  } catch (e) {
    console.error("[api v1] suivi des appels", e);
    return json(500, { message: REFUS.erreur.message });
  }

  if (motif) {
    const plus: Record<string, string> = {};
    if (statut === 401) plus["www-authenticate"] = `Bearer realm="SIRI"`;
    if (motif === "limite") plus["retry-after"] = "60";
    return json(statut, { message: message ?? REFUS[motif].message }, plus);
  }
  return json(200, resultat!.corps);
}

/** L'accueil de l'API : sa version, ses points, sa documentation. Sans jeton. */
export function accueilApi(requete: Request): Response {
  const p = paysDeLaRequete(requete);
  if (!p) return json(404, { message: REFUS.introuvable.message });
  return json(200, {
    api: `SIRI — ${PAYS[p.pays].agence}`,
    version: "1",
    documentation: "/api/v1/openapi.json",
    points: POINTS.map((x) => ({ chemin: `/api/v1${x.chemin}`, portee: x.portee, resume: x.resume })),
  });
}

/** Le document OpenAPI, sans jeton : il décrit l'API, il ne sert aucune donnée. */
export function documentApi(requete: Request): Response {
  const p = paysDeLaRequete(requete);
  if (!p) return json(404, { message: REFUS.introuvable.message });
  return json(200, openapi(p.origine, PAYS[p.pays].agence));
}
