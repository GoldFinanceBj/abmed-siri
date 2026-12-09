package siri.keycloak.lienmagique;

import org.keycloak.email.EmailException;
import org.keycloak.email.EmailSenderProvider;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.RealmModel;

/** Le courriel qui porte le lien : court, en français, sans autre contenu. */
final class Courriel {
  private Courriel() {}

  static void envoyer(KeycloakSession session, RealmModel realm, String adresse, String lien) throws EmailException {
    String service = realm.getDisplayName() != null ? realm.getDisplayName() : realm.getName();
    String sujet = "Votre lien de connexion à SIRI";
    String texte = "Bonjour,\n\n"
        + "Pour vous connecter à " + service + ", ouvrez ce lien puis cliquez sur « Confirmer ma connexion » :\n\n"
        + lien + "\n\n"
        + "Le lien vaut " + (Notes.DUREE_S / 60) + " minutes et ne sert qu'une fois. Vous pouvez l'ouvrir sur un autre appareil "
        + "(votre téléphone, par exemple) : la page où vous l'avez demandé se connectera d'elle-même.\n\n"
        + "Si vous n'avez rien demandé, ignorez ce message : personne ne peut se connecter sans ce lien.\n";
    String e = Jetons.echapper(lien);
    String html = "<!doctype html><html lang=\"fr\"><body style=\"font:15px/1.5 Arial,Helvetica,sans-serif;color:#1a1f24;margin:0;padding:24px\">"
        + "<p>Bonjour,</p><p>Pour vous connecter à " + Jetons.echapper(service) + ", ouvrez ce lien puis cliquez sur « Confirmer ma connexion » :</p>"
        + "<p style=\"margin:24px 0\"><a href=\"" + e + "\" style=\"background:#0f5257;color:#fff;padding:12px 20px;border-radius:8px;"
        + "text-decoration:none;display:inline-block\">Me connecter à SIRI</a></p>"
        + "<p style=\"color:#55606b;font-size:13px\">Le lien vaut " + (Notes.DUREE_S / 60) + " minutes et ne sert qu'une fois. "
        + "Vous pouvez l'ouvrir sur un autre appareil (votre téléphone, par exemple) : la page où vous l'avez demandé se connectera d'elle-même.</p>"
        + "<p style=\"color:#55606b;font-size:13px\">Si vous n'avez rien demandé, ignorez ce message : personne ne peut se connecter sans ce lien.</p>"
        + "</body></html>";
    session.getProvider(EmailSenderProvider.class).send(realm.getSmtpConfig(), adresse, sujet, texte, html);
  }
}
