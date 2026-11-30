/**
 * Fixed configuration-error page (Requirement 4.2).
 *
 * Plain DOM, no Angular, no network, no configuration values and no error details. The
 * text is static English and does not use translation keys, because this page appears when
 * Runtime_Config (which names the enabled locales and the default locale) could not be
 * loaded, so the i18n infrastructure does not exist yet and cannot be initialised.
 *
 * i18n-literals check: that check only scans component templates and component classes
 * (tools/scripts/i18n/literal-strings.mjs). This file declares no Angular component, so it
 * needs no allowlist entry. A test in literal-strings.test.mjs pins that, so the exemption cannot
 * silently change.
 */
const PAGE_TITLE = "PantryLoop is unavailable";
const HEADING = "PantryLoop cannot start";
const MESSAGE =
  "The application is not configured correctly. Try again in a moment. If the problem continues, contact your administrator.";
const RETRY_LABEL = "Try again";

export interface ConfigErrorPageOptions {
  readonly reload?: () => void;
}

/** Replaces the document body with the error page. */
export function renderConfigErrorPage(
  doc: Document,
  options: ConfigErrorPageOptions = {},
): void {
  const reload = options.reload ?? (() => doc.defaultView?.location.reload());

  doc.documentElement.lang = "en";
  doc.title = PAGE_TITLE;

  const main = doc.createElement("main");
  main.style.fontFamily = "system-ui, sans-serif";
  main.style.maxWidth = "36rem";
  main.style.margin = "4rem auto";
  main.style.padding = "0 1rem";

  const h1 = doc.createElement("h1");
  h1.textContent = HEADING;
  h1.tabIndex = -1;

  const message = doc.createElement("p");
  message.setAttribute("role", "alert");
  message.textContent = MESSAGE;

  const retry = doc.createElement("a");
  retry.href = ".";
  retry.textContent = RETRY_LABEL;
  retry.addEventListener("click", (event) => {
    event.preventDefault();
    reload();
  });

  main.append(h1, message, retry);
  doc.body.replaceChildren(main);
  h1.focus();
}
