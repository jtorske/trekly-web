"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, Snowflake, Upload } from "lucide-react";
import Dialog from "@/components/Dialog";
import ui from "@/components/ui.module.css";
import { ApiError } from "@/lib/api";
import { PHOTO_ACCEPT, PREPARING_PHOTO, photoProblemMessage } from "@/lib/photoPrep";
import { preparePhoto } from "@/lib/preparePhoto";
import { heroUploadFile } from "@/lib/heroUpload";
import {
  OWN_LICENSES,
  landingHeroAdminApi,
  type AdminHeroImage,
  type HeroCandidate,
  type HeroSeason,
  type OwnLicense,
  type QueueTrail,
} from "@/lib/landingHeroAdminApi";
import CreditFields, { creditDraftProblem, draftLicenseName, type CreditDraft } from "./CreditFields";
import styles from "./page.module.css";

type Source = "queue" | "search" | "upload";
type UploadCredit = "own" | "external";
type Picked = { origin: "queue" | "search"; candidate: HeroCandidate; trailId?: string };

const EMPTY_CREDIT: CreditDraft = {
  author: "",
  license: "pexels",
  licenseName: "",
  licenseUrl: "https://www.pexels.com/license/",
  sourceUrl: "",
};

function CandidateTile({
  candidate,
  selected,
  onToggle,
  caption,
}: {
  candidate: HeroCandidate;
  selected: boolean;
  onToggle: () => void;
  caption?: string;
}) {
  const blocked = Boolean(candidate.problem);
  return (
    <li>
      <button
        type="button"
        className={styles.candidate}
        aria-pressed={selected}
        disabled={blocked}
        onClick={onToggle}
        title={candidate.problem ?? candidate.title}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- remote previews from Commons / Openverse */}
        <img src={candidate.preview_url ?? ""} alt="" loading="lazy" />
        {selected && (
          <span className={styles.candidateCheck}>
            <Check size={16} aria-hidden="true" />
          </span>
        )}
        <span className={styles.candidateMeta}>
          {caption && <strong>{caption}</strong>}
          <span>
            {candidate.author || "No author"} · {candidate.license} · {candidate.width} px
          </span>
          {blocked && <span className={styles.candidateProblem}>{candidate.problem}</span>}
        </span>
      </button>
    </li>
  );
}

/**
 * Picks photos for a season's rotation: from the winter photo candidates,
 * a Wikimedia Commons / Openverse search (CC0, CC BY, CC BY-SA, landscape,
 * 2000 px+), or your own upload. Several can be selected, then added in one
 * go; each is downloaded and resized on the server.
 */
