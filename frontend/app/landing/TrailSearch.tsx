"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Search } from "lucide-react";
import { buildSuggestions, queryHref, type PlacePark, type PlaceTrail, type Suggestion } from "@/lib/landingSearch";
import { searchTrails } from "@/lib/trailsApi";
import { trailHref } from "@/lib/site";
import styles from "./page.module.css";

const LIST_ID = "landing-search-suggestions";
const PLACEHOLDER = "Search by trail, park or town";
/** Phones get Explore's map view for a town (their list doesn't follow the map). */
const PHONE_QUERY = "(max-width: 899px)";

/** The parks list, fetched once per page load on first focus. */
let parksRequest: Promise<PlacePark[]> | null = null;
function loadParks(): Promise<PlacePark[]> {
  parksRequest ??= fetch("/api/search-places")
    .then((response) => (response.ok ? response.json() : { parks: [] }))
    .then((body: { parks?: PlacePark[] }) => body.parks ?? [])
    .catch(() => {
      parksRequest = null;
      return [];
    });
  return parksRequest;
}

/**
 * The landing page's one search bar. Focused, it offers "Near me"; typing
 * adds matching trails, parks and towns (lib/landingSearch.ts), picked with
 * the arrow keys and Enter or a click. Enter with nothing picked opens
 * Explore with the query.
 */
export default function TrailSearch() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [trails, setTrails] = useState<PlaceTrail[]>([]);
  const [parks, setParks] = useState<PlacePark[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [phone, setPhone] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const trimmed = query.trim();

  useEffect(() => {
    if (trimmed.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchTrails(trimmed, controller.signal, { limit: 5 })
        .then((found) => setTrails(found))
        .catch((error: unknown) => {
          if ((error as { name?: string }).name !== "AbortError") setTrails([]);
        });
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed]);

  const suggestions: Suggestion[] = buildSuggestions({
    query: trimmed,
    trails: trimmed.length >= 2 ? trails : [],
    parks,
    phone,
    trailHref,
  });
  const highlighted = isOpen ? suggestions[active] : undefined;

  const go = (href: string) => {
    setIsOpen(false);
    inputRef.current?.blur();
    router.push(href);
  };

  const open = () => {
    setIsOpen(true);
    setPhone(window.matchMedia(PHONE_QUERY).matches);
    void loadParks().then(setParks);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    go(highlighted ? highlighted.href : queryHref(trimmed));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      setIsOpen(false);
      setActive(-1);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (!isOpen) {
      open();
      setActive(0);
      return;
    }
    const step = event.key === "ArrowDown" ? 1 : -1;
    // -1 is the input itself: arrowing past either end returns to the typed text.
    setActive((index) => {
      const next = index + step;
      if (next < -1) return suggestions.length - 1;
      if (next >= suggestions.length) return -1;
      return next;
    });
  };

  return (
    <div className={styles.search}>
      <form className={styles.searchForm} onSubmit={handleSubmit} role="search">
        <Search size={20} strokeWidth={2} aria-hidden="true" className={styles.searchIcon} />
        <input
          ref={inputRef}
          className={styles.searchInput}
          type="search"
          name="q"
          role="combobox"
          aria-expanded={isOpen}
          aria-controls={LIST_ID}
          aria-autocomplete="list"
          aria-activedescendant={highlighted ? `${LIST_ID}-${highlighted.key}` : undefined}
          autoComplete="off"
          enterKeyHint="search"
          placeholder={PLACEHOLDER}
          aria-label={PLACEHOLDER}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(-1);
            if (!isOpen) open();
          }}
          onFocus={open}
          onBlur={() => setIsOpen(false)}
          onKeyDown={handleKeyDown}
        />
        <button className={styles.searchGo} type="submit" aria-label="Search">
          <ArrowRight size={20} strokeWidth={2.25} aria-hidden="true" />
        </button>
      </form>

      <ul id={LIST_ID} role="listbox" aria-label="Suggestions" className={styles.suggestions} hidden={!isOpen}>
        {suggestions.map((item, index) => (
          <li
            key={item.key}
            id={`${LIST_ID}-${item.key}`}
            role="option"
            aria-selected={index === active}
            className={`${styles.suggestion} ${index === active ? styles.suggestionActive : ""}`}
            // mousedown, not click: the input's blur would close the list first.
            onMouseDown={(event) => {
              event.preventDefault();
              go(item.href);
            }}
            onMouseEnter={() => setActive(index)}
          >
            <span className={styles.suggestionLabel}>{item.label}</span>
            <span className={styles.suggestionDetail}>{item.detail}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
