package siri.keycloak.lienmagique;

import org.keycloak.sessions.AuthenticationSessionModel;

/** Notes gardées dans la session d'authentification Keycloak (jamais dans le navigateur). */
final class Notes {
  static final String EMPREINTE = "siri.lien.empreinte";
  static final String EXPIRE = "siri.lien.expire";
  static final String COURRIEL = "siri.lien.courriel";
  static final String UTILISATEUR = "siri.lien.utilisateur";
  static final String CREER = "siri.lien.creer";
  static final String ENVOYE = "siri.lien.envoye";
  static final String CONFIRME = "siri.lien.confirme";

  /** Durée de validité d'un lien, et délai minimal entre deux envois. */
  static final long DUREE_S = 600;
  static final long ENTRE_ENVOIS_S = 60;

  private Notes() {}

  static void effacer(AuthenticationSessionModel s) {
    for (String n : new String[] {EMPREINTE, EXPIRE, COURRIEL, UTILISATEUR, CREER, ENVOYE, CONFIRME}) s.removeAuthNote(n);
  }

  static long nombre(AuthenticationSessionModel s, String note) {
    try {
      String v = s.getAuthNote(note);
      return v == null ? 0 : Long.parseLong(v);
    } catch (NumberFormatException e) {
      return 0;
    }
  }

  static long maintenant() {
    return System.currentTimeMillis() / 1000;
  }
}
