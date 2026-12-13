"use client";

import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import { AlertTriangle, Crosshair } from "lucide-react";
import ui from "@/components/ui.module.css";
import { ApiError } from "@/lib/api";
import { previewsFor, readabilityWarnings, readableSide, type TextSide } from "@/lib/heroContrast";
import { focalPosition, photoFromApi } from "@/lib/landingPhotos";
import { landingHeroAdminApi, type AdminHeroImage, type ImageSeason } from "@/lib/landingHeroAdminApi";
import { toast } from "@/lib/toast";
import CreditFields, { creditDraft, creditDraftProblem, draftLicenseName, type CreditDraft } from "./CreditFields";
import HeroPreview from "./HeroPreview";
import TrailPicker, { type LinkedTrail } from "./TrailPicker";
import styles from "./page.module.css";

type Pixels = { data: Uint8ClampedArray; width: number; height: number };

/** The small rendition's pixels, for the contrast check; null if the browser can't read them. */
function usePixels(src: string): Pixels | null | "loading" {
  const [read, setRead] = useState<{ src: string; pixels: Pixels | null } | null>(null);
  useEffect(() => {
    let live = true;
    const setPixels = (pixels: Pixels | null) => live && setRead({ src, pixels });
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context!.drawImage(image, 0, 0);
        const { data } = context!.getImageData(0, 0, canvas.width, canvas.height);
        setPixels({ data, width: canvas.width, height: canvas.height });
      } catch {
        setPixels(null);
      }
    };
    image.onerror = () => setPixels(null);
    image.src = src;
    return () => {
      live = false;
    };
  }, [src]);
  return read?.src === src ? read.pixels : "loading";
}

const SEASON_OPTIONS: { value: ImageSeason; label: string }[] = [
  { value: "winter", label: "Winter" },
  { value: "summer", label: "Summer" },
  { value: "all", label: "Both seasons" },
];

const SOURCE_NAMES: Record<AdminHeroImage["source"], string> = {
  commons: "Wikimedia Commons",
  openverse: "Openverse",
  owner: "My own photo",
  external: "Photo from another source",
};

function sameDraft(a: CreditDraft, b: CreditDraft): boolean {
  return (
    a.author === b.author && draftLicenseName(a) === draftLicenseName(b) &&
    a.licenseUrl.trim() === b.licenseUrl.trim() && a.sourceUrl.trim() === b.sourceUrl.trim()
  );
}

/**
 * Edits one photo: alt text (required before it can go live), where it is,
 * the trail it shows (the landing page's trail card), which season, and its
 * focal point (click the photo), with the hero previewed at desktop and
 * phone width and a warning when the text can't be read over it.
 */
