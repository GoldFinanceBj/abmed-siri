package siri.keycloak.lienmagique;

import jakarta.ws.rs.core.MultivaluedMap;
import jakarta.ws.rs.core.Response;
import java.net.URI;
import java.util.Locale;
import java.util.regex.Pattern;
import org.jboss.logging.Logger;
import org.keycloak.authentication.AuthenticationFlowContext;
import org.keycloak.authentication.Authenticator;
import org.keycloak.email.EmailException;
import org.keycloak.forms.login.LoginFormsProvider;
import org.keycloak.models.AuthenticatorConfigModel;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.RealmModel;
import org.keycloak.models.UserModel;
import org.keycloak.services.Urls;
import org.keycloak.sessions.AuthenticationSessionModel;

/**
 * Connexion par lien envoyé par courriel, sans mot de passe.
 *
 * <p>1. La personne saisit son adresse ; si un compte actif y correspond (ou si le
 * domaine crée les comptes à la demande, pour les usagers), un lien à usage
 * unique, valable dix minutes, lui est envoyé. La page ne dit jamais si
 * l'adresse est connue.
 *
 * <p>2. Le lien ouvre une page de confirmation (bouton) : un antivirus de
 * messagerie qui « ouvre » le lien ne connecte personne.
 *
 * <p>3. La page d'origine, qui attend, constate la confirmation et poursuit le
 * parcours (double facteur éventuel, puis retour vers SIRI). Le lien peut donc
 * être ouvert sur un autre appareil : la connexion se fait là où elle a été
 * demandée, avec la vérification PKCE de SIRI.
 */
public final class LienMagique implements Authenticator {
  private static final Logger LOG = Logger.getLogger(LienMagique.class);
  private static final Pattern COURRIEL = Pattern.compile("^[^\\s@]{1,64}@[^\\s@]{1,190}\\.[^\\s@]{2,63}$");
  static final String FORMULAIRE = "siri-lien-magique-courriel.ftl";
  static final String ATTENTE = "siri-lien-magique-attente.ftl";

  @Override
  public void authenticate(AuthenticationFlowContext ctx) {
    if (ctx.getAuthenticationSession().getAuthNote(Notes.EXPIRE) != null) {
      verifierOuAttendre(ctx, null);
      return;
    }
    String indice = ctx.getAuthenticationSession().getClientNote("login_hint");
    ctx.challenge(formulaire(ctx, indice, null));
  }

  @Override
  public void action(AuthenticationFlowContext ctx) {
    MultivaluedMap<String, String> f = ctx.getHttpRequest().getDecodedFormParameters();
    AuthenticationSessionModel s = ctx.getAuthenticationSession();
    if (f.containsKey("recommencer")) {
      Notes.effacer(s);
      ctx.challenge(formulaire(ctx, null, null));
      return;
    }
    if (s.getAuthNote(Notes.EXPIRE) != null) {
      if (f.containsKey("renvoyer")) {
        long depuis = Notes.maintenant() - Notes.nombre(s, Notes.ENVOYE);
        if (depuis < Notes.ENTRE_ENVOIS_S) {
          verifierOuAttendre(ctx, "Un lien vient d'être envoyé : attendez une minute avant d'en demander un autre.");
          return;
        }
        String erreur = envoyer(ctx, s.getAuthNote(Notes.COURRIEL));
        verifierOuAttendre(ctx, erreur != null ? erreur : "Un nouveau lien vient d'être envoyé ; le précédent ne vaut plus.");
        return;
      }
      verifierOuAttendre(ctx, null);
      return;
    }
    String courriel = f.getFirst("courriel") == null ? "" : f.getFirst("courriel").trim().toLowerCase(Locale.ROOT);
    if (!COURRIEL.matcher(courriel).matches()) {
      ctx.challenge(formulaire(ctx, courriel, "Saisissez une adresse électronique complète, par exemple prenom.nom@exemple.bj."));
      return;
    }
    String erreur = envoyer(ctx, courriel);
    if (erreur != null) {
      Notes.effacer(s);
      ctx.challenge(formulaire(ctx, courriel, erreur));
      return;
    }
    ctx.challenge(attente(ctx, null));
  }

