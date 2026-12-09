package siri.keycloak.lienmagique;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HexFormat;
import java.util.regex.Pattern;

/** Jetons des liens : 256 bits aléatoires ; seule leur empreinte est gardée dans la session. */
final class Jetons {
  private static final SecureRandom ALEA = new SecureRandom();
  private static final Pattern FORME = Pattern.compile("^[A-Za-z0-9_-]{43}$");

  private Jetons() {}

  static String nouveau() {
    byte[] octets = new byte[32];
    ALEA.nextBytes(octets);
    return Base64.getUrlEncoder().withoutPadding().encodeToString(octets);
  }

  static boolean bienForme(String jeton) {
    return jeton != null && FORME.matcher(jeton).matches();
  }

  static String empreinte(String jeton) {
    try {
      MessageDigest md = MessageDigest.getInstance("SHA-256");
      return HexFormat.of().formatHex(md.digest(jeton.getBytes(StandardCharsets.UTF_8)));
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException(e);
    }
  }

  /** Comparaison en temps constant. */
  static boolean egales(String a, String b) {
    if (a == null || b == null) return false;
    return MessageDigest.isEqual(a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8));
  }

  static String echapper(String t) {
    if (t == null) return "";
    return t.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&#39;");
  }
}
