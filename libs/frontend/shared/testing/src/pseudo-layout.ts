/**
 * Layout checks for components rendered under the pseudo-locale (PL-001 Requirement 13.9).
 *
 * The pseudo-locale itself lives in `core/i18n`; this helper does not import it, so the
 * caller renders the component with pseudo-localized text and passes the container here.
 *
 * Limits: jsdom performs no layout, so every `scrollWidth`, `clientWidth` and bounding box
 * is 0 there. The checks below therefore have two parts:
 * - measured checks (`scrollWidth > clientWidth`, overlapping sibling boxes) that report real
 *   violations in a browser-like environment (Vitest browser mode, Playwright) and report
 *   nothing in jsdom, which `hasLayout` makes explicit;
 * - style checks that work in jsdom: an element that hides overflow and also forbids
 *   wrapping or fixes its size will clip longer text, so it is reported as a risk.
 */

export type LayoutViolationKind =
  "clipped-horizontal" | "clipped-vertical" | "overlap" | "truncation-risk";

export interface LayoutViolation {
  readonly kind: LayoutViolationKind;
  /** Short CSS-like path to the element, for the failure message. */
  readonly path: string;
  readonly detail: string;
}

export interface LayoutCheckOptions {
  /** Pixel tolerance for sub-pixel rounding. Defaults to 1. */
  readonly tolerance?: number;
  /** Skip elements matching this selector (for example decorative icons). */
  readonly ignoreSelector?: string;
}

const CLIPPING_OVERFLOW = new Set(["hidden", "clip"]);

function describe(el: Element): string {
  const parts: string[] = [];
  let node: Element | null = el;
  while (node !== null && parts.length < 4) {
    const id = node.id ? `#${node.id}` : "";
    const cls =
      typeof node.className === "string" && node.className.trim() !== ""
        ? `.${node.className.trim().split(/\s+/).join(".")}`
        : "";
    parts.unshift(`${node.tagName.toLowerCase()}${id}${cls}`);
    node = node.parentElement;
  }
  return parts.join(" > ");
}

function elementsOf(root: Element, options: LayoutCheckOptions): Element[] {
  const all = [root, ...Array.from(root.querySelectorAll("*"))];
  const ignore = options.ignoreSelector;
  return ignore === undefined
    ? all
    : all.filter((el) => !el.matches(ignore) && el.closest(ignore) === null);
}

/** True when the environment computes layout (a real browser), false in jsdom. */
export function hasLayout(root: Element): boolean {
  return elementsOf(root, {}).some(
    (el) =>
      el.scrollWidth > 0 ||
      el.clientWidth > 0 ||
      el.getBoundingClientRect().width > 0,
  );
}

/** Elements whose content is wider or taller than their box while they hide overflow. */
export function findClipping(
  root: Element,
  options: LayoutCheckOptions = {},
): LayoutViolation[] {
  const tolerance = options.tolerance ?? 1;
  const out: LayoutViolation[] = [];
  for (const el of elementsOf(root, options)) {
    const style = getComputedStyle(el);
    const clipsX = CLIPPING_OVERFLOW.has(style.overflowX || style.overflow);
    const clipsY = CLIPPING_OVERFLOW.has(style.overflowY || style.overflow);
    if (clipsX && el.scrollWidth > el.clientWidth + tolerance) {
      out.push({
        kind: "clipped-horizontal",
        path: describe(el),
        detail: `scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth}`,
      });
    }
    if (clipsY && el.scrollHeight > el.clientHeight + tolerance) {
      out.push({
        kind: "clipped-vertical",
        path: describe(el),
        detail: `scrollHeight ${el.scrollHeight} > clientHeight ${el.clientHeight}`,
      });
    }
  }
  return out;
}

/**
 * Elements with text that hide overflow and either forbid wrapping or have a fixed
 * width/height. Longer text cannot fit them, whether or not the environment measures layout.
 */