  /** Prépare un nouveau lien et l'envoie si l'adresse le permet ; rend un message d'erreur, ou null. */
  private String envoyer(AuthenticationFlowContext ctx, String courriel) {
    KeycloakSession session = ctx.getSession();
    RealmModel realm = ctx.getRealm();
    AuthenticationSessionModel s = ctx.getAuthenticationSession();
    UserModel u = session.users().getUserByEmail(realm, courriel);
    boolean creer = creerSiInconnu(ctx.getAuthenticatorConfig());
    Notes.effacer(s);
    s.setAuthNote(Notes.COURRIEL, courriel);
    s.setAuthNote(Notes.EXPIRE, Long.toString(Notes.maintenant() + Notes.DUREE_S));
    s.setAuthNote(Notes.ENVOYE, Long.toString(Notes.maintenant()));
    boolean destinataire = (u != null && u.isEnabled()) || (u == null && creer);
    if (!destinataire) {
      // Adresse inconnue ou compte désactivé : même page que pour un envoi, pour
      // ne rien révéler ; aucun lien n'existe, la confirmation est impossible.
      LOG.debugf("Lien magique : aucun envoi pour une adresse sans compte actif (%s).", realm.getName());
      return null;
    }
    String jeton = Jetons.nouveau();
    s.setAuthNote(Notes.EMPREINTE, Jetons.empreinte(jeton));
    if (u != null) s.setAuthNote(Notes.UTILISATEUR, u.getId());
    else s.setAuthNote(Notes.CREER, "1");
    URI lien = Urls.realmBase(ctx.getUriInfo().getBaseUri())
        .path("{realm}/" + ConfirmationFactory.ID + "/confirmer")
        .queryParam("s", s.getParentSession().getId())
        .queryParam("t", s.getTabId())
        .queryParam("c", s.getClient().getClientId())
        .queryParam("j", jeton)
        .build(realm.getName());
    try {
      Courriel.envoyer(session, realm, courriel, lien.toString());
      return null;
    } catch (EmailException e) {
      LOG.errorf(e, "Lien magique : envoi impossible (%s).", realm.getName());
      return "Le courriel n'a pas pu partir : réessayez dans un instant ; si cela persiste, prévenez l'administrateur.";
    }
  }

  private void verifierOuAttendre(AuthenticationFlowContext ctx, String info) {
    AuthenticationSessionModel s = ctx.getAuthenticationSession();
    if (Notes.maintenant() > Notes.nombre(s, Notes.EXPIRE)) {
      String courriel = s.getAuthNote(Notes.COURRIEL);
      Notes.effacer(s);
      ctx.challenge(formulaire(ctx, courriel, "Le lien a expiré : demandez-en un nouveau."));
      return;
    }
    if ("1".equals(s.getAuthNote(Notes.CONFIRME))) {
      UserModel u = ctx.getSession().users().getUserById(ctx.getRealm(), s.getAuthNote(Notes.UTILISATEUR));
      Notes.effacer(s);
      if (u == null || !u.isEnabled()) {
        ctx.challenge(formulaire(ctx, null, "Ce compte n'est pas actif : adressez-vous à l'administrateur."));
        return;
      }
      ctx.setUser(u);
      ctx.success();
      return;
    }
    ctx.challenge(attente(ctx, info));
  }

  private Response formulaire(AuthenticationFlowContext ctx, String courriel, String erreur) {
    LoginFormsProvider form = ctx.form();
    if (courriel != null) form.setAttribute("siriCourriel", courriel);
    if (erreur != null) form.setAttribute("siriErreur", erreur);
    return form.createForm(FORMULAIRE);
  }

  private Response attente(AuthenticationFlowContext ctx, String info) {
    AuthenticationSessionModel s = ctx.getAuthenticationSession();
    LoginFormsProvider form = ctx.form();
    form.setAttribute("siriCourriel", s.getAuthNote(Notes.COURRIEL));
    form.setAttribute("siriCreation", creerSiInconnu(ctx.getAuthenticatorConfig()));
    form.setAttribute("siriMinutes", Notes.DUREE_S / 60);
    if (info != null) form.setAttribute("siriInfo", info);
    return form.createForm(ATTENTE);
  }

  static boolean creerSiInconnu(AuthenticatorConfigModel config) {
    return config != null && config.getConfig() != null && "true".equals(config.getConfig().get(LienMagiqueFactory.CREER));
  }

  @Override
  public boolean requiresUser() {
    return false;
  }

  @Override
  public boolean configuredFor(KeycloakSession session, RealmModel realm, UserModel user) {
    return true;
  }

  @Override
  public void setRequiredActions(KeycloakSession session, RealmModel realm, UserModel user) {}

  @Override
  public void close() {}
}
