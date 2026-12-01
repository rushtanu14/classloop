import { expect, type Page } from "@playwright/test";

type FocusStop = {
  label: string;
  tag: string;
  role: string | null;
  top: number;
  left: number;
  width: number;
  height: number;
  visibleFocus: boolean;
};

type ContrastIssue = {
  selector: string;
  text: string;
  ratio: number;
  threshold: number;
};

type LayoutIssue = {
  selector: string;
  issue: string;
};

export async function expectNoUnnamedInteractive(page: Page, rootSelector: string) {
  const failures = await page.evaluate((selector) => {
    const root = document.querySelector(selector);
    if (!root) return ["Missing root selector: " + selector];

    const isVisible = (element: Element) => {
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };

    const textFromLabelledBy = (element: Element) =>
      (element.getAttribute("aria-labelledby") || "")
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");

    const accessibleName = (element: Element) => {
      const input = element as HTMLInputElement;
      const labels = input.labels ? Array.from(input.labels).map((label) => label.textContent ?? "").join(" ") : "";
      return [
        element.getAttribute("aria-label"),
        textFromLabelledBy(element),
        labels,
        element.getAttribute("title"),
        input.placeholder,
        element.textContent,
      ]
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
    };

    return Array.from(
      root.querySelectorAll(
        'button, a[href], input:not([type="hidden"]), textarea, select, [role="button"], [role="tab"], [role="menuitem"]',
      ),
    )
      .filter((element) => isVisible(element) && !element.closest('[aria-hidden="true"]'))
      .filter((element) => accessibleName(element).length === 0)
      .map((element) => element.outerHTML.slice(0, 160));
  }, rootSelector);

  expect(failures).toEqual([]);
}

export async function expectKeyboardFocusOrder(page: Page, expectedLabels: RegExp[]) {
  await page.evaluate(() => {
    document.body.setAttribute("tabindex", "-1");
    document.body.focus();
  });

  const stops: FocusStop[] = [];
  for (let index = 0; index < expectedLabels.length; index += 1) {
    await recordRestingFocusStyles(page);
    await page.keyboard.press("Tab");
    stops.push(await activeFocusStop(page));
  }

  stops.forEach((stop, index) => {
    expect.soft(stop.width, "focus stop " + (index + 1) + " should be visible").toBeGreaterThan(0);
    expect.soft(stop.height, "focus stop " + (index + 1) + " should be visible").toBeGreaterThan(0);
    expect.soft(stop.visibleFocus, (stop.label || stop.tag) + " should show a visible focus indicator").toBe(true);
    expect.soft(stop.label, "focus stop " + (index + 1)).toMatch(expectedLabels[index]);
    if (index > 0) {
      expect.soft(stop.top, "focus stop " + (index + 1) + " should not jump backward visually").toBeGreaterThanOrEqual(stops[index - 1].top - 24);
    }
  });

  expect(stops.map((stop) => stop.label)).toHaveLength(expectedLabels.length);
  return stops;
}

type RingStyle = { outline: string; boxShadow: string };

// Snapshot outline and box-shadow of every focusable control and its two nearest ancestors before focus moves,
// so the focused state is compared with the resting state instead of accepting any resting shadow.
async function recordRestingFocusStyles(page: Page) {
  await page.evaluate(() => {
    const resting = new Map<Element, RingStyle>();
    for (const element of Array.from(document.querySelectorAll("a[href], button, input, select, textarea, summary, [tabindex]"))) {
      if (element === document.activeElement) continue;
      for (let current: Element | null = element, depth = 0; current && depth < 3; current = current.parentElement, depth += 1) {
        if (resting.has(current)) continue;
        const style = window.getComputedStyle(current);
        resting.set(current, { outline: style.outlineStyle + " " + style.outlineWidth, boxShadow: style.boxShadow });
      }
    }
    (window as unknown as { __restingFocusStyles: Map<Element, RingStyle> }).__restingFocusStyles = resting;
  });
}

