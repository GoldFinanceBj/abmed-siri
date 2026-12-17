import "server-only";
import { configPays, type CodePays } from "@/lib/pays";

// Identités Keycloak des agents, tenues par SIRI : quand l'administration
// ouvre un compte, l'identité est créée (sans mot de passe : l'agent se
// connecte par lien magique) ; quand elle le désactive, l'identité l'est aussi
// et ses sessions sont fermées. API d'administration de Keycloak, par le
// client de service du pays (droits manage-users et view-users du domaine des
// agents). Aucun appel ne lève : l'issue est rendue, puis journalisée.

export type EtatIdentite = "creee" | "existante" | "reactivee" | "desactivee" | "non_configure" | "echec";

export type Identites = {
  /** Crée l'identité, ou réactive celle qui existe déjà à cette adresse. */
  assurer(p: { courriel: string; prenom: string | null; nom: string }): Promise<EtatIdentite>;
  /** Désactive l'identité et ferme ses sessions ; ou la réactive. */
  basculer(courriel: string, actif: boolean): Promise<EtatIdentite>;
};

/** Pour les tests et les pays sans client de service. */
export const SANS_KEYCLOAK: Identites = {
  assurer: async () => "non_configure",
  basculer: async () => "non_configure",
};

const DELAI_MS = 8000;

export function identitesKeycloak(pays: CodePays): Identites {
  const c = configPays(pays);
  return c.keycloakAdmin && c.oidc ? clientIdentites({ emetteur: c.oidc.agents.emetteur, ...c.keycloakAdmin }) : SANS_KEYCLOAK;
}

/** Le client de l'API d'administration, pour un domaine donné par son émetteur OIDC. */
export function clientIdentites(p: { emetteur: string; client: string; secret: string }): Identites {
  const emetteur = p.emetteur.replace(/\/+$/, "");
  const i = emetteur.lastIndexOf("/realms/");
  const racine = emetteur.slice(0, i);
  const domaine = emetteur.slice(i + "/realms/".length);
  const api = `${racine}/admin/realms/${encodeURIComponent(domaine)}`;
  const { client, secret } = p;

  const jeton = async (): Promise<string> => {
    const r = await fetch(`${emetteur}/protocol/openid-connect/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: client, client_secret: secret }),
      signal: AbortSignal.timeout(DELAI_MS),
    });
    if (!r.ok) throw new Error(`jeton ${r.status}`);
    return ((await r.json()) as { access_token: string }).access_token;
  };
  const appel = async (t: string, chemin: string, init: RequestInit = {}) =>
    fetch(`${api}${chemin}`, {
      ...init,
      headers: { authorization: `Bearer ${t}`, "content-type": "application/json", ...init.headers },
      signal: AbortSignal.timeout(DELAI_MS),
    });
  const trouver = async (t: string, courriel: string): Promise<{ id: string; enabled: boolean } | null> => {
    const r = await appel(t, `/users?email=${encodeURIComponent(courriel)}&exact=true&briefRepresentation=true`);
    if (!r.ok) throw new Error(`recherche ${r.status}`);
    const l = (await r.json()) as { id: string; email?: string; enabled: boolean }[];
    return l.find((u) => u.email?.toLowerCase() === courriel) ?? null;
  };

  return {
    async assurer({ courriel, prenom, nom }) {
      try {
        const t = await jeton();
        const u = await trouver(t, courriel);
        if (u) {
          if (u.enabled) return "existante";
          const r = await appel(t, `/users/${u.id}`, { method: "PUT", body: JSON.stringify({ enabled: true }) });
          return r.ok ? "reactivee" : "echec";
        }
        const r = await appel(t, "/users", {
          method: "POST",
          body: JSON.stringify({ username: courriel, email: courriel, emailVerified: true, enabled: true, firstName: prenom ?? "", lastName: nom }),
        });
        return r.status === 201 ? "creee" : r.status === 409 ? "existante" : "echec";
      } catch {
        return "echec";
      }
    },
    async basculer(courriel, actif) {
      try {
        const t = await jeton();
        const u = await trouver(t, courriel);
        if (!u) return actif ? "echec" : "desactivee";
        const r = await appel(t, `/users/${u.id}`, { method: "PUT", body: JSON.stringify({ enabled: actif }) });
        if (!r.ok) return "echec";
        if (!actif) await appel(t, `/users/${u.id}/logout`, { method: "POST" });
        return actif ? "reactivee" : "desactivee";
      } catch {
        return "echec";
      }
    },
  };
}
