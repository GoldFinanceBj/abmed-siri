import { AwsClient } from "aws4fetch";
import { beforeAll, describe, expect, it } from "vitest";
import { controlerCle, creerStockage, disposition } from "@/lib/stockage";

// Stockage S3 réel (SeaweedFS en local, docker compose). Sans ESSAI_S3_ENDPOINT, sauté.
const ENDPOINT = process.env.ESSAI_S3_ENDPOINT;
const config = { endpoint: ENDPOINT ?? "http://127.0.0.1:8333", region: "us-east-1", bucket: "siri-essai", cle: "siri-dev", secret: "siri-dev-secret" };

describe("clés et noms de fichiers", () => {
  it("refuse les clés qui sortent de leur dossier", () => {
    expect(controlerCle("dossiers/abc/v1/rapport.pdf")).toBe("dossiers/abc/v1/rapport.pdf");
    for (const k of ["../x", "a/../b", "/a", "a//b", "a/", "A.pdf", "a b"]) expect(() => controlerCle(k)).toThrow();
  });
  it("propose un nom de téléchargement sûr, accents compris", () => {
    expect(disposition('Rapport "final" é.pdf')).toBe(`attachment; filename="Rapport _final_ e.pdf"; filename*=UTF-8''Rapport%20%22final%22%20%C3%A9.pdf`);
  });
});

const d = ENDPOINT ? describe : describe.skip;

d("stockage S3 (réel)", () => {
  const s = creerStockage(config);
  beforeAll(async () => {
    const c = new AwsClient({ accessKeyId: config.cle, secretAccessKey: config.secret, service: "s3", region: config.region });
    await c.fetch(`${config.endpoint}/${config.bucket}`, { method: "PUT" });
  });

  it("écrit, lit, copie, signe une lecture de courte durée, efface", async () => {
    const contenu = new TextEncoder().encode("SIRI — fichier d'essai");
    await s.ecrire("essai/a.txt", contenu, "text/plain");
    expect(await s.entete("essai/a.txt")).toMatchObject({ taille: contenu.length });
    expect(new TextDecoder().decode((await s.lire("essai/a.txt"))!)).toBe("SIRI — fichier d'essai");
    await s.copier("essai/a.txt", "essai/b.txt");
    const url = await s.urlLecture("essai/b.txt", { nom: "copie é.txt", duree: 60 });
    const r = await fetch(url);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("SIRI — fichier d'essai");
    // Sans signature, rien n'est lisible : le bucket est privé.
    expect((await fetch(`${config.endpoint}/${config.bucket}/essai/b.txt`)).status).toBe(403);
    await s.supprimer("essai/a.txt");
    await s.supprimer("essai/b.txt");
    expect(await s.lire("essai/a.txt")).toBeNull();
  });
});
