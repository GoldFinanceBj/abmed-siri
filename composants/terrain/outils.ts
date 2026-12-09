import { COTE_PHOTO } from "@/modules/inspection/releve-regles";

// Outils du navigateur pour le relevé : appels à SIRI, photos réduites et
// réencodées (les métadonnées de l'appareil, position comprise, ne partent
// pas), empreintes, heures.

export type Reponse<T> = { ok: true; donnees: T } | { ok: false; statut: number; message: string };

export async function appeler<T>(url: string, init?: RequestInit): Promise<Reponse<T>> {
  try {
    const r = await fetch(url, { ...init, cache: "no-store", credentials: "same-origin" });
    if (r.ok) return { ok: true, donnees: (await r.json()) as T };
    let message = "SIRI n'a pas répondu comme prévu : réessayez.";
    try {
      message = ((await r.json()) as { message?: string }).message ?? message;
    } catch {}
    return { ok: false, statut: r.status, message };
  } catch {
    return { ok: false, statut: 0, message: "Pas de réseau : le relevé reste sur la tablette." };
  }
}

export async function empreinte(b: Blob): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", await b.arrayBuffer());
  return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Photo réduite (1 600 px au plus) et réencodée en JPEG. */
export async function reduirePhoto(f: Blob): Promise<Blob> {
  const img = await createImageBitmap(f, { imageOrientation: "from-image" });
  const k = Math.min(1, COTE_PHOTO / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.width * k));
  c.height = Math.max(1, Math.round(img.height * k));
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  img.close();
  return new Promise((ok, ko) => c.toBlob((b) => (b ? ok(b) : ko(new Error("Photo illisible."))), "image/jpeg", 0.82));
}

export const heure = (iso: string) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
export const jourHeure = (iso: string) =>
  `${new Date(iso).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" })} à ${heure(iso)}`;
export const date = (jour: string) => jour.split("-").reverse().join("/");

export function pluriel(n: number, s: string, p = `${s}s`): string {
  return `${n} ${n > 1 ? p : s}`;
}

/** Position de la tablette à l'arrivée ; refusée ou indisponible, on le note. */
export function position(): Promise<{ position: { latitude: number; longitude: number; precision: number } | null; refusee: boolean }> {
  return new Promise((ok) => {
    if (!("geolocation" in navigator)) return ok({ position: null, refusee: false });
    navigator.geolocation.getCurrentPosition(
      (p) => ok({ position: { latitude: p.coords.latitude, longitude: p.coords.longitude, precision: p.coords.accuracy }, refusee: false }),
      (e) => ok({ position: null, refusee: e.code === e.PERMISSION_DENIED }),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  });
}
