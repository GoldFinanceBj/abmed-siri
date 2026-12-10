<#import "template.ftl" as layout>
<#-- Connexion par lien magique (SIRI) : attente de la confirmation. La page se
     soumet toute seule toutes les 4 secondes ; dès que le lien est confirmé
     (sur cet appareil ou un autre), la connexion se poursuit ici. -->
<@layout.registrationLayout displayMessage=false; section>
    <#if section = "header">
        Ouvrez le lien reçu par courriel
    <#elseif section = "form">
        <div id="siri-attente" class="siri-attente" aria-live="polite">
            <p class="siri-statut"><span class="siri-pouls" aria-hidden="true"></span>En attente de votre confirmation…</p>
            <#if siriCreation>
                <p>Un lien de connexion vient d'être envoyé à <b>${siriCourriel!''}</b>.</p>
            <#else>
                <p>Si un compte SIRI est ouvert à l'adresse <b>${siriCourriel!''}</b>, un lien de connexion vient d'y être envoyé.</p>
            </#if>
            <p>Ouvrez-le, sur cet appareil ou sur votre téléphone, puis cliquez sur « Confirmer ma connexion » : cette page continuera d'elle-même.
               Le lien vaut ${siriMinutes} minutes.</p>
            <#if siriInfo??><p class="siri-statut">${siriInfo}</p></#if>
            <p class="siri-note">Rien reçu ? Regardez dans les courriers indésirables, vérifiez l'adresse, ou demandez un nouveau lien.</p>
        </div>
        <form id="siri-verifier" class="${properties.kcFormClass!}" action="${url.loginAction}" method="post">
            <input type="hidden" name="attente" value="1"/>
            <div class="${properties.kcFormGroupClass!}">
                <div class="${properties.kcFormActionGroupClass!}">
                    <button class="${properties.kcButtonClass!} ${properties.kcButtonPrimaryClass!} ${properties.kcButtonBlockClass!}"
                            type="submit" id="siri-continuer">J'ai confirmé, continuer</button>
                </div>
            </div>
        </form>
        <form class="${properties.kcFormClass!}" action="${url.loginAction}" method="post">
            <div class="${properties.kcFormGroupClass!}">
                <div class="${properties.kcFormActionGroupClass!}">
                    <button class="${properties.kcButtonClass!} ${properties.kcButtonSecondaryClass!}" type="submit" name="renvoyer" value="1" id="siri-renvoyer">Renvoyer le lien</button>
                    <button class="${properties.kcButtonClass!} ${properties.kcButtonSecondaryClass!}" type="submit" name="recommencer" value="1" id="siri-recommencer">Changer d'adresse</button>
                </div>
            </div>
        </form>
        <script>
            setTimeout(function () { document.getElementById("siri-verifier").submit(); }, 4000);
        </script>
    </#if>
</@layout.registrationLayout>