async function activeFocusStop(page: Page): Promise<FocusStop> {
  return page.evaluate(() => {
    const resting = (window as unknown as { __restingFocusStyles?: Map<Element, RingStyle> }).__restingFocusStyles;
    const element = document.activeElement as HTMLElement | null;
    if (!element) {
      return { label: "", tag: "none", role: null, top: 0, left: 0, width: 0, height: 0, visibleFocus: false };
    }

    const textFromLabelledBy = (target: Element) =>
      (target.getAttribute("aria-labelledby") || "")
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
    const input = element as HTMLInputElement;
    const labels = input.labels ? Array.from(input.labels).map((label) => label.textContent ?? "").join(" ") : "";
    const label = [
      element.getAttribute("aria-label"),
      textFromLabelledBy(element),
      labels,
      element.getAttribute("title"),
      input.placeholder,
      element.textContent,
    ]
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    const rect = element.getBoundingClientRect();
    // Visible focus: the control or a wrapper up to two levels up gains a >= 2px outline it did not have at rest,
    // or the control's own box-shadow changes on focus. A shadow that is already there at rest does not count.
    let visibleFocus = false;
    for (let current: Element | null = element, depth = 0; current && depth < 3; current = current.parentElement, depth += 1) {
      const style = window.getComputedStyle(current);
      const outline = style.outlineStyle + " " + style.outlineWidth;
      const before = resting?.get(current);
      const hasOutline = style.outlineStyle !== "none" && (Number.parseFloat(style.outlineWidth) || 0) >= 2;
      if (hasOutline && outline !== before?.outline) visibleFocus = true;
      if (depth === 0 && before && style.boxShadow !== before.boxShadow && style.boxShadow !== "none") visibleFocus = true;
    }

    return {
      label,
      tag: element.tagName.toLowerCase(),
      role: element.getAttribute("role"),
      top: Math.round(rect.top),
      left: Math.round(rect.left),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      visibleFocus,
    };
  });
}

// Fails when a selector measures no visible text (unless listed in `optional`) or when a colour cannot be parsed,
// so a renamed class or an unsupported colour format cannot make the check pass with nothing measured.
export async function expectContrast(page: Page, selectors: string[], { optional = [] }: { optional?: string[] } = {}) {
  const issues = await page.evaluate(({ targetSelectors, optionalSelectors }) => {
    const parseColor = (value: string) => {
      const rgb = value.match(/^rgba?\(([^)]+)\)$/);
      if (rgb) {
        const [r, g, b, a = "1"] = rgb[1].split(/[\s,/]+/).filter(Boolean);
        return { r: Number(r), g: Number(g), b: Number(b), a: Number(a) };
      }
      // color-mix() and other modern colours compute to color(srgb r g b / a) with 0-1 channels.
      const srgb = value.match(/^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.e-]+))?\)$/);
      if (srgb) {
        return { r: Number(srgb[1]) * 255, g: Number(srgb[2]) * 255, b: Number(srgb[3]) * 255, a: srgb[4] === undefined ? 1 : Number(srgb[4]) };
      }
      return null;
    };
    const unparsed: string[] = [];
    const blend = (top: { r: number; g: number; b: number; a: number }, bottom: { r: number; g: number; b: number; a: number }) => {
      const alpha = top.a + bottom.a * (1 - top.a);
      return {
        r: Math.round((top.r * top.a + bottom.r * bottom.a * (1 - top.a)) / alpha),
        g: Math.round((top.g * top.a + bottom.g * bottom.a * (1 - top.a)) / alpha),
        b: Math.round((top.b * top.a + bottom.b * bottom.a * (1 - top.a)) / alpha),
        a: alpha,
      };
    };
    const channel = (value: number) => {
      const scaled = value / 255;
      return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (color: { r: number; g: number; b: number }) =>
      0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
    const contrast = (a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }) => {
      const light = Math.max(luminance(a), luminance(b));
      const dark = Math.min(luminance(a), luminance(b));
      return (light + 0.05) / (dark + 0.05);
    };
    // Possible backgrounds behind the text: the blended background colours, or, when the nearest painted layer is a
    // gradient with only opaque stops (gradient buttons), each of its stops with the translucent layers above it.
    const effectiveBackgrounds = (element: Element) => {
      const colors: Array<{ r: number; g: number; b: number; a: number }> = [];
      let base = [{ r: 255, g: 255, b: 255, a: 1 }];
      for (let current: Element | null = element; current; current = current.parentElement) {
        const style = window.getComputedStyle(current);
        const stops = style.backgroundImage.includes("gradient(")
          ? (style.backgroundImage.match(/rgba?\([^)]*\)|color\([^)]*\)/g) ?? []).map(parseColor)
          : [];
        if (stops.length && stops.every((stop) => stop && stop.a === 1)) {
          base = stops as typeof base;
          break;
        }
        const parsed = parseColor(style.backgroundColor);
        if (!parsed) unparsed.push(style.backgroundColor);
        else if (parsed.a > 0) colors.unshift(parsed);
        if (parsed?.a === 1) break;
      }
      return base.map((stop) => colors.reduce((background, color) => blend(color, background), stop));
    };
    const isVisible = (element: Element) => {
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };

    const failures: ContrastIssue[] = [];
    for (const selector of targetSelectors) {
      let measured = 0;
      for (const element of Array.from(document.querySelectorAll(selector))) {
        if (!isVisible(element)) continue;
        const text = (element.textContent || "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        const style = window.getComputedStyle(element);
        const foreground = parseColor(style.color);
        unparsed.length = 0;
        const backgrounds = effectiveBackgrounds(element);
        if (!foreground || unparsed.length) {
          failures.push({ selector, text: "unparsed colour: " + [foreground ? "" : style.color, ...unparsed].join(" ").trim(), ratio: 0, threshold: 0 });
          continue;
        }
        measured += 1;
        const ratio = Math.min(
          ...backgrounds.map((background) => contrast(foreground.a < 1 ? blend(foreground, background) : foreground, background)),
        );
        const fontSize = Number.parseFloat(style.fontSize) || 16;
        const numericWeight = Number.parseInt(style.fontWeight, 10);
        const fontWeight = Number.isNaN(numericWeight) ? (style.fontWeight === "bold" ? 700 : 400) : numericWeight;
        const largeText = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
        const threshold = largeText ? 3 : 4.5;
        if (ratio + 0.01 < threshold) {
          failures.push({ selector, text: text.slice(0, 80), ratio: Number(ratio.toFixed(2)), threshold });
        }
      }
      if (measured === 0 && !optionalSelectors.includes(selector)) {
        failures.push({ selector, text: "no visible text matched", ratio: 0, threshold: 0 });
      }
    }
    return failures;
  }, { targetSelectors: selectors, optionalSelectors: optional });

  expect(issues).toEqual([]);
}

