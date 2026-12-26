"use client";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { CaretDownIcon, CheckIcon } from "@phosphor-icons/react";
import { billsCatalog } from "../lib/i18n/messages/bills";
import { useCatalog } from "../lib/i18n/react";

export type PickerOption = { key: string; label: string; icon?: ReactNode; count?: number };

const SEARCH_FROM = 8;

/**
 * A button that opens a list with one current choice and, after the list, one action. On a
 * phone with `inline` the list opens in the page's own flow, so it stays inside a scrolling
 * form; otherwise it is anchored under the button. Closing always gives focus back to the
 * button without moving the page.
 */
export function OptionPicker({
  name,
  listName,
  searchLabel,
  options,
  selectedKey,
  selectedLabel,
  selectedIcon,
  onChoose,
  action,
  inline = false,
  footer,
}: {
  /** What the button chooses, read before the current choice, e.g. "Bill type". */
  name: string;
  listName: string;
  searchLabel: string;
  options: readonly PickerOption[];
  selectedKey: string;
  selectedLabel: string;
  selectedIcon?: ReactNode;
  onChoose: (key: string) => void;
  action: { label: string; icon?: ReactNode; onAction: (trigger: HTMLButtonElement | null) => void };
  inline?: boolean;
  /** A short note under the list, such as a failed load with its retry. */
  footer?: ReactNode;
}) {
  const spacesT = useCatalog(billsCatalog).spaces;
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);

  const showSearch = options.length > SEARCH_FROM;
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  }, [options, query]);
  const active = Math.min(activeIndex, Math.max(0, visible.length - 1));
  const activeId = visible[active] ? `${ids}-opt-${active}` : undefined;

  function close(returnFocus = true) {
    setOpen(false);
    setQuery("");
    if (returnFocus) triggerRef.current?.focus({ preventScroll: true });
  }
  const closeRef = useRef(close);
  closeRef.current = close;

  function focusList() {
    // On a touch screen the search field would raise the keyboard over the list.
    const touch = window.matchMedia("(pointer: coarse)").matches;
    (showSearch && !touch ? searchRef.current : listRef.current)?.focus({ preventScroll: true });
  }

  function openList() {
    setActiveIndex(Math.max(0, options.findIndex((o) => o.key === selectedKey)));
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    focusList();
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) closeRef.current(false);
    };
    document.addEventListener("pointerdown", onPointer);
    // Escape or the phone's Back gesture closes this list first, not the dialog around it.
    const dialog = rootRef.current?.closest("dialog");
    const onCancel = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeRef.current();
    };
    dialog?.addEventListener("cancel", onCancel, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      dialog?.removeEventListener("cancel", onCancel, true);
    };
    // Only when the list opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Scrolls only the list, never the form or the page around it.
  useEffect(() => {
    const list = listRef.current;
    const option = open ? list?.querySelector<HTMLElement>(`[data-index="${active}"]`) : null;
    if (!list || !option) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [active, open, visible]);

  function choose(option: PickerOption) {
    close();
    onChoose(option.key);
  }

  function onListKey(event: KeyboardEvent<HTMLElement>) {
    const inList = event.currentTarget === listRef.current;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (active >= visible.length - 1) actionRef.current?.focus();
      else setActiveIndex(active + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex(Math.max(0, active - 1));
    } else if (inList && event.key === "Home") {
      event.preventDefault();
      setActiveIndex(0);
    } else if (inList && event.key === "End") {
      event.preventDefault();
      setActiveIndex(visible.length - 1);
    } else if (event.key === "Enter" || (inList && event.key === " ")) {
      // Enter never reaches the form around the picker, even with no match.
      event.preventDefault();
      if (visible[active]) choose(visible[active]);
    }
  }

  return (
    <div
      ref={rootRef}
      className="pulse-space-picker"
      data-inline={inline || undefined}
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      onBlur={(event) => {
        // Tabbing past the last control closes the list and moves on.
        const next = event.relatedTarget as Node | null;
        if (open && next && !rootRef.current?.contains(next)) close(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="pulse-space-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${ids}-list` : undefined}
        aria-label={`${name}: ${selectedLabel}`}
        onClick={() => (open ? close() : openList())}
      >
        {selectedIcon}
        <span className="pulse-space-trigger-label">{selectedLabel}</span>
        <CaretDownIcon size={14} weight="bold" aria-hidden="true" />
      </button>
      {open && (
        <div
          className="pulse-space-popover"
          role="group"
          aria-label={listName}
          // Typing in the search field is not a change to the form around it.
          onInput={(event) => event.stopPropagation()}
          onChange={(event) => event.stopPropagation()}
        >
          {showSearch && (
            <input
              ref={searchRef}
              type="search"
              className="pulse-input pulse-space-search"
              placeholder={searchLabel}
              aria-label={searchLabel}
              aria-controls={`${ids}-list`}
              aria-activedescendant={activeId}
              autoComplete="off"
              value={query}
              onKeyDown={onListKey}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
            />
          )}
          <ul
            ref={listRef}
            id={`${ids}-list`}
            role="listbox"
            tabIndex={0}
            aria-label={listName}
            aria-activedescendant={activeId}
            className="pulse-space-list"
            onKeyDown={onListKey}
          >
            {visible.length === 0 && <li className="pulse-space-empty">{spacesT.nothingMatches}</li>}
            {visible.map((option, index) => (
              <li
                key={option.key}
                id={`${ids}-opt-${index}`}
                data-index={index}
                role="option"
                aria-selected={option.key === selectedKey}
                data-active={index === active || undefined}
                className="pulse-space-option"
                onPointerMove={() => setActiveIndex(index)}
                onClick={() => choose(option)}
              >
                {option.icon}
                <span className="pulse-space-option-label">{option.label}</span>
                {option.count !== undefined && (
                  <span className="pulse-space-option-count pulse-tabular">{option.count}</span>
                )}
                <CheckIcon
                  size={14}
                  weight="bold"
                  aria-hidden="true"
                  className="pulse-space-option-check"
                  data-on={option.key === selectedKey || undefined}
                />
              </li>
            ))}
          </ul>
          {footer}
          <button
            ref={actionRef}
            type="button"
            className="pulse-space-action"
            onKeyDown={(event) => {
              if (event.key !== "ArrowUp") return;
              event.preventDefault();
              focusList();
            }}
            onClick={() => {
              close(false);
              action.onAction(triggerRef.current);
            }}
          >
            {action.icon}
            {action.label}
          </button>
        </div>
      )}
    </div>
  );
}