export function findTruncationRisks(
  root: Element,
  options: LayoutCheckOptions = {},
): LayoutViolation[] {
  const out: LayoutViolation[] = [];
  for (const el of elementsOf(root, options)) {
    const ownText = Array.from(el.childNodes).some(
      (n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== "",
    );
    if (!ownText) continue;
    const style = getComputedStyle(el);
    const clips =
      CLIPPING_OVERFLOW.has(style.overflowX || style.overflow) ||
      CLIPPING_OVERFLOW.has(style.overflowY || style.overflow);
    if (!clips) continue;
    const reasons: string[] = [];
    if (style.whiteSpace === "nowrap") reasons.push("white-space: nowrap");
    if (style.textOverflow === "ellipsis")
      reasons.push("text-overflow: ellipsis");
    if (/^\d/.test(style.height) && style.height !== "0px")
      reasons.push(`height: ${style.height}`);
    if (/^\d/.test(style.maxHeight) && style.maxHeight !== "0px")
      reasons.push(`max-height: ${style.maxHeight}`);
    if (reasons.length > 0) {
      out.push({
        kind: "truncation-risk",
        path: describe(el),
        detail: reasons.join(", "),
      });
    }
  }
  return out;
}

function intersects(a: DOMRect, b: DOMRect, tolerance: number): boolean {
  return (
    a.width > 0 &&
    a.height > 0 &&
    b.width > 0 &&
    b.height > 0 &&
    a.left + tolerance < b.right &&
    b.left + tolerance < a.right &&
    a.top + tolerance < b.bottom &&
    b.top + tolerance < a.bottom
  );
}

/** Sibling elements in normal flow whose boxes intersect. Absolute and fixed boxes are skipped. */
export function findOverlaps(
  root: Element,
  options: LayoutCheckOptions = {},
): LayoutViolation[] {
  const tolerance = options.tolerance ?? 1;
  const out: LayoutViolation[] = [];
  const considered = elementsOf(root, options);
  for (const parent of considered) {
    const children = Array.from(parent.children).filter((child) => {
      const position = getComputedStyle(child).position;
      return (
        position !== "absolute" &&
        position !== "fixed" &&
        considered.includes(child)
      );
    });
    for (let i = 0; i < children.length; i++) {
      for (let j = i + 1; j < children.length; j++) {
        const a = children[i] as Element;
        const b = children[j] as Element;
        if (
          intersects(
            a.getBoundingClientRect(),
            b.getBoundingClientRect(),
            tolerance,
          )
        ) {
          out.push({
            kind: "overlap",
            path: `${describe(a)}  <->  ${describe(b)}`,
            detail: "sibling boxes intersect",
          });
        }
      }
    }
  }
  return out;
}

/** All violations: measured clipping and overlap, plus style-based truncation risks. */
export function findLayoutViolations(
  root: Element,
  options: LayoutCheckOptions = {},
): LayoutViolation[] {
  return [
    ...findClipping(root, options),
    ...findOverlaps(root, options),
    ...findTruncationRisks(root, options),
  ];
}

/** Throws one error that lists every violation. */
export function assertNoClippingOrOverlap(
  root: Element,
  options: LayoutCheckOptions = {},
): void {
  const violations = findLayoutViolations(root, options);
  if (violations.length > 0) {
    throw new Error(
      `Layout violations under the pseudo-locale:\n${violations
        .map((v) => `- ${v.kind}: ${v.path} (${v.detail})`)
        .join("\n")}`,
    );
  }
}

export interface PseudoRenderOptions extends LayoutCheckOptions {
  /** Width of the host box in pixels. Defaults to 320, the narrowest supported viewport. */
  readonly width?: number;
  /** `lang` set on the host while rendering. Defaults to `en-XA`. */
  readonly lang?: string;
}

export interface PseudoRenderResult {
  readonly host: HTMLElement;
  /** Whether the environment measures layout. False in jsdom, where only style checks run. */
  readonly measured: boolean;
  readonly violations: readonly LayoutViolation[];
  /** Removes the host from the document. */
  readonly dispose: () => void;
}

/**
 * Mounts a component into a fixed-width host, runs the layout checks and returns the result.
 * `mount` renders the component (for example `TestBed.createComponent`) into `host` and may
 * return a promise, such as `fixture.whenStable()`. The caller supplies the pseudo-locale
 * wiring (`provideI18n({ production: false, pseudoLocale: true })`, `setActiveLang("en-XA")`).
 */
export async function renderUnderPseudoLocale(
  mount: (host: HTMLElement) => void | Promise<void>,
  options: PseudoRenderOptions = {},
): Promise<PseudoRenderResult> {
  const host = document.createElement("div");
  host.lang = options.lang ?? "en-XA";
  host.style.width = `${options.width ?? 320}px`;
  document.body.appendChild(host);
  await mount(host);
  return {
    host,
    measured: hasLayout(host),
    violations: findLayoutViolations(host, options),
    dispose: () => host.remove(),
  };
}

/** Asserts that the component has no violations under the pseudo-locale, then cleans up. */
export async function expectNoClippingUnderPseudoLocale(
  mount: (host: HTMLElement) => void | Promise<void>,
  options: PseudoRenderOptions = {},
): Promise<PseudoRenderResult> {
  const result = await renderUnderPseudoLocale(mount, options);
  try {
    assertNoClippingOrOverlap(result.host, options);
  } finally {
    result.dispose();
  }
  return result;
}
