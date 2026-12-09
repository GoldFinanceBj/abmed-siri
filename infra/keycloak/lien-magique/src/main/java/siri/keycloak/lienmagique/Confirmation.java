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
import org.keycloak.services.Urls;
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
        + "<button class=\"pf-v5-c-button pf-m-primary pf-m-block\" type=\"submit\">Confirmer ma connexion</button></form>"
        + "<p class=\"siri-note\">Si vous n'avez rien demandé, fermez cette page : personne ne sera connecté.</p>";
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
        "<div class=\"siri-ok\" aria-hidden=\"true\">✓</div>"
            + "<p><b>C'est confirmé.</b> Revenez à la page de SIRI où vous avez demandé le lien : la connexion s'y poursuit d'elle-même.</p>"
            + "<p class=\"siri-note\">Si vous l'avez demandé sur un autre appareil, c'est sur cet appareil-là que vous êtes connecté. Vous pouvez fermer cette page.</p>");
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

  /** Page dans la charte SIRI : la feuille de style et les polices du thème « siri », servies par Keycloak. */
  private Response page(int statut, String titre, String corps) {
    RealmModel r = session.getContext().getRealm();
    String nom = nomService();
    if (nom.startsWith("SIRI ")) nom = nom.substring(5);
    String agence = nom.contains(" — ") ? nom.substring(0, nom.indexOf(" — ")) : nom;
    String espace = r.getName().endsWith("usagers") ? "Espace usagers" : "Espace agents";
    String theme = Urls.themeRoot(session.getContext().getUri().getBaseUri()).getPath() + "/login/siri";
    String html = "<!doctype html><html lang=\"fr\"><head><meta charset=\"utf-8\">"
        + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta name=\"robots\" content=\"noindex\">"
        + "<meta name=\"color-scheme\" content=\"light\">"
        + "<title>" + Jetons.echapper(titre) + " — SIRI</title>"
        + "<link rel=\"icon\" href=\"" + Jetons.echapper(theme) + "/img/favicon.svg\" type=\"image/svg+xml\">"
        + "<link rel=\"stylesheet\" href=\"" + Jetons.echapper(theme) + "/css/siri.css\">"
        + "</head><body class=\"siri\"><main class=\"siri-page\"><div class=\"siri-carte siri-confirmer\">"
        + "<div class=\"siri-marque\"><span class=\"siri-sceau\" aria-hidden=\"true\">S</span>"
        + "<span class=\"siri-lb\"><b>SIRI</b><small>" + Jetons.echapper(agence) + "</small></span></div>"
        + "<header class=\"siri-entete\"><p class=\"siri-kicker\">" + espace + "</p>"
        + "<h1 class=\"siri-titre\">" + Jetons.echapper(titre) + "</h1></header>"
        + "<div class=\"siri-corps\">" + corps + "</div></div>"
        + "<p class=\"siri-mention\">Système d'information de régulation intégré · " + Jetons.echapper(agence) + "</p>"
        + "</main></body></html>";
    return Response.status(statut)
        .entity(html)
        .type(MediaType.TEXT_HTML + ";charset=utf-8")
        .header("Cache-Control", "no-store")
        .header("Referrer-Policy", "no-referrer")
        .header("X-Frame-Options", "DENY")
        .header("Content-Security-Policy",
            "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
        .build();
  }
}
