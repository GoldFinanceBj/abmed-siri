<#import "field.ftl" as field>
<#import "footer.ftl" as loginFooter>
<#--
  Mise en page SIRI des pages de connexion. Reprend les sections et les scripts
  de keycloak.v2 (mêmes gabarits de page), dans la carte de la page de
  connexion de SIRI : sceau, nom de l'instance, surtitre, titre en serif.
-->
<#macro username>
  <#assign label>
    <#if !realm.loginWithEmailAllowed>${msg("username")}<#elseif !realm.registrationEmailAsUsername>${msg("usernameOrEmail")}<#else>${msg("email")}</#if>
  </#assign>
  <@field.group name="username" label=label>
    <div class="${properties.kcInputGroup}">
      <div class="${properties.kcInputGroupItemClass} ${properties.kcFill}">
        <span class="${properties.kcInputClass} ${properties.kcFormReadOnlyClass}">
          <input id="kc-attempted-username" value="${auth.attemptedUsername}" readonly>
        </span>
      </div>
      <div class="${properties.kcInputGroupItemClass}">
        <button id="reset-login" class="${properties.kcFormPasswordVisibilityButtonClass} kc-login-tooltip" type="button"
              aria-label="${msg('restartLoginTooltip')}" onclick="location.href='${url.loginRestartFlowUrl}'">
            <i class="fa-sync-alt fas" aria-hidden="true"></i>
            <span class="kc-tooltip-text">${msg("restartLoginTooltip")}</span>
        </button>
      </div>
    </div>
  </@field.group>
</#macro>

<#macro registrationLayout bodyClass="" displayInfo=false displayMessage=true displayRequiredFields=false>
<#-- « SIRI ABMed — agents » : l'agence entre « SIRI » et le tiret. -->
<#assign siriNom = (realm.displayName!realm.name)?remove_beginning("SIRI ")>
<#assign siriAgence = siriNom?contains(" — ")?then(siriNom?keep_before(" — "), siriNom)>
<#assign siriEspace = realm.name?ends_with("usagers")?then("Espace usagers", "Espace agents")>
<!DOCTYPE html>
<html class="siri-html" lang="${lang}"<#if realm.internationalizationEnabled> dir="${(locale.rtl)?then('rtl','ltr')}"</#if>>

<head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
    <meta name="color-scheme" content="light">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex, nofollow">
    <title>${msg("loginTitle",(realm.displayName!''))}</title>
    <link rel="icon" href="${url.resourcesPath}/img/favicon.svg" type="image/svg+xml" />
    <#if properties.stylesCommon?has_content>
        <#list properties.stylesCommon?split(' ') as style>
            <link href="${url.resourcesCommonPath}/${style}" rel="stylesheet" />
        </#list>
    </#if>
    <#if properties.styles?has_content>
        <#list properties.styles?split(' ') as style>
            <link href="${url.resourcesPath}/${style}" rel="stylesheet" />
        </#list>
    </#if>
    <script type="importmap">
        {
            "imports": {
                "rfc4648": "${url.resourcesCommonPath}/vendor/rfc4648/rfc4648.js"
            }
        }
    </script>
    <#if properties.scripts?has_content>
        <#list properties.scripts?split(' ') as script>
            <script src="${url.resourcesPath}/${script}" type="text/javascript"></script>
        </#list>
    </#if>
    <#if scripts??>
        <#list scripts as script>
            <script src="${script}" type="text/javascript"></script>
        </#list>
    </#if>
    <script type="module" src="${url.resourcesPath}/js/passwordVisibility.js"></script>
    <script type="module">
        import { startSessionPolling } from "${url.resourcesPath}/js/authChecker.js";

        startSessionPolling(
            "${url.ssoLoginInOtherTabsUrl?no_esc}"
        );
    </script>
    <script type="module">
        document.addEventListener("click", (event) => {
            const link = event.target.closest("a[data-once-link]");

            if (!link) {
                return;
            }

            if (link.getAttribute("aria-disabled") === "true") {
                event.preventDefault();
                return;
            }

            const { disabledClass } = link.dataset;

            if (disabledClass) {
                link.classList.add(...disabledClass.trim().split(/\s+/));
            }

            link.setAttribute("role", "link");
            link.setAttribute("aria-disabled", "true");
        });
    </script>
    <#if authenticationSession??>
        <script type="module">
            import { checkAuthSession } from "${url.resourcesPath}/js/authChecker.js";

            checkAuthSession(
                "${authenticationSession.authSessionIdHash}"
            );
        </script>
    </#if>
