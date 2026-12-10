<#import "template.ftl" as layout>
<#import "user-profile-commons.ftl" as userProfileCommons>
<#--
  Profil demandé à la première connexion (usagers : prénom et nom).
  Keycloak valide le profil vide dès le premier affichage : ces messages sont
  masqués tant que la personne n'a rien envoyé, et reviennent si l'envoi échoue.
-->
<@layout.registrationLayout displayMessage=messagesPerField.exists('global'); section>
    <#if section = "header">
        Complétez votre profil
    <#elseif section = "form">
        <p class="siri-intro">Votre adresse est vérifiée. Indiquez votre prénom et votre nom : ils figureront sur vos dossiers et vos échanges avec l'agence.</p>
        <form id="kc-update-profile-form" class="${properties.kcFormClass!}" action="${url.loginAction}" method="post">

            <@userProfileCommons.userProfileFormFields/>

            <div class="${properties.kcFormGroupClass!}">
                <div id="kc-form-buttons" class="${properties.kcFormActionGroupClass!}">
                    <#if isAppInitiatedAction??>
                        <button class="${properties.kcButtonClass!} ${properties.kcButtonPrimaryClass!}" type="submit">Enregistrer</button>
                        <button class="${properties.kcButtonClass!} ${properties.kcButtonSecondaryClass!}" type="submit" name="cancel-aia" value="true" formnovalidate>${msg("doCancel")}</button>
                    <#else>
                        <button class="${properties.kcButtonClass!} ${properties.kcButtonPrimaryClass!} ${properties.kcButtonBlockClass!}" type="submit">Enregistrer et continuer</button>
                    </#if>
                </div>
            </div>
        </form>
        <script>
            (function () {
                var cle = "siri-profil-envoye", envoye;
                try { envoye = sessionStorage.getItem(cle) === "1"; sessionStorage.removeItem(cle); } catch (e) { envoye = true; }
                if (!envoye) document.body.classList.add("siri-premier-affichage");
                document.getElementById("kc-update-profile-form").addEventListener("submit", function () {
                    try { sessionStorage.setItem(cle, "1"); } catch (e) {}
                });
            })();
        </script>
    </#if>
</@layout.registrationLayout>
