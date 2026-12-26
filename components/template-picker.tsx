"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  BuildingsIcon,
  CreditCardIcon,
  DeviceMobileIcon,
  DropIcon,
  FirstAidKitIcon,
  GraduationCapIcon,
  HouseIcon,
  HouseLineIcon,
  LightningIcon,
  MagnifyingGlassIcon,
  PencilSimpleLineIcon,
  PlugIcon,
  ShieldCheckIcon,
  UsersThreeIcon,
  WifiHighIcon,
  type Icon,
} from "@phosphor-icons/react";
import type { BillCategory, BillingCycle } from "../lib/bills";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import { templatesCatalog } from "../lib/i18n/messages/templates";
import {
  POPULAR_TEMPLATE_IDS,
  TEMPLATE_GROUPS,
  findTemplate,
  searchTemplates,
  templateName,
  type CatalogTemplate,
  type TemplateGroup,
} from "../lib/templates";
import { BillLogo } from "./bill-dashboard";
import { prefersReducedMotion } from "./loading-ui";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/** Where the chosen tile, its logo and its name were on screen, so the form header can start there. */
export type TemplateOrigin = { box: DOMRect; logo: DOMRect; name: DOMRect };

/** One answer from the picker. A new `token` each time, so the same template can be chosen twice. */
export type TemplatePick = {
  token: number;
  template: CatalogTemplate | null;
  /** Only for a blank bill: what the user searched for. */
  name?: string;
  origin?: TemplateOrigin;
};

/** Household templates have no brand, so they get a drawing of what is being paid for. */
const ICONS: Record<string, Icon> = {
  mobile: DeviceMobileIcon,
  internet: WifiHighIcon,
  electricity: LightningIcon,
  water: DropIcon,
  rent: HouseIcon,
  "common-fee": BuildingsIcon,
  "health-insurance": FirstAidKitIcon,
  "life-insurance": UsersThreeIcon,
  "home-insurance": HouseLineIcon,
  "social-security": ShieldCheckIcon,
  "phone-instalment": DeviceMobileIcon,
  "appliance-instalment": PlugIcon,
  "card-instalment": CreditCardIcon,
  "home-loan": HouseLineIcon,
  "student-loan": GraduationCapIcon,
};

export function TemplateMark({
  template,
  size = "md",
  logo,
}: {
  template: CatalogTemplate;
  size?: "xs" | "sm" | "md" | "lg";
  /** The logo the form will save. The picker leaves it out, so opening it loads nothing remote. */
  logo?: string | null;
}) {
  const TemplateIcon = ICONS[template.id];
  if (TemplateIcon) {
    const px = { xs: 13, sm: 18, md: 22, lg: 28 }[size];
    return (
      <span className={`pulse-logo pulse-tpl-icon${size === "md" ? "" : ` pulse-logo-${size}`}`} aria-hidden="true">
        <TemplateIcon size={px} weight="duotone" />
      </span>
    );
  }
  return <BillLogo name={template.name} logo={logo ?? template.logo} size={size} />;
}

export function originOf(button: HTMLElement): TemplateOrigin | undefined {
  const logo = button.querySelector(".pulse-logo")?.getBoundingClientRect();
  const name = button.querySelector("[data-tpl-name]")?.getBoundingClientRect();
  return logo && name ? { box: button.getBoundingClientRect(), logo, name } : undefined;
}