export default function AddPhotosDialog({
  season,
  room,
  onAdded,
  onClose,
}: {
  season: HeroSeason;
  /** How many more photos the season can take. */
  room: number;
  onAdded: (image: AdminHeroImage) => void;
  onClose: () => void;
}) {
  const [source, setSource] = useState<Source>(season === "winter" ? "queue" : "search");
  const [queue, setQueue] = useState<QueueTrail[] | null>(null);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [engine, setEngine] = useState<"commons" | "openverse">("commons");
  const [results, setResults] = useState<{ results: HeroCandidate[]; hidden: number } | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Map<string, Picked>>(new Map());
  const [license, setLicense] = useState<OwnLicense>("all-rights-reserved");
  const [uploadCredit, setUploadCredit] = useState<UploadCredit>("own");
  const [credit, setCredit] = useState<CreditDraft>(EMPTY_CREDIT);
  const [place, setPlace] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);

  useEffect(() => {
    if (source !== "queue" || queue) return;
    landingHeroAdminApi
      .winterQueue()
      .then(setQueue)
      .catch((e) => setQueueError(e instanceof ApiError ? e.message : "Couldn't load the winter candidates."));
  }, [source, queue]);

  const toggle = useCallback(
    (item: Picked) =>
      setPicked((current) => {
        const next = new Map(current);
        if (next.has(item.candidate.id)) next.delete(item.candidate.id);
        else if (next.size < room) next.set(item.candidate.id, item);
        return next;
      }),
    [room],
  );

  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (query.trim().length < 2) return;
    setSearching(true);
    setSearchError(null);
    try {
      setResults(await landingHeroAdminApi.search(query.trim(), engine));
    } catch (e) {
      setSearchError(e instanceof ApiError ? e.message : "The search didn't work. Try again.");
    } finally {
      setSearching(false);
    }
  };

  const pickFile = async (chosen: File | undefined) => {
    if (!chosen) return;
    setPreparing(true);
    setProblems([]);
    try {
      // The full-size original: the hero is made from it up to 3840 px (lib/heroUpload).
      setFile(await heroUploadFile(chosen, preparePhoto));
    } catch (e) {
      setProblems([photoProblemMessage(e)]);
    } finally {
      setPreparing(false);
    }
  };

  const add = async () => {
    const failed: string[] = [];
    if (source === "upload") {
      if (!file) return;
      const external = uploadCredit === "external";
      const issue = external ? creditDraftProblem(credit, { needsSource: true, needsLicenseUrl: false }) : null;
      if (issue) {
        setProblems([issue]);
        return;
      }
      setBusy("Uploading…");
      try {
        onAdded(
          await landingHeroAdminApi.upload(file, season, license, {
            title: place,
            external: external
              ? {
                  author: credit.author,
                  license_name: draftLicenseName(credit),
                  license_url: credit.licenseUrl,
                  source_url: credit.sourceUrl,
                }
              : undefined,
          }),
        );
        onClose();
        return;
      } catch (e) {
        failed.push(e instanceof ApiError ? e.message : "The upload didn't work.");
      }
    } else {
      const items = [...picked.values()];
      for (const [i, item] of items.entries()) {
        setBusy(`Adding ${i + 1} of ${items.length}…`);
        try {
          onAdded(
            await landingHeroAdminApi.add({
              season,
              origin: item.origin,
              candidate_id: item.candidate.id,
              ...(item.trailId ? { trail_id: item.trailId } : {}),
            }),
          );
          setPicked((current) => {
            const next = new Map(current);
            next.delete(item.candidate.id);
            return next;
          });
        } catch (e) {
          failed.push(`${item.candidate.title || item.candidate.id}: ${e instanceof ApiError ? e.message : "didn't work"}`);
        }
      }
      if (failed.length === 0) {
        onClose();
        return;
      }
    }
    setProblems(failed);
    setBusy(null);
  };

  const count = source === "upload" ? (file ? 1 : 0) : picked.size;
  const footer = (
    <div className={styles.dialogFooter}>
      <span className={styles.muted}>
        {room === 0 ? "This season already has 8 photos." : `${picked.size} selected · room for ${room}`}
      </span>
      <button type="button" className={ui.secondary} onClick={onClose} disabled={Boolean(busy)}>
        Cancel
      </button>
      <button type="button" className={ui.primary} onClick={add} disabled={count === 0 || Boolean(busy) || room === 0}>
        {busy ?? (count > 1 ? `Add ${count} to rotation` : "Add to rotation")}
      </button>
    </div>
  );

  return (
    <Dialog
      title={`Add photos · ${season === "winter" ? "Winter" : "Summer"}`}
      subtitle="New photos start switched off: add alt text, then turn them on."
      onClose={onClose}
      footer={footer}
      size="lg"
      busy={Boolean(busy)}
    >
      <div className={`${ui.segmented} ${styles.sources}`} role="group" aria-label="Where from">
        <button type="button" aria-pressed={source === "queue"} onClick={() => setSource("queue")}>
          <Snowflake size={14} aria-hidden="true" /> Winter candidates
        </button>
        <button type="button" aria-pressed={source === "search"} onClick={() => setSource("search")}>
          Search Commons / Openverse
        </button>
        <button type="button" aria-pressed={source === "upload"} onClick={() => setSource("upload")}>
          <Upload size={14} aria-hidden="true" /> Upload my photo
        </button>
      </div>

      {source === "queue" && (
        <div className={styles.pickerBody}>
          {queueError && <p className={ui.error}>{queueError}</p>}
          {!queue && !queueError && <p className={styles.muted}>Loading winter candidates…</p>}
          {queue?.length === 0 && (
            <p className={styles.muted}>
              No winter candidates yet (approved or not yet reviewed). They appear here once the winter photo
              search is loaded for review on /admin/photos.
            </p>
          )}
          {queue?.map((trail) => (
            <section key={trail.trail_id}>
              <h3 className={styles.pickerHeading}>
                {trail.trail_name}
                {trail.decision === "approved" && <span className={ui.badge}>Approved</span>}
              </h3>
              <ul className={styles.candidates}>
                {trail.candidates.map((candidate) => (
                  <CandidateTile
                    key={candidate.id}
                    candidate={candidate}
                    selected={picked.has(candidate.id)}
                    onToggle={() => toggle({ origin: "queue", candidate, trailId: trail.trail_id })}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {source === "search" && (
        <div className={styles.pickerBody}>
          <form className={styles.searchRow} onSubmit={search} role="search">
            <label className={ui.srOnly} htmlFor="hero-search">Search photos</label>
            <input
              id="hero-search"
              className={ui.input}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g. Moraine Lake winter"
              minLength={2}
              maxLength={100}
            />
            <select className={ui.input} value={engine} onChange={(e) => setEngine(e.target.value as "commons" | "openverse")} aria-label="Source">
              <option value="commons">Wikimedia Commons</option>
              <option value="openverse">Openverse</option>
            </select>
            <button type="submit" className={ui.secondary} disabled={searching || query.trim().length < 2}>
              {searching ? "Searching…" : "Search"}
            </button>
          </form>
          <p className={ui.hint}>Only CC0, CC BY and CC BY-SA landscape photos at least 2000 px wide, with an author to credit.</p>
          {searchError && <p className={ui.error}>{searchError}</p>}
          {results && (
            <>
              <p className={styles.muted}>
                {results.results.length} usable
                {results.hidden > 0 && `, ${results.hidden} hidden (licence, size, shape or credit)`}
              </p>
              <ul className={styles.candidates}>
                {results.results.map((candidate) => (
                  <CandidateTile
                    key={candidate.id}
                    candidate={candidate}
                    caption={candidate.title}
                    selected={picked.has(candidate.id)}
                    onToggle={() => toggle({ origin: "search", candidate })}
                  />
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {source === "upload" && (
        <div className={styles.pickerBody}>
          <div className={ui.field}>
            <label className={ui.label} htmlFor="hero-file">Photo</label>
            <input
              id="hero-file"
              type="file"
              accept={PHOTO_ACCEPT}
              onChange={(e) => pickFile(e.target.files?.[0])}
              disabled={preparing}
            />
            <p className={ui.hint}>{preparing ? PREPARING_PHOTO : "Landscape, at least 2000 px wide. JPEG, PNG or HEIC."}</p>
          </div>
          <fieldset className={styles.seasonPick}>
            <legend className={ui.label}>Whose photo</legend>
            <div className={ui.segmented}>
              <button type="button" aria-pressed={uploadCredit === "own"} onClick={() => setUploadCredit("own")}>
                My own photo
              </button>
              <button type="button" aria-pressed={uploadCredit === "external"} onClick={() => setUploadCredit("external")}>
                Photo from another source
              </button>
            </div>
          </fieldset>
          <div className={ui.field}>
            <label className={ui.label} htmlFor="hero-upload-place">Location</label>
            <input
              id="hero-upload-place"
              className={ui.input}
              maxLength={120}
              value={place}
              onChange={(e) => setPlace(e.target.value)}
              placeholder="Emerald Lake, Yoho"
            />
          </div>
          {uploadCredit === "own" ? (
            <div className={ui.field}>
              <label className={ui.label} htmlFor="hero-license">Licence</label>
              <select id="hero-license" className={ui.input} value={license} onChange={(e) => setLicense(e.target.value as OwnLicense)}>
                {OWN_LICENSES.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              <p className={ui.hint}>Credited to your profile name, e.g. &quot;Photo: Jordan Torske, All rights reserved&quot;.</p>
            </div>
          ) : (
            <CreditFields draft={credit} onChange={setCredit} place={place} external disabled={Boolean(busy)} />
          )}
        </div>
      )}

      {problems.length > 0 && (
        <ul className={ui.error} role="alert">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
