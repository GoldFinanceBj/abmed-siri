// Conversion HTML → PDF par Gotenberg (service libre, installé dans le pays).
// Le navigateur de Gotenberg n'a pas accès au réseau (liste de refus,
// compose.yaml) : le document ne charge rien d'extérieur. PDF/A-2b, pour
// l'archivage. Sans dépendance à Next : utilisable par les scripts.

export type Conversion = { html: string; pied: string; titre: string; auteur: string };
export type Convertisseur = (c: Conversion) => Promise<Uint8Array>;

/**
 * L'adresse peut porter un utilisateur et un mot de passe
 * (« https://siri:…@hôte ») : ils partent en authentification de base, jamais
 * dans l'URL appelée (fetch refuse une URL qui en contient).
 */
export function lireAdresseGotenberg(adresse: string): { url: string; autorisation: string | null } {
  const u = new URL(adresse);
  const autorisation = u.username
    ? `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString("base64")}`
    : null;
  u.username = "";
  u.password = "";
  return { url: `${u.toString().replace(/\/+$/, "")}/forms/chromium/convert/html`, autorisation };
}

export function gotenberg(adresse: string, delaiMs = 60_000): Convertisseur {
  const { url, autorisation } = lireAdresseGotenberg(adresse);
  return async (c) => {
    const f = new FormData();
    f.append("files", new Blob([c.html], { type: "text/html" }), "index.html");
    f.append("files", new Blob([c.pied], { type: "text/html" }), "footer.html");
    f.append("paperWidth", "8.27");
    f.append("paperHeight", "11.7");
    f.append("marginTop", "0");
    f.append("marginBottom", "0");
    f.append("marginLeft", "0");
    f.append("marginRight", "0");
    f.append("preferCssPageSize", "true");
    f.append("printBackground", "true");
    f.append("pdfa", "PDF/A-2b");
    f.append("metadata", JSON.stringify({ Title: c.titre, Author: c.auteur, Creator: "SIRI" }));
    const r = await fetch(url, {
      method: "POST",
      body: f,
      headers: autorisation ? { authorization: autorisation } : undefined,
      signal: AbortSignal.timeout(delaiMs),
    });
    if (!r.ok) throw new Error(`Gotenberg a répondu ${r.status} : ${(await r.text()).slice(0, 300)}`);
    const pdf = new Uint8Array(await r.arrayBuffer());
    if (pdf.length < 5 || new TextDecoder().decode(pdf.subarray(0, 5)) !== "%PDF-") throw new Error("Gotenberg n'a pas rendu de PDF.");
    return pdf;
  };
}
