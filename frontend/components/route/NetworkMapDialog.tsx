"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import Dialog from "@/components/Dialog";
import { DIFFICULTY_COLOURS, LIT_COLOUR, legendItems } from "@/lib/skiNetwork";
import { getTrailRoute, type TrailNetwork } from "@/lib/trailsApi";
import { useThemeSeason } from "@/lib/useThemeSeason";
import styles from "./NetworkMapDialog.module.css";

const NetworkMap = dynamic(() => import("./NetworkMap"), {
  ssr: false,
  loading: () => <p className={styles.status}>Loading map…</p>,
});

/**
 * The full-screen interactive map of a ski trail network, opened by tapping
 * its static map (the page hero or the route section's image). Pass the
 * network when it's already loaded; otherwise it's fetched from the route.
 */
export default function NetworkMapDialog({
  trailId,
  trailName,
  network: given,
  onClose,
}: {
  trailId: string;
  trailName: string;
  network?: TrailNetwork | null;
  onClose: () => void;
}) {
  const season = useThemeSeason();
  const [fetched, setFetched] = useState<TrailNetwork | null>(null);
  const [failed, setFailed] = useState(false);
  const network = given ?? fetched;

  useEffect(() => {
    if (given) return;
    const controller = new AbortController();
    getTrailRoute(trailId, controller.signal)
      .then((route) => (route.network ? setFetched(route.network) : setFailed(true)))
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [given, trailId]);

  return (
    <Dialog title={trailName} subtitle={network?.label ?? "Ski trail network"} onClose={onClose} size="full">
      <div className={styles.stage}>
        {network ? (
          <>
            <NetworkMap network={network} season={season} />
            <ul className={styles.legend} aria-label="Legend">
              {legendItems(network.trails).map((item) => (
                <li key={item.key}>
                  <span
                    className={styles.swatch}
                    style={
                      item.key === "lit"
                        ? { background: DIFFICULTY_COLOURS.intermediate, boxShadow: `0 0 0 3px ${LIT_COLOUR}` }
                        : { background: DIFFICULTY_COLOURS[item.key] }
                    }
                    aria-hidden="true"
                  />
                  {item.label}
                </li>
              ))}
            </ul>
            {network.note && (
              <p className={styles.note}>
                {network.note.replace(/\.?$/, ".")}
                {network.report_url && (
                  <>
                    {" "}
                    <a href={network.report_url} target="_blank" rel="noopener noreferrer">
                      {network.report_label ?? "Grooming report"}
                    </a>
                  </>
                )}
              </p>
            )}
          </>
        ) : (
          <p className={styles.status}>{failed ? "The map couldn't load. Try again later." : "Loading map…"}</p>
        )}
      </div>
    </Dialog>
  );
}
