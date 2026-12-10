<#import "template.ftl" as layout>
<#-- Connexion par lien magique (SIRI) : saisie de l'adresse. -->
<@layout.registrationLayout displayMessage=false; section>
    <#if section = "header">
        Recevoir un lien de connexion
    <#elseif section = "form">
        <form id="siri-lien" class="${properties.kcFormClass!}" action="${url.loginAction}" method="post"
              onsubmit="this.envoyer.disabled = true; return true;">
            <p>Saisissez votre adresse électronique : nous vous envoyons un lien qui vous connecte, sans mot de passe.</p>
            <div class="${properties.kcFormGroupClass!}">
                <div class="${properties.kcFormGroupLabelClass!}">
                    <label for="courriel" class="${properties.kcFormLabelClass!}">
                        <span class="${properties.kcFormLabelTextClass!}">Adresse électronique</span>
                    </label>
                </div>
                <span class="${properties.kcInputClass!} <#if siriErreur??>${properties.kcError!}</#if>">
                    <input id="courriel" name="courriel" type="email" value="${siriCourriel!''}" autocomplete="email"
                           inputmode="email" autofocus required aria-invalid="<#if siriErreur??>true</#if>"
                           <#if siriErreur??>aria-describedby="courriel-erreur"</#if>/>
                </span>
                <#if siriErreur??>
                    <div class="${properties.kcFormHelperTextClass!}" aria-live="polite">
                        <div class="${properties.kcInputHelperTextClass!}">
                            <div class="${properties.kcInputHelperTextItemClass!} ${properties.kcError!}" id="courriel-erreur">
                                <span class="${properties.kcInputErrorMessageClass!}">${siriErreur}</span>
                            </div>
                        </div>
                    </div>
                </#if>
            </div>
            <div class="${properties.kcFormGroupClass!}">
                <div class="${properties.kcFormActionGroupClass!}">
                    <button class="${properties.kcButtonClass!} ${properties.kcButtonPrimaryClass!} ${properties.kcButtonBlockClass!}"
                            type="submit" name="envoyer" id="siri-envoyer">Recevoir mon lien</button>
                </div>
            </div>
            <p class="siri-note">Le lien vaut quelques minutes et ne sert qu'une fois. Vous pouvez l'ouvrir sur votre téléphone : la connexion se fera sur cet appareil-ci.</p>
        </form>
    </#if>
</@layout.registrationLayout>
