import "server-only";
import net from "node:net";
import tls from "node:tls";

// Client de l'antivirus du pays (clamd, commande INSTREAM) : le fichier lui
// est transmis en flux, par blocs préfixés de leur longueur, terminé par un
// bloc nul. Réponse : « stream: OK », « stream: <signature> FOUND », ou une
// erreur (fichier trop gros pour la configuration de clamd, par exemple).
//
// Deux adresses possibles :
// - « tcp://hôte:port » : clamd sur la même machine ou le même réseau privé ;
// - « tls-psk://identité:clé@hôte:port » : clamd derrière un tunnel TLS à clé
//   partagée (stunnel, infra/serveur) quand SIRI le joint par Internet. La clé
//   authentifie SIRI auprès du tunnel et chiffre le fichier en transit ; clamd
//   ne s'expose jamais lui-même.

export type Verdict = { saine: true } | { saine: false; signature: string };

const BLOC = 64 * 1024;

export type AdresseAntivirus = { hote: string; port: number; psk?: { identite: string; cle: Buffer } };

/** Même forme que la configuration du pays (lib/pays.ts). La clé ne figure jamais dans un message d'erreur. */
export function lireAdresse(adresse: string): AdresseAntivirus {
  const simple = adresse.match(/^tcp:\/\/([a-z0-9.-]+):(\d{1,5})$/i);
  if (simple) return { hote: simple[1]!, port: Number(simple[2]) };
  const psk = adresse.match(/^tls-psk:\/\/([A-Za-z0-9_-]{1,64}):([A-Za-z0-9]{32,128})@([a-z0-9.-]+):(\d{1,5})$/i);
  if (psk) return { hote: psk[3]!, port: Number(psk[4]), psk: { identite: psk[1]!, cle: Buffer.from(psk[2]!, "utf8") } };
  throw new Error("Adresse de l'antivirus invalide : tcp://hôte:port ou tls-psk://identité:clé@hôte:port attendu.");
}

/** Suites TLS 1.2 à clé partagée (TLS 1.3 n'accepte pas de clé externe dans Node). */
const SUITES_PSK = "PSK-AES256-GCM-SHA384:PSK-CHACHA20-POLY1305:PSK-AES128-GCM-SHA256";

function connecter(a: AdresseAntivirus): { socket: net.Socket; pret: string } {
  if (!a.psk) return { socket: net.connect({ host: a.hote, port: a.port }), pret: "connect" };
  const { identite, cle } = a.psk;
  const socket = tls.connect({
    host: a.hote,
    port: a.port,
    servername: /^[\d.]+$/.test(a.hote) ? undefined : a.hote,
    minVersion: "TLSv1.2",
    maxVersion: "TLSv1.2",
    ciphers: SUITES_PSK,
    pskCallback: () => ({ psk: cle, identity: identite }),
    // Pas de certificat avec une suite PSK : c'est la clé partagée qui authentifie le tunnel.
    checkServerIdentity: () => undefined,
  });
  return { socket, pret: "secureConnect" };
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
  const { socket, pret } = connecter(lireAdresse(adresse));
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
      socket.once(pret, resolve);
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
