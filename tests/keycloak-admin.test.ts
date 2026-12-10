import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clientIdentites } from "@/lib/keycloak-admin";

// Le client de l'API d'administration de Keycloak, contre un faux serveur :
// jeton du client de service, recherche exacte par adresse, création sans mot
// de passe, réactivation, désactivation suivie de la fermeture des sessions.
// Aucun appel ne lève : une panne rend « echec ».

type Utilisateur = { id: string; email: string; enabled: boolean };

describe("identités Keycloak", () => {
  let serveur: Server;
  let racine: string;
  let utilisateurs: Utilisateur[];
  let appels: string[];
  let jetonRefuse: boolean;

  beforeAll(async () => {
    serveur = createServer((req, res) => {
      let corps = "";
      req.on("data", (x) => (corps += x));
      req.on("end", () => {
        const url = new URL(req.url!, "http://x");
        appels.push(`${req.method} ${url.pathname}${url.search}`);
        const json = (code: number, x?: unknown) => {
          res.writeHead(code, { "content-type": "application/json" });
          res.end(x === undefined ? "" : JSON.stringify(x));
        };
        if (url.pathname === "/realms/bj-agents/protocol/openid-connect/token") {
          const p = new URLSearchParams(corps);
          if (jetonRefuse || p.get("client_id") !== "siri-comptes" || p.get("client_secret") !== "secret-essai") return json(401, {});
          return json(200, { access_token: "jeton-essai" });
        }
        if (req.headers.authorization !== "Bearer jeton-essai") return json(401, {});
        const base = "/admin/realms/bj-agents/users";
        if (req.method === "GET" && url.pathname === base) {
          const e = url.searchParams.get("email");
          return json(200, utilisateurs.filter((u) => u.email === e));
        }
        if (req.method === "POST" && url.pathname === base) {
          const u = JSON.parse(corps) as { email: string; username: string; credentials?: unknown };
          if (u.credentials || u.username !== u.email) return json(400, {});
          if (utilisateurs.some((x) => x.email === u.email)) return json(409, {});
          utilisateurs.push({ id: `u${utilisateurs.length + 1}`, email: u.email, enabled: true });
          return json(201);
        }
        const m = url.pathname.match(/^\/admin\/realms\/bj-agents\/users\/([^/]+)(\/logout)?$/);
        const u = m && utilisateurs.find((x) => x.id === m[1]);
        if (u && req.method === "PUT" && !m[2]) {
          u.enabled = (JSON.parse(corps) as { enabled: boolean }).enabled;
          return json(204);
        }
        if (u && req.method === "POST" && m[2]) return json(204);
        json(404, {});
      });
    });
    await new Promise<void>((r) => serveur.listen(0, "127.0.0.1", r));
    racine = `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((r) => serveur.close(() => r())));

  beforeEach(() => {
    utilisateurs = [{ id: "u0", email: "ancien@agence.bj", enabled: false }];
    appels = [];
    jetonRefuse = false;
  });

  const client = () => clientIdentites({ emetteur: `${racine}/realms/bj-agents/`, client: "siri-comptes", secret: "secret-essai" });

  it("crée l'identité d'une adresse inconnue, sans mot de passe ; la reconnaît ensuite", async () => {
    expect(await client().assurer({ courriel: "a.dossou@agence.bj", prenom: "Afi", nom: "Dossou" })).toBe("creee");
    expect(utilisateurs.at(-1)).toMatchObject({ email: "a.dossou@agence.bj", enabled: true });
    expect(appels).toEqual([
      "POST /realms/bj-agents/protocol/openid-connect/token",
      "GET /admin/realms/bj-agents/users?email=a.dossou%40agence.bj&exact=true&briefRepresentation=true",
      "POST /admin/realms/bj-agents/users",
    ]);
    expect(await client().assurer({ courriel: "a.dossou@agence.bj", prenom: null, nom: "Dossou" })).toBe("existante");
  });

  it("réactive une identité désactivée ; désactive et ferme les sessions", async () => {
    expect(await client().assurer({ courriel: "ancien@agence.bj", prenom: null, nom: "Ancien" })).toBe("reactivee");
    expect(utilisateurs[0]!.enabled).toBe(true);
    appels = [];
    expect(await client().basculer("ancien@agence.bj", false)).toBe("desactivee");
    expect(utilisateurs[0]!.enabled).toBe(false);
    expect(appels.slice(-2)).toEqual(["PUT /admin/realms/bj-agents/users/u0", "POST /admin/realms/bj-agents/users/u0/logout"]);
    // Rien à désactiver : l'identité n'existe pas, le résultat est le même.
    expect(await client().basculer("inconnu@agence.bj", false)).toBe("desactivee");
  });

  it("rend « echec » sans lever si Keycloak refuse ou ne répond pas", async () => {
    jetonRefuse = true;
    expect(await client().assurer({ courriel: "x@agence.bj", prenom: null, nom: "X" })).toBe("echec");
    expect(await client().basculer("ancien@agence.bj", false)).toBe("echec");
    const mort = clientIdentites({ emetteur: "http://127.0.0.1:9/realms/bj-agents", client: "siri-comptes", secret: "secret-essai" });
    expect(await mort.assurer({ courriel: "x@agence.bj", prenom: null, nom: "X" })).toBe("echec");
  });
});