</head>

<body id="keycloak-bg" class="siri ${bodyClass}" data-page-id="login-${pageId}">
<main class="siri-page">
  <div class="siri-carte">
    <div class="siri-marque">
      <span class="siri-sceau" aria-hidden="true">S</span>
      <span class="siri-lb"><b>SIRI</b><small>${siriAgence}</small></span>
    </div>

    <header class="siri-entete">
      <p class="siri-kicker">${siriEspace}</p>
      <h1 class="siri-titre" id="kc-page-title"><#nested "header"></h1>
      <#if realm.internationalizationEnabled && locale.supported?size gt 1>
        <div class="siri-langue">
          <select aria-label="${msg("languages")}" id="login-select-toggle" onchange="if (this.value) window.location.href=this.value">
            <#list locale.supported?sort_by("label") as l>
              <option value="${l.url}" ${(l.languageTag == locale.currentLanguageTag)?then('selected','')}>${l.label}</option>
            </#list>
          </select>
        </div>
      </#if>
    </header>

    <div class="siri-corps">
      <#if !(auth?has_content && auth.showUsername() && !auth.showResetCredentials())>
          <#if displayRequiredFields>
              <p class="siri-requis"><span class="${properties.kcInputRequiredClass!}">*</span> ${msg("requiredFields")}</p>
          </#if>
      <#else>
          <#if displayRequiredFields>
              <p class="siri-requis"><span class="${properties.kcInputRequiredClass!}">*</span> ${msg("requiredFields")}</p>
          </#if>
          <div class="${properties.kcFormClass} siri-identite">
            <#nested "show-username">
            <@username />
          </div>
      </#if>

      <#-- Les actions demandées par l'application ne voient pas l'avertissement « action requise ». -->
      <#if displayMessage && message?has_content && (message.type != 'warning' || !isAppInitiatedAction??)>
          <div class="${properties.kcAlertClass!} pf-m-${(message.type = 'error')?then('danger', message.type)} siri-message" role="<#if message.type = 'error'>alert<#else>status</#if>">
              <span class="${properties.kcAlertTitleClass!} kc-feedback-text">${kcSanitize(message.summary)?no_esc}</span>
          </div>
      </#if>

      <#nested "form">

      <#if auth?has_content && auth.showTryAnotherWayLink()>
        <form id="kc-select-try-another-way-form" action="${url.loginAction}" method="post" novalidate="novalidate">
            <input type="hidden" name="tryAnotherWay" value="on"/>
            <a id="try-another-way" href="javascript:document.forms['kc-select-try-another-way-form'].requestSubmit()"
                class="${properties.kcButtonSecondaryClass} ${properties.kcButtonBlockClass} ${properties.kcMarginTopClass}">
                  ${kcSanitize(msg("doTryAnotherWay"))?no_esc}
            </a>
        </form>
      </#if>

      <#nested "socialProviders">

      <#if displayInfo>
          <div id="kc-info" class="siri-info">
              <div id="kc-info-wrapper">
                  <#nested "info">
              </div>
          </div>
      </#if>
      <@loginFooter.content/>
    </div>
  </div>
  <p class="siri-mention">Système d'information de régulation intégré · ${siriAgence}</p>
</main>
</body>
</html>
</#macro>
