import "server-only";
import { AwsClient } from "aws4fetch";
import { configPays, type CodePays } from "@/lib/pays";

// Les fichiers d'un pays, par l'API S3 standard (stockage S3 de Supabase au
// départ, MinIO ou SeaweedFS dans le pays ensuite). Bucket privé : aucun
// fichier n'a d'adresse publique ; on lit par une URL signée de courte durée,
// émise après le contrôle des droits.

export type Stockage = {
  /** URL de lecture signée (60 s par défaut), avec le nom proposé au téléchargement. */
  urlLecture(cle: string, options: { nom: string; type?: string; duree?: number }): Promise<string>;
  /** URL de dépôt signée, à usage du navigateur pour un seul objet. */
  urlDepot(cle: string, options: { type: string; duree?: number }): Promise<string>;
  /** `nom` : nom proposé au téléchargement, enregistré avec l'objet (tous les stockages ne lisent pas celui de l'URL signée). */
  ecrire(cle: string, corps: Uint8Array, type: string, nom?: string): Promise<void>;
  lire(cle: string): Promise<Uint8Array | null>;
  entete(cle: string): Promise<{ taille: number; type: string } | null>;
  /** Lecture en flux, pour les gros fichiers (empreinte, antivirus) : rien n'est gardé en mémoire. */
  lireFlux(cle: string): Promise<ReadableStream<Uint8Array> | null>;
  /** Écriture d'un gros objet en plusieurs parties (5 Mio au moins chacune, sauf la dernière). */
  ecrireEnParties(cle: string, type: string, nom?: string): Promise<EcritureEnParties>;
  copier(source: string, destination: string): Promise<void>;
  supprimer(cle: string): Promise<void>;
};

export type EcritureEnParties = {
  partie(numero: number, corps: Uint8Array): Promise<void>;
  terminer(): Promise<void>;
  abandonner(): Promise<void>;
};

const echapperXml = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export type ConfigS3 = { endpoint: string; region: string; bucket: string; cle: string; secret: string };

const CLE_VALIDE = /^[a-z0-9][a-z0-9/_.-]{0,500}$/;

export function controlerCle(cle: string): string {
  if (!CLE_VALIDE.test(cle) || cle.includes("..") || cle.includes("//") || cle.endsWith("/")) {
    throw new Error(`Clé de stockage refusée : ${cle}`);
  }
  return cle;
}

