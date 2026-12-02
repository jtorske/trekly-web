"use client";

import { useEffect, useState } from "react";
import { MountainSnow, Snowflake, TriangleAlert } from "lucide-react";
import AtesInfo from "@/components/AtesInfo";
import { WINTER_ACTIVITY_ICONS } from "@/components/WinterBadge";
import Link from "next/link";
import { popularProducts, type ProductSummary } from "@/lib/gearApi";
import { getSnowConditions, type SnowConditions } from "@/lib/snowConditions";
import type { TrailDetail, WinterActivity } from "@/lib/trailsApi";
import { formatElevation, formatSnow, formatTemperature, formatWind, type UnitSystem } from "@/lib/units";
import {
  ATES_EXPLANATIONS,
  ATES_INFO_URL,
  ATES_LABELS,
  AVALANCHE_DISCLAIMER,
  AVALANCHE_FORECAST_URL,
  WINTER_ACTIVITY_NAMES,
  exposureOf,
  showAvalancheForecast,
  winterKit,
  winterLinks,
  type KitItem,
} from "@/lib/winterTrail";
import styles from "./WinterSection.module.css";

type SnowState = { status: "loading" } | { status: "ready"; snow: SnowConditions } | { status: "none" };

/** Snow at the trailhead from Open-Meteo, fetched once the page is up; any failure is "none". */
function useSnowConditions(trail: TrailDetail): SnowState {
  const { id, latitude, longitude, max_elevation_m } = trail;
  const startLat = trail.trailhead?.latitude ?? null;
  const startLon = trail.trailhead?.longitude ?? null;
  const startElevation = trail.trailhead?.elevation_m ?? null;
  const [state, setState] = useState<{ id: string; value: SnowState } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const trailhead =
      startLat != null && startLon != null ? { latitude: startLat, longitude: startLon, elevation_m: startElevation } : null;
    getSnowConditions({ id, latitude, longitude, max_elevation_m, trailhead }, controller.signal)
      .then((snow) => setState({ id, value: snow ? { status: "ready", snow } : { status: "none" } }))
      .catch((error: unknown) => {
        if ((error as { name?: string }).name !== "AbortError") setState({ id, value: { status: "none" } });
      });
    return () => controller.abort();
  }, [id, latitude, longitude, max_elevation_m, startLat, startLon, startElevation]);
  return state?.id === id ? state.value : { status: "loading" };
}

function SnowFacts({ state, units }: { state: SnowState; units: UnitSystem }) {
  if (state.status === "loading") return <p className={styles.muted}>Loading snow conditions…</p>;
  if (state.status === "none") {
    return <p className={styles.muted}>Snow conditions aren&apos;t available right now. Check the park&apos;s report.</p>;
  }
  const { snow } = state;
  const value = (v: number | null, format: (n: number) => string) => (v == null ? "No data" : format(v));
  const facts = [
    { label: "Snow depth at the trailhead", value: value(snow.snow_depth_cm, (n) => formatSnow(n, units)) },
    { label: "Snowfall, last 72 h", value: value(snow.snowfall_past_72h_cm, (n) => formatSnow(n, units)) },
    { label: "Snowfall, next 72 h", value: value(snow.snowfall_next_72h_cm, (n) => formatSnow(n, units)) },
    { label: "Freezing level", value: value(snow.freezing_level_m, (n) => formatElevation(n, units)) },
    {
      label: "Wind chill now",
      value:
        snow.wind_chill_c != null
          ? formatTemperature(snow.wind_chill_c, units)
          : snow.temperature_c != null
            ? `${formatTemperature(snow.temperature_c, units)}${snow.wind_kmh != null ? `, wind ${formatWind(snow.wind_kmh, units)}` : ""}`
            : "No data",
    },
  ];
  return (
    <>
      <dl className={styles.facts}>
        {facts.map((fact) => (
          <div key={fact.label} className={styles.fact}>
            <dt>{fact.label}</dt>
            <dd>{fact.value}</dd>
          </div>
        ))}
      </dl>
      <p className={styles.source}>
        Weather-model estimates for the trailhead
        {snow.elevation_m != null ? ` (${formatElevation(snow.elevation_m, units)})` : ""}, not measurements. Data:{" "}
        <a href="https://open-meteo.com" target="_blank" rel="noopener noreferrer">
          Open-Meteo
        </a>{" "}
        (CC BY 4.0).
      </p>
    </>
  );
}

/** Popular catalogue products for the kit's categories, one per category; empty on any failure. */
function useKitProducts(kit: KitItem[]): Map<string, ProductSummary> {
  const categories = [...new Set(kit.flatMap((item) => item.categories))].sort();
  const key = categories.join(",");
  const [found, setFound] = useState<{ key: string; byCategory: Map<string, ProductSummary> } | null>(null);
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    popularProducts(key.split(","), 12, controller.signal)
      .then((products) => {
        const byCategory = new Map<string, ProductSummary>();
        for (const product of products) {
          if (!byCategory.has(product.category.slug)) byCategory.set(product.category.slug, product);
        }
        setFound({ key, byCategory });
      })
      .catch(() => setFound({ key, byCategory: new Map() }));
    return () => controller.abort();
  }, [key]);
  return found?.key === key ? found.byCategory : new Map();
}