export async function expectReadableMobileLayout(page: Page, rootSelector: string) {
  const issues = await page.evaluate((selector) => {
    const root = document.querySelector(selector);
    if (!root) return [{ selector, issue: "missing root" }];
    const failures: LayoutIssue[] = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 4) {
      failures.push({ selector: "document", issue: "horizontal overflow: " + document.documentElement.scrollWidth + "px > " + window.innerWidth + "px" });
    }

    const watched = Array.from(
      root.querySelectorAll('h1, h2, p, .landing-primary, .landing-secondary, .landing-platform-list button, .landing-mobile-card, .mobile-step, .landing-feature-matrix article, .landing-doc-section, .landing-screenshot-card, .landing-workflow-strip article, .demo-choice-card'),
    );
    for (const element of watched) {
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      if (rect.width === 0 || rect.height === 0 || style.display === "none" || style.visibility === "hidden") continue;
      const className = String((element as HTMLElement).className || "").replace(/\s+/g, ".");
      const label = element.tagName.toLowerCase() + (className ? "." + className : "");
      if (rect.left < -2 || rect.right > window.innerWidth + 2) {
        failures.push({ selector: label, issue: "extends outside the phone viewport" });
      }
      if (element.scrollWidth > element.clientWidth + 2 || element.scrollHeight > element.clientHeight + 2) {
        failures.push({ selector: label, issue: "clips or scrolls its own text" });
      }
    }

    const tapTargets = Array.from(root.querySelectorAll('.landing-primary, .landing-secondary, .landing-platform-list button, .landing-nav-link, .landing-link-button, .landing-screenshot-preview, .demo-download-card .ghost-button'));
    for (const element of tapTargets) {
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      if (rect.width === 0 || rect.height === 0 || style.display === "none" || style.visibility === "hidden") continue;
      if (rect.width < 44 || rect.height < 44) {
        failures.push({ selector: element.textContent?.replace(/\s+/g, " ").trim() || element.tagName.toLowerCase(), issue: "primary touch target is smaller than 44px" });
      }
    }
    return failures;
  }, rootSelector);

  expect(issues).toEqual([]);
}
