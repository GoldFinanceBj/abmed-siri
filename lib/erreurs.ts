// Deux sortes de refus. Le message d'une ErreurMetier s'affiche tel quel : une
// phrase, en français, qui dit quoi faire. Introuvable devient une réponse 404
// (hors de ses droits, rien n'existe : jamais 403).

export class ErreurMetier extends Error {
  override name = "ErreurMetier";
}

export class Introuvable extends Error {
  override name = "Introuvable";
  constructor() {
    super("Introuvable.");
  }
}