/** En-tête Content-Disposition sûr (RFC 6266 / 5987) pour un nom de fichier quelconque. */
export function disposition(nom: string): string {
  const ascii = nom.normalize("NFD").replace(/[^\x20-\x7e]/g, "").replace(/["\\]/g, "_").trim() || "fichier";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(nom)}`;
}

export function creerStockage(c: ConfigS3): Stockage {
  const client = new AwsClient({ accessKeyId: c.cle, secretAccessKey: c.secret, service: "s3", region: c.region, retries: 2 });
  const base = c.endpoint.replace(/\/+$/, "");
  const url = (cle: string) =>
    `${base}/${encodeURIComponent(c.bucket)}/${controlerCle(cle).split("/").map(encodeURIComponent).join("/")}`;

  const signer = async (cible: string, methode: string, duree: number, entetes?: Record<string, string>) => {
    const u = new URL(cible);
    u.searchParams.set("X-Amz-Expires", String(duree));
    const r = await client.sign(u.toString(), { method: methode, headers: entetes, aws: { signQuery: true } });
    return r.url;
  };

  const verifier = async (r: Response, quoi: string) => {
    if (!r.ok) throw new Error(`Stockage : ${quoi} refusé (${r.status}).`);
  };

  return {
    async urlLecture(cle, { nom, type, duree = 60 }) {
      const u = new URL(url(cle));
      u.searchParams.set("response-content-disposition", disposition(nom));
      if (type) u.searchParams.set("response-content-type", type);
      return signer(u.toString(), "GET", duree);
    },
    async urlDepot(cle, { type, duree = 300 }) {
      return signer(url(cle), "PUT", duree, { "content-type": type });
    },
    async ecrire(cle, corps, type, nom) {
      const headers: Record<string, string> = { "content-type": type };
      if (nom) headers["content-disposition"] = disposition(nom);
      const r = await client.fetch(url(cle), { method: "PUT", body: new Blob([corps as Uint8Array<ArrayBuffer>]), headers });
      await verifier(r, "écriture");
    },
    async lire(cle) {
      const r = await client.fetch(url(cle), { method: "GET" });
      if (r.status === 404) return null;
      await verifier(r, "lecture");
      return new Uint8Array(await r.arrayBuffer());
    },
    async entete(cle) {
      const r = await client.fetch(url(cle), { method: "HEAD" });
      if (r.status === 404) return null;
      await verifier(r, "consultation");
      return { taille: Number(r.headers.get("content-length") ?? 0), type: r.headers.get("content-type") ?? "" };
    },
    async lireFlux(cle) {
      const r = await client.fetch(url(cle), { method: "GET" });
      if (r.status === 404) return null;
      await verifier(r, "lecture");
      if (!r.body) throw new Error("Stockage : lecture sans contenu.");
      return r.body;
    },
    async ecrireEnParties(cle, type, nom) {
      const cible = url(cle);
      const headers: Record<string, string> = { "content-type": type };
      if (nom) headers["content-disposition"] = disposition(nom);
      const debut = await client.fetch(`${cible}?uploads`, { method: "POST", headers });
      await verifier(debut, "ouverture d'un envoi en parties");
      const id = (await debut.text()).match(/<UploadId>([^<]+)<\/UploadId>/)?.[1];
      if (!id) throw new Error("Stockage : identifiant d'envoi en parties absent.");
      const q = (extra: string) => `${cible}?${extra}uploadId=${encodeURIComponent(id)}`;
      const parties: { numero: number; etag: string }[] = [];
      return {
        async partie(numero, corps) {
          const r = await client.fetch(q(`partNumber=${numero}&`), { method: "PUT", body: new Blob([corps as Uint8Array<ArrayBuffer>]) });
          await verifier(r, `écriture de la partie ${numero}`);
          const etag = r.headers.get("etag");
          if (!etag) throw new Error(`Stockage : partie ${numero} sans ETag.`);
          parties.push({ numero, etag });
        },
        async terminer() {
          const corps =
            "<CompleteMultipartUpload>" +
            parties
              .sort((a, b) => a.numero - b.numero)
              .map((p) => `<Part><PartNumber>${p.numero}</PartNumber><ETag>${echapperXml(p.etag)}</ETag></Part>`)
              .join("") +
            "</CompleteMultipartUpload>";
          const r = await client.fetch(q(""), { method: "POST", body: corps, headers: { "content-type": "application/xml" } });
          await verifier(r, "fin d'un envoi en parties");
          // S3 peut répondre 200 avec une erreur dans le corps.
          if ((await r.text()).includes("<Error>")) throw new Error("Stockage : fin d'un envoi en parties refusée.");
        },
        async abandonner() {
          const r = await client.fetch(q(""), { method: "DELETE" });
          if (r.status !== 404) await verifier(r, "abandon d'un envoi en parties");
        },
      };
    },
    async copier(source, destination) {
      const src = `/${c.bucket}/${controlerCle(source).split("/").map(encodeURIComponent).join("/")}`;
      const r = await client.fetch(url(destination), { method: "PUT", headers: { "x-amz-copy-source": src } });
      await verifier(r, "copie");
    },
    async supprimer(cle) {
      const r = await client.fetch(url(cle), { method: "DELETE" });
      if (r.status !== 404) await verifier(r, "suppression");
    },
  };
}

const stockages = new Map<CodePays, Stockage>();

export function stockage(pays: CodePays): Stockage {
  let s = stockages.get(pays);
  if (!s) {
    s = creerStockage(configPays(pays).s3);
    stockages.set(pays, s);
  }
  return s;
}
