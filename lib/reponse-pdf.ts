import { NextResponse } from "next/server";

// Réponses des liens qui rendent un PDF : le fichier, ou, en cas de refus, une
// page courte qui dit quoi faire (le lien s'ouvre dans un onglet).

const echapper = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function pageMessage(status: number, message: string, retour: string, titre = "SIRI"): NextResponse {
  return new NextResponse(
    `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${echapper(titre)}</title>` +
      `<body style="font:16px/1.5 system-ui,sans-serif;padding:48px 24px;max-width:560px;margin:auto;color:#1d2422">` +
      `<p>${echapper(message)}</p><p><a href="${echapper(retour)}">Revenir</a></p></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

export function reponsePdf(pdf: Uint8Array, nom: string): NextResponse {
  return new NextResponse(Buffer.from(pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${nom.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'")}"; filename*=UTF-8''${encodeURIComponent(nom)}`,
      "cache-control": "no-store",
    },
  });
}