function WinterKit({ kit }: { kit: KitItem[] }) {
  const products = useKitProducts(kit);
  return (
    <>
      <h3 className={styles.subtitle}>Winter kit</h3>
      <ul className={styles.kit}>
        {kit.map((item) => {
          const examples = item.categories.map((c) => products.get(c)).filter((p): p is ProductSummary => Boolean(p));
          return (
            <li key={item.key} className={styles.kitItem}>
              <span className={styles.kitLabel}>{item.label}</span>
              <span className={styles.kitWhy}>{item.why}</span>
              {examples.length > 0 && (
                <span className={styles.kitExamples}>
                  In the gear catalogue: {examples.map((p) => p.display_name).join(", ")}.{" "}
                  <Link href="/gear">Add to my gear</Link>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/**
 * The trail page in winter (the season, or the Explore toggle on Winter):
 * what the parks list it for, access and notes, the avalanche terrain rating
 * with its source, snow conditions, the avalanche forecast and official
 * links. Never says terrain is safe.
 */
export default function WinterSection({
  trail,
  units,
  className,
}: {
  trail: TrailDetail;
  units: UnitSystem;
  className?: string;
}) {
  const snow = useSnowConditions(trail);
  const activities = (["winter_hike", "snowshoe", "xc_ski"] as WinterActivity[]).filter((a) =>
    (trail.winter_activities ?? []).includes(a),
  );
  const exposure = exposureOf(trail);
  const links = winterLinks(trail);

  return (
    <section className={`${className ?? ""} ${styles.winter}`} aria-labelledby="winter-heading">
      <h2 id="winter-heading" className={styles.title}>
        <Snowflake size={20} aria-hidden="true" /> In winter
      </h2>

      {activities.length > 0 ? (
        <>
          <p className={styles.lead}>Listed by the park for:</p>
          <ul className={styles.activities}>
            {activities.map((activity) => {
              const Icon = WINTER_ACTIVITY_ICONS[activity];
              return (
                <li key={activity} className={styles.activity}>
                  <Icon size={16} aria-hidden="true" /> {WINTER_ACTIVITY_NAMES[activity]}
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <p className={styles.lead}>
          Not on the parks&apos; winter trail lists. Many summer trails cross avalanche terrain in winter; check with the
          park before you go.
        </p>
      )}

      {trail.winter_route_ends && activities.length > 0 && (
        <p className={styles.note}>
          <strong>Winter route:</strong> {trail.winter_route_ends}{" "}
          <span className={styles.aside}>The summer distance and elevation don&apos;t apply.</span>
        </p>
      )}
      {trail.winter_access_note && (
        <p className={styles.note}>
          <strong>Access:</strong> {trail.winter_access_note}
        </p>
      )}
      {trail.winter_notes && <p className={styles.note}>{trail.winter_notes}</p>}

      <div className={styles.ates}>
        <span className={styles.atesLabel}>Avalanche terrain:</span>
        {/* The badge and its info button stay together when the row wraps on phones. */}
        <span className={styles.atesValue}>
          <span className={styles.atesBadge} data-exposure={exposure}>
            {exposure === "unknown" ? <TriangleAlert size={15} aria-hidden="true" /> : <MountainSnow size={15} aria-hidden="true" />}
            {ATES_LABELS[exposure]}
          </span>
          <AtesInfo label="What does this rating mean?">
            {ATES_EXPLANATIONS[exposure]}{" "}
            {trail.avalanche_source_url && (
              <>
                <a href={trail.avalanche_source_url} target="_blank" rel="noopener noreferrer">
                  Rating source
                </a>
                {". "}
              </>
            )}
            <a href={ATES_INFO_URL} target="_blank" rel="noopener noreferrer">
              About the ATES classes
            </a>
            .
          </AtesInfo>
        </span>
      </div>

      <h3 className={styles.subtitle}>Snow conditions</h3>
      <SnowFacts state={snow} units={units} />

      {showAvalancheForecast(exposure) && (
        <div className={styles.forecast} role="note">
          <p className={styles.forecastTitle}>Avalanche forecast</p>
          <p>
            Trekly doesn&apos;t show avalanche danger ratings here yet. Read the forecast for this area on avalanche.ca
            before you go.
          </p>
          <a className={styles.forecastLink} href={AVALANCHE_FORECAST_URL} target="_blank" rel="noopener noreferrer">
            Read the full forecast
          </a>
          <p className={styles.disclaimer}>{AVALANCHE_DISCLAIMER}</p>
        </div>
      )}

      <WinterKit kit={winterKit(trail)} />

      {links.length > 0 && (
        <>
          <h3 className={styles.subtitle}>Official sources</h3>
          <ul className={styles.links}>
            {links.map((link) => (
              <li key={link.href}>
                <a href={link.href} target="_blank" rel="noopener noreferrer">
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
