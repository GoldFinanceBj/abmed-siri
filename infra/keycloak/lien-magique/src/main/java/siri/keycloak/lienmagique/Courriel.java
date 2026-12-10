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
    // Charte SIRI, en tableau et styles en ligne : seule forme que toutes les messageries respectent.
    String note = "color:#7d8d92;font-size:13px;line-height:1.5;margin:0 0 8px";
    String html = "<!doctype html><html lang=\"fr\"><body style=\"margin:0;padding:0;background:#f3f5f2\">"
        + "<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"background:#f3f5f2\"><tr><td align=\"center\" style=\"padding:32px 16px\">"
        + "<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"max-width:520px;background:#ffffff;border-radius:18px;"
        + "border:1px solid #e6e9e7;font:15px/1.5 Arial,Helvetica,sans-serif;color:#0e1b20\"><tr><td style=\"padding:28px 32px\">"
        + "<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" style=\"margin-bottom:20px\"><tr>"
        + "<td style=\"width:36px;height:36px;border-radius:11px;background:#c9a24a;color:#0b2a31;text-align:center;vertical-align:middle;"
        + "font:600 19px/36px Georgia,serif\">S</td>"
        + "<td style=\"padding-left:10px;font:600 17px Georgia,serif;letter-spacing:.04em;color:#0e1b20\">SIRI</td></tr></table>"
        + "<p style=\"margin:0 0 12px\">Bonjour,</p><p style=\"margin:0\">Pour vous connecter à " + Jetons.echapper(service)
        + ", ouvrez ce lien puis cliquez sur « Confirmer ma connexion » :</p>"
        + "<p style=\"margin:24px 0\"><a href=\"" + e + "\" style=\"background:#12505e;color:#ffffff;padding:12px 22px;border-radius:21px;"
        + "font-weight:bold;text-decoration:none;display:inline-block\">Me connecter à SIRI</a></p>"
        + "<p style=\"" + note + "\">Le lien vaut " + (Notes.DUREE_S / 60) + " minutes et ne sert qu'une fois. "
        + "Vous pouvez l'ouvrir sur un autre appareil (votre téléphone, par exemple) : la page où vous l'avez demandé se connectera d'elle-même.</p>"
        + "<p style=\"" + note + "\">Si vous n'avez rien demandé, ignorez ce message : personne ne peut se connecter sans ce lien.</p>"
        + "</td></tr></table></td></tr></table></body></html>";
    session.getProvider(EmailSenderProvider.class).send(realm.getSmtpConfig(), adresse, sujet, texte, html);
  }
}