export default function PhotoEditor({
  image,
  winter,
  onSaved,
}: {
  image: AdminHeroImage;
  winter: boolean;
  onSaved: (image: AdminHeroImage) => void;
}) {
  const [alt, setAlt] = useState(image.alt);
  const [title, setTitle] = useState(image.title ?? "");
  const [season, setSeason] = useState<ImageSeason>(image.season);
  const [focal, setFocal] = useState({ x: image.focal_x, y: image.focal_y });
  const [side, setSide] = useState<TextSide>(image.text_side === "right" ? "right" : "left");
  const [linked, setLinked] = useState<LinkedTrail>(image.trail_id ? { id: image.trail_id, trail: image.trail ?? null } : null);
  const savedCredit = useMemo(() => creditDraft(image), [image]);
  const [credit, setCredit] = useState<CreditDraft>(savedCredit);
  const [source, setSource] = useState(image.source);
  const upload = image.source === "owner" || image.source === "external";
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pixels = usePixels(image.small_url);

  const draft = useMemo(
    () =>
      photoFromApi({
        ...image,
        alt,
        title: title.trim() || null,
        focal_x: focal.x,
        focal_y: focal.y,
        source,
        author: credit.author.trim(),
        license: draftLicenseName(credit),
        license_url: credit.licenseUrl.trim() || null,
        source_url: credit.sourceUrl.trim() || null,
        trail: linked?.trail ?? null,
        text_side: side,
      }),
    [image, alt, title, focal, source, credit, linked, side],
  );
  const warnings = useMemo(
    () =>
      pixels && pixels !== "loading"
        ? readabilityWarnings(pixels.data, { width: pixels.width, height: pixels.height }, focal.x, focal.y, side)
        : [],
    [pixels, focal, side],
  );
  // When this side fails but the other passes, say so.
  const betterSide = useMemo(() => {
    if (!pixels || pixels === "loading" || warnings.length === 0) return null;
    const ok = readableSide(pixels.data, { width: pixels.width, height: pixels.height }, focal.x, focal.y, side);
    return ok && ok !== side ? ok : null;
  }, [pixels, focal, side, warnings.length]);
  const creditDirty = source !== image.source || !sameDraft(credit, savedCredit);
  const trailDirty = (linked?.id ?? null) !== (image.trail_id ?? null);
  const sideDirty = side !== (image.text_side === "right" ? "right" : "left");
  const dirty =
    alt !== image.alt || title !== (image.title ?? "") || season !== image.season ||
    focal.x !== image.focal_x || focal.y !== image.focal_y || creditDirty || trailDirty || sideDirty;
  const creditIssue = creditDirty
    ? creditDraftProblem(credit, {
        needsSource: source !== "owner",
        needsLicenseUrl: source === "commons" || source === "openverse",
      })
    : null;
  const altMissing = alt.trim().length === 0;

  const pickFocal = (event: MouseEvent<HTMLButtonElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const round = (n: number) => Math.round(Math.min(100, Math.max(0, n)));
    setFocal({ x: round(((event.clientX - box.left) / box.width) * 100), y: round(((event.clientY - box.top) / box.height) * 100) });
  };

  const nudgeFocal = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = event.shiftKey ? 10 : 2;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    setFocal((f) => ({ x: Math.min(100, Math.max(0, f.x + move[0])), y: Math.min(100, Math.max(0, f.y + move[1])) }));
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const saved = await landingHeroAdminApi.update(image.id, {
        alt_text: alt.trim(),
        title: title.trim() || null,
        season,
        focal_x: focal.x,
        focal_y: focal.y,
        ...(trailDirty ? { trail_id: linked?.id ?? null } : {}),
        ...(sideDirty ? { text_side: side } : {}),
        ...(creditDirty
          ? {
              ...(source !== image.source ? { source: source as "owner" | "external" } : {}),
              author: credit.author.trim(),
              license: draftLicenseName(credit),
              license_url: credit.licenseUrl.trim() || null,
              source_url: credit.sourceUrl.trim() || null,
            }
          : {}),
      });
      onSaved(saved);
      toast.success("Photo saved.");
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Couldn't save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={styles.editor} aria-label="Edit photo">
      <div className={styles.editorFields}>
        <div className={ui.field}>
          <label className={ui.label} htmlFor="hero-alt">
            Alt text <span className={styles.required}>(required)</span>
          </label>
          <textarea
            id="hero-alt"
            className={ui.input}
            rows={3}
            maxLength={300}
            value={alt}
            onChange={(e) => setAlt(e.target.value)}
            aria-invalid={altMissing || undefined}
            aria-describedby="hero-alt-hint"
            placeholder="What the photo shows, e.g. Frozen Emerald Lake below snowy peaks at dusk."
          />
          <p id="hero-alt-hint" className={altMissing ? ui.fieldError : ui.hint}>
            {altMissing ? "Add alt text before turning this photo on." : `${alt.length}/300. Describe the scene for screen readers.`}
          </p>
        </div>

        <div className={ui.field}>
          <label className={ui.label} htmlFor="hero-title">Location</label>
          <input
            id="hero-title"
            className={ui.input}
            maxLength={120}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Emerald Lake, Yoho"
          />
          <p className={ui.hint}>Shown with the credit (and as the card&apos;s title when no trail is linked).</p>
        </div>

        <TrailPicker value={linked} onChange={setLinked} />

        <fieldset className={styles.seasonPick}>
          <legend className={ui.label}>Credit</legend>
          {upload ? (
            <div className={ui.segmented}>
              {(["owner", "external"] as const).map((value) => (
                <button key={value} type="button" aria-pressed={source === value} onClick={() => setSource(value)}>
                  {SOURCE_NAMES[value]}
                </button>
              ))}
            </div>
          ) : (
            <p className={ui.hint}>From {SOURCE_NAMES[image.source]}.</p>
          )}
          <CreditFields draft={credit} onChange={setCredit} place={title.trim()} external={source === "external"} />
        </fieldset>

        <fieldset className={styles.seasonPick}>
          <legend className={ui.label}>Text side</legend>
          <div className={ui.segmented}>
            {(["left", "right"] as const).map((value) => (
              <button key={value} type="button" aria-pressed={side === value} onClick={() => setSide(value)}>
                {value === "left" ? "Left" : "Right"}
              </button>
            ))}
          </div>
          <p className={ui.hint}>On desktop, the headline and search sit on this side: pick the photo&apos;s darker half.</p>
        </fieldset>

        <fieldset className={styles.seasonPick}>
          <legend className={ui.label}>Show in</legend>
          <div className={ui.segmented}>
            {SEASON_OPTIONS.map((option) => (
              <button key={option.value} type="button" aria-pressed={season === option.value} onClick={() => setSeason(option.value)}>
                {option.label}
              </button>
            ))}
          </div>
        </fieldset>

        <div className={ui.field}>
          <span className={ui.label} id="hero-focal-label">
            Focal point <span className={styles.muted}>({Math.round(focal.x)}%, {Math.round(focal.y)}%)</span>
          </span>
          <button
            type="button"
            className={styles.focalPicker}
            onClick={pickFocal}
            onKeyDown={nudgeFocal}
            aria-labelledby="hero-focal-label"
            aria-describedby="hero-focal-hint"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- admin-only working copy */}
            <img src={image.medium_url} alt="" />
            <span className={styles.focalMark} style={{ left: `${focal.x}%`, top: `${focal.y}%` }}>
              <Crosshair size={22} aria-hidden="true" />
            </span>
          </button>
          <p id="hero-focal-hint" className={ui.hint}>
            Click the subject (or use the arrow keys). Phones crop the sides around it.
          </p>
        </div>

        {pixels === null && <p className={ui.hint}>Couldn&apos;t read the photo to check its contrast.</p>}
        {warnings.length > 0 && (
          <div className={styles.warning} role="status">
            <AlertTriangle size={16} aria-hidden="true" />
            <ul>
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
              {betterSide && <li>With the text on the {betterSide}, every check passes.</li>}
            </ul>
          </div>
        )}

        {error && <p className={ui.error} role="alert">{error}</p>}
        {creditIssue && <p className={ui.fieldError}>{creditIssue}</p>}
        <div className={ui.row}>
          <button type="button" className={ui.primary} onClick={save} disabled={!dirty || saving || Boolean(creditIssue)}>
            {saving ? "Saving…" : "Save photo"}
          </button>
          {dirty && !saving && <span className={styles.muted}>Unsaved changes</span>}
        </div>
      </div>

      <div className={styles.previews}>
        {previewsFor(side).map((preview) => (
          <HeroPreview
            key={preview.name}
            photo={{ ...draft, position: focalPosition(focal.x, focal.y) }}
            viewport={preview.viewport}
            scrimBackground={preview.background}
            variant={preview.name}
            side={preview.side}
            winter={winter}
          />
        ))}
      </div>
    </section>
  );
}