export function TemplatePicker({ onPick }: { onPick: (pick: Omit<TemplatePick, "token">) => void }) {
  const t = useCatalog(templatesCatalog);
  const common = useMessages();
  const { locale } = useLocale();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<TemplateGroup | "all">("all");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const typed = query.trim();
  // A search looks through every group, so a chosen group never hides a match.
  const found = useMemo(() => searchTemplates(typed, typed ? "all" : group), [typed, group]);
  const showPopular = !typed && group === "all";

  useIsomorphicLayoutEffect(() => {
    const body = rootRef.current?.closest<HTMLElement>(".pulse-flow-body");
    if (body) body.scrollTop = 0;
  }, [group, typed]);

  useEffect(() => {
    // On a touch screen the keyboard would cover the tiles; the step's title has focus instead.
    if (window.matchMedia("(pointer: fine)").matches) searchRef.current?.focus({ preventScroll: true });
  }, []);

  const pick = (template: CatalogTemplate, button: HTMLElement | null) =>
    onPick({ template, origin: button ? originOf(button) : undefined });

  const row = (template: CatalogTemplate, first: boolean) => (
    <li key={template.id}>
      <button
        type="button"
        className="pulse-tpl-row"
        data-first={first || undefined}
        onClick={(event) => pick(template, event.currentTarget)}
      >
        <TemplateMark template={template} size="sm" />
        <span className="pulse-tpl-row-text">
          <span data-tpl-name>{templateName(template, locale)}</span>
          <small>{common.cycles[template.cycle]}</small>
        </span>
      </button>
    </li>
  );

  return (
    <div ref={rootRef} className="pulse-tpl-picker">
      <div className="pulse-tpl-top">
        <div className="pulse-search-box">
          <MagnifyingGlassIcon size={18} className="pulse-search-icon" aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            className="pulse-search-input"
            aria-label={t.search}
            placeholder={t.searchPlaceholder}
            autoComplete="off"
            enterKeyHint="go"
            maxLength={60}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !typed || !found.length) return;
              event.preventDefault();
              pick(found[0], rootRef.current?.querySelector<HTMLElement>("[data-first]") ?? null);
            }}
          />
        </div>
        {!typed && (
          <div className="pulse-chip-scroll pulse-tpl-groups" role="group" aria-label={t.groupsLabel}>
            {(["all", ...TEMPLATE_GROUPS] as const).map((key) => (
              <button
                key={key}
                type="button"
                className="pulse-filter-chip"
                aria-pressed={group === key}
                onClick={(event) => {
                  setGroup(key);
                  event.currentTarget.scrollIntoView({
                    block: "nearest",
                    inline: "center",
                    behavior: prefersReducedMotion() ? "auto" : "smooth",
                  });
                }}
              >
                {key === "all" ? t.all : t.groups[key]}
              </button>
            ))}
          </div>
        )}
      </div>

      <p className="pulse-sr-only" role="status">
        {typed ? (found.length ? t.results(found.length) : t.noResults(typed)) : ""}
      </p>

      <div key={typed ? "search" : group} className="pulse-tpl-results">
        {showPopular && (
          <section aria-labelledby="tpl-popular">
            <h3 id="tpl-popular" className="pulse-tpl-heading">{t.popular}</h3>
            <ul className="pulse-tpl-tiles">
              {POPULAR_TEMPLATE_IDS.map((id) => {
                const template = findTemplate(id)!;
                return (
                  <li key={id}>
                    <button type="button" className="pulse-tpl-tile" onClick={(event) => pick(template, event.currentTarget)}>
                      <TemplateMark template={template} size="lg" />
                      <span data-tpl-name>{templateName(template, locale)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        {typed ? (
          found.length ? (
            <ul className="pulse-tpl-rows">{found.map((template, index) => row(template, index === 0))}</ul>
          ) : (
            <p className="pulse-tpl-none">{t.noResults(typed)}</p>
          )
        ) : (
          TEMPLATE_GROUPS.filter((key) => group === "all" || group === key).map((key) => (
            <section key={key} aria-labelledby={`tpl-${key}`}>
              <h3 id={`tpl-${key}`} className="pulse-tpl-heading">{t.groups[key]}</h3>
              <ul className="pulse-tpl-rows">
                {found.filter((template) => template.group === key).map((template) => row(template, false))}
              </ul>
            </section>
          ))
        )}
        <p className="pulse-field-hint pulse-tpl-note">{t.priceNote}</p>
      </div>

      <div className="pulse-tpl-foot">
        <button
          type="button"
          className="pulse-btn pulse-btn-surface pulse-btn-full"
          onClick={() => onPick({ template: null, ...(typed && !found.length ? { name: typed } : {}) })}
        >
          <PencilSimpleLineIcon size={17} weight="bold" aria-hidden="true" />
          <span className="pulse-tpl-blank">{typed && !found.length ? t.blankNamed(typed) : t.blank}</span>
        </button>
      </div>
    </div>
  );
}

/**
 * The chosen tile, now the header of the form. Its logo and name travel from where the tile was,
 * so the user sees that this form is the thing they picked. Moves with transform only and never
 * holds back typing: the fields below are ready at once.
 */
export function TemplateHeader({
  pick,
  template,
  name,
  logo,
  cycle,
  currency,
  category,
  onChange,
}: {
  pick: TemplatePick | null;
  template: CatalogTemplate;
  name: string;
  logo: string | null;
  cycle: BillingCycle;
  currency: string;
  category: BillCategory;
  onChange?: () => void;
}): ReactNode {
  const t = useCatalog(templatesCatalog);
  const common = useMessages();
  const rootRef = useRef<HTMLDivElement>(null);
  const token = pick?.token;
  const origin = pick?.origin;

  useIsomorphicLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || token === undefined) return;
    const body = root.closest<HTMLElement>(".pulse-flow-body");
    if (body) body.scrollTop = 0;
    if (prefersReducedMotion()) return;
    const ease = "cubic-bezier(0.22, 1, 0.36, 1)";
    const running: Animation[] = [];
    const travel = (selector: string, from: DOMRect | undefined, scale: boolean) => {
      const el = root.querySelector<HTMLElement>(selector);
      if (!el || !from) return;
      const to = el.getBoundingClientRect();
      if (!to.width || !to.height) return;
      const size = scale ? from.width / to.width : 1;
      const dx = from.left + (scale ? from.width / 2 - to.width / 2 : 0) - to.left;
      const dy = from.top + from.height / 2 - (to.top + to.height / 2);
      running.push(
        el.animate(
          [{ transform: `translate(${dx}px, ${dy}px) scale(${size})` }, { transform: "none" }],
          { duration: 380, easing: ease },
        ),
      );
    };
    const plate = root.querySelector<HTMLElement>(".pulse-tpl-hero-plate");
    if (plate) {
      // The tile's own surface grows into the header, so the name is on dark the whole way.
      const to = plate.getBoundingClientRect();
      const from = origin?.box;
      const start =
        from && to.width && to.height
          ? {
              opacity: 0.94,
              transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`,
            }
          : { opacity: 0, transform: "scale(0.94)" };
      running.push(plate.animate([start, { opacity: 1, transform: "none" }], { duration: 380, easing: ease }));
    }
    travel(".pulse-logo", origin?.logo, true);
    travel(".pulse-tpl-hero-name", origin?.name, false);
    for (const el of root.querySelectorAll<HTMLElement>("[data-tpl-late]")) {
      running.push(
        el.animate([{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }], { duration: 380, easing: "linear" }),
      );
    }
    return () => running.forEach((animation) => animation.cancel());
    // Once for each choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  return (
    <div ref={rootRef} className="pulse-tpl-hero" role="group" aria-label={t.fromTemplate}>
      <span className="pulse-tpl-hero-plate" aria-hidden="true" />
      <TemplateMark template={template} size="lg" logo={logo} />
      <div className="pulse-tpl-hero-text">
        <p className="pulse-tpl-hero-name">{name}</p>
        <p className="pulse-tpl-hero-meta" data-tpl-late>
          {common.cycles[cycle]} · {currency} · {common.categories[category]}
        </p>
      </div>
      {onChange && (
        <button type="button" className="pulse-tpl-hero-change" data-tpl-late aria-label={t.changeLabel} onClick={onChange}>
          {t.change}
        </button>
      )}
      {token !== undefined && <span className="pulse-sr-only" role="status">{t.applied(name)}</span>}
    </div>
  );
}
