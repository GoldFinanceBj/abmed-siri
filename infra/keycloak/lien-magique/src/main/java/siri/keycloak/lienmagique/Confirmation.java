package siri.keycloak.lienmagique;

import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.FormParam;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import java.util.regex.Pattern;
import org.jboss.logging.Logger;
import org.keycloak.models.ClientModel;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.RealmModel;
import org.keycloak.models.UserModel;
import org.keycloak.sessions.AuthenticationSessionModel;
import org.keycloak.sessions.RootAuthenticationSessionModel;

/**
 * Page ouverte par le lien du courriel : /realms/{realm}/siri-lien-magique/confirmer.
 * GET n'engage rien (un antivirus de messagerie peut l'ouvrir) ; seul le bouton
 * (POST) confirme la connexion, une fois, dans le délai.
 */
public final class Confirmation {
  private static final Logger LOG = Logger.getLogger(Confirmation.class);
  private static final Pattern IDENTIFIANT = Pattern.compile("^[A-Za-z0-9._:-]{1,200}$");
  private final KeycloakSession session;

  Confirmation(KeycloakSession session) {
    this.session = session;
  }

  @GET
  @Path("confirmer")
  @Produces(MediaType.TEXT_HTML + ";charset=utf-8")
  public Response page(@QueryParam("s") String s, @QueryParam("t") String t, @QueryParam("c") String c, @QueryParam("j") String j) {
    if (!parametresValables(s, t, c, j)) return page(400, "Lien incomplet", "<p>Ce lien est incomplet. Copiez-le en entier depuis le courriel, ou demandez-en un nouveau depuis la page de connexion.</p>");
    String corps = "<p>Vous avez demandé à vous connecter à <b>" + Jetons.echapper(nomService()) + "</b>.</p>"
        + "<form method=\"post\" action=\"confirmer\">"
        + champ("s", s) + champ("t", t) + champ("c", c) + champ("j", j)
        + "<button type=\"submit\">Confirmer ma connexion</button></form>"
        + "<p class=\"n\">Si vous n'avez rien demandé, fermez cette page : personne ne sera connecté.</p>";
    return page(200, "Confirmer la connexion", corps);
  }

  @POST
  @Path("confirmer")
  @Consumes(MediaType.APPLICATION_FORM_URLENCODED)
  @Produces(MediaType.TEXT_HTML + ";charset=utf-8")
  public Response confirmer(@FormParam("s") String s, @FormParam("t") String t, @FormParam("c") String c, @FormParam("j") String j) {
    String perime = "<p>Ce lien n'est plus valable : il a déjà servi, il a expiré, ou un lien plus récent l'a remplacé.</p>"
        + "<p>Revenez à la page de connexion de SIRI pour en demander un nouveau.</p>";
    if (!parametresValables(s, t, c, j)) return page(400, "Lien non valable", perime);
    RealmModel realm = session.getContext().getRealm();
    ClientModel client = realm.getClientByClientId(c);
    RootAuthenticationSessionModel racine = client == null ? null : session.authenticationSessions().getRootAuthenticationSession(realm, s);
    AuthenticationSessionModel a = racine == null ? null : racine.getAuthenticationSession(client, t);
    if (a == null
        || !Jetons.egales(a.getAuthNote(Notes.EMPREINTE), Jetons.empreinte(j))
        || Notes.maintenant() > Notes.nombre(a, Notes.EXPIRE)) {
      return page(410, "Lien non valable", perime);
    }
    UserModel u = null;
    String id = a.getAuthNote(Notes.UTILISATEUR);
    String courriel = a.getAuthNote(Notes.COURRIEL);
    if (id != null) {
      u = session.users().getUserById(realm, id);
    } else if ("1".equals(a.getAuthNote(Notes.CREER)) && courriel != null) {
      // Usager : le compte naît ici, l'adresse étant prouvée par le lien.
      u = session.users().getUserByEmail(realm, courriel);
      if (u == null) {
        u = session.users().addUser(realm, courriel);
        u.setEmail(courriel);
        u.setEnabled(true);
        LOG.infof("Lien magique : compte créé à la confirmation (%s).", realm.getName());
      }
    }
    if (u == null || !u.isEnabled() || courriel == null || !courriel.equalsIgnoreCase(u.getEmail())) {
      a.removeAuthNote(Notes.EMPREINTE);
      return page(410, "Lien non valable", perime);
    }
    if (!u.isEmailVerified()) u.setEmailVerified(true);
    a.removeAuthNote(Notes.EMPREINTE); // usage unique
    a.setAuthNote(Notes.UTILISATEUR, u.getId());
    a.setAuthNote(Notes.CONFIRME, "1");
    return page(200, "Connexion confirmée",
        "<p><b>C'est confirmé.</b> Revenez à la page de SIRI où vous avez demandé le lien : la connexion s'y poursuit d'elle-même.</p>"
            + "<p class=\"n\">Si vous l'avez demandé sur un autre appareil, c'est sur cet appareil-là que vous êtes connecté. Vous pouvez fermer cette page.</p>");
  }

  private static boolean parametresValables(String s, String t, String c, String j) {
    return s != null && t != null && c != null && IDENTIFIANT.matcher(s).matches() && IDENTIFIANT.matcher(t).matches()
        && IDENTIFIANT.matcher(c).matches() && Jetons.bienForme(j);
  }

  private String nomService() {
    RealmModel r = session.getContext().getRealm();
    return r.getDisplayName() != null ? r.getDisplayName() : r.getName();
  }

  private static String champ(String nom, String valeur) {
    return "<input type=\"hidden\" name=\"" + nom + "\" value=\"" + Jetons.echapper(valeur) + "\">";
  }

  private static Response page(int statut, String titre, String corps) {
    String html = "<!doctype html><html lang=\"fr\"><head><meta charset=\"utf-8\">"
        + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta name=\"robots\" content=\"noindex\">"
        + "<title>" + Jetons.echapper(titre) + " — SIRI</title><style>"
        + "body{margin:0;background:#f3f4f1;font:16px/1.5 system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#1a1f24}"
        + "main{max-width:460px;margin:12vh auto;background:#fff;border-radius:18px;padding:32px;box-shadow:0 1px 2px rgba(0,0,0,.06),0 8px 30px rgba(0,0,0,.06)}"
        + "h1{font-size:24px;line-height:1.2;margin:0 0 16px}.n{color:#55606b;font-size:14px}"
        + "button{font:inherit;font-weight:600;background:#0f5257;color:#fff;border:0;border-radius:10px;padding:12px 20px;width:100%;cursor:pointer;margin:8px 0}"
        + "@media (max-width:520px){main{margin:16px;padding:24px}}"
        + "</style></head><body><main><h1>" + Jetons.echapper(titre) + "</h1>" + corps + "</main></body></html>";
    return Response.status(statut)
        .entity(html)
        .type(MediaType.TEXT_HTML + ";charset=utf-8")
        .header("Cache-Control", "no-store")
        .header("Referrer-Policy", "no-referrer")
        .header("X-Frame-Options", "DENY")
        .header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
        .build();
  }
}
