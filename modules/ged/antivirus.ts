import "server-only";
import net from "node:net";

// Client de l'antivirus du pays (clamd, commande INSTREAM) : le fichier lui
// est transmis en flux, par blocs préfixés de leur longueur, terminé par un
// bloc nul. Réponse : « stream: OK », « stream: <signature> FOUND », ou une
// erreur (fichier trop gros pour la configuration de clamd, par exemple).

export type Verdict = { saine: true } | { saine: false; signature: string };

const BLOC = 64 * 1024;

export function lireAdresse(adresse: string): { hote: string; port: number } {
  const m = adresse.match(/^tcp:\/\/([a-z0-9.-]+):(\d{1,5})$/i);
  if (!m) throw new Error(`Adresse de l'antivirus invalide : ${adresse}`);
  return { hote: m[1]!, port: Number(m[2]) };
}

export function lireReponse(texte: string): Verdict {
  const r = texte.replace(/\0+$/, "").trim();
  if (/^stream: OK$/.test(r)) return { saine: true };
  const trouve = r.match(/^stream: (.+) FOUND$/);
  if (trouve) return { saine: false, signature: trouve[1]! };
  throw new Error(`Antivirus : ${r || "réponse vide"}`);
}

/** Analyse un flux ; lève une erreur si l'antivirus ne répond pas ou refuse (le fichier reste alors en attente). */
export async function analyserFlux(adresse: string, flux: ReadableStream<Uint8Array>, delaiMs = 180_000): Promise<Verdict> {
  const { hote, port } = lireAdresse(adresse);
  const socket = net.connect({ host: hote, port });
  socket.setTimeout(delaiMs);
  const reponse: Buffer[] = [];
  const fin = new Promise<string>((resolve, reject) => {
    socket.on("data", (d) => reponse.push(d));
    socket.on("end", () => resolve(Buffer.concat(reponse).toString("utf8")));
    socket.on("timeout", () => socket.destroy(new Error("Antivirus : délai dépassé.")));
    socket.on("error", reject);
  });
  // Une erreur d'écriture (clamd a déjà répondu et fermé) se lit dans la réponse.
  fin.catch(() => {});
  const ecrire = (b: Uint8Array) =>
    new Promise<void>((resolve, reject) => {
      if (socket.destroyed) return reject(new Error("Antivirus : connexion fermée."));
      socket.write(b, (e) => (e ? reject(e) : resolve()));
    });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    await ecrire(Buffer.from("zINSTREAM\0"));
    const lecteur = flux.getReader();
    for (;;) {
      const { done, value } = await lecteur.read();
      if (done) break;
      for (let i = 0; i < value.length; i += BLOC) {
        const morceau = value.subarray(i, i + BLOC);
        const entete = Buffer.alloc(4);
        entete.writeUInt32BE(morceau.length);
        await ecrire(entete);
        await ecrire(morceau);
      }
    }
    await ecrire(Buffer.alloc(4));
  } catch {
    // clamd a pu interrompre l'envoi (taille maximale atteinte) : sa réponse fait foi.
    socket.end();
    return lireReponse(await fin);
  }
  socket.end();
  return lireReponse(await fin);
}
