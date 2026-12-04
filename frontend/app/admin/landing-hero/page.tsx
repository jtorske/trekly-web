"use client";

import { useCallback, useEffect, useMemo, useState, type DragEvent } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, GripVertical, Plus, Trash2 } from "lucide-react";
import ui from "@/components/ui.module.css";
import { ApiError } from "@/lib/api";
import {
  landingHeroAdminApi,
  moveItem,
  tabImages,
  type AdminHeroImage,
  type AdminHeroState,
  type HeroSeason,
} from "@/lib/landingHeroAdminApi";
import { toast } from "@/lib/toast";
import AdminFrame from "../AdminFrame";
import ConfirmDialog from "../ConfirmDialog";
import admin from "../admin.module.css";
import AddPhotosDialog from "./AddPhotosDialog";
import PhotoEditor from "./PhotoEditor";
import styles from "./page.module.css";

const SEASONS: { value: HeroSeason; label: string }[] = [
  { value: "winter", label: "Winter" },
  { value: "summer", label: "Summer" },
];

const SEASON_LABEL = { winter: "Winter", summer: "Summer", all: "Both seasons" } as const;

function message(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function SettingsForm({ state, season, onSaved }: { state: AdminHeroState; season: HeroSeason; onSaved: () => void }) {
  const current = state.settings[season];
  const [seconds, setSeconds] = useState(String(current.interval_ms / 1000));
  const [fade, setFade] = useState(String(current.transition_ms / 1000));
  const [rotate, setRotate] = useState(current.rotate);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const intervalMs = Math.round(Number(seconds) * 1000);
  const fadeMs = Math.round(Number(fade) * 1000);
  const valid = intervalMs >= 3000 && intervalMs <= 30000 && fadeMs >= 200 && fadeMs <= 3000;
  const dirty = intervalMs !== current.interval_ms || fadeMs !== current.transition_ms || rotate !== current.rotate;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await landingHeroAdminApi.saveSettings(season, { interval_ms: intervalMs, transition_ms: fadeMs, rotate });
      toast.success(`${SEASON_LABEL[season]} rotation settings saved.`);
      onSaved();
    } catch (e) {
      setError(message(e, "Couldn't save the settings."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`${admin.card} ${styles.settings}`}>
      <h2 className={admin.cardTitle}>Rotation</h2>
      <div>
        <label className={styles.switchRow}>
          <input type="checkbox" role="switch" checked={rotate} onChange={(e) => setRotate(e.target.checked)} />
          Rotate photos
        </label>
        <p className={ui.hint}>Off: one photo per visit, no crossfade.</p>
      </div>
      <div className={styles.settingsRow}>
        <div className={ui.field}>
          <label className={ui.label} htmlFor="hero-interval">Each photo shows for</label>
          <span className={`${ui.inline} ${styles.unit}`}>
            <input id="hero-interval" className={`${ui.input} ${styles.number}`} type="number" min={3} max={30} step={0.5}
              value={seconds} onChange={(e) => setSeconds(e.target.value)} disabled={!rotate} /> seconds
          </span>
        </div>
        <div className={ui.field}>
          <label className={ui.label} htmlFor="hero-fade">Crossfade</label>
          <span className={`${ui.inline} ${styles.unit}`}>
            <input id="hero-fade" className={`${ui.input} ${styles.number}`} type="number" min={0.2} max={3} step={0.1}
              value={fade} onChange={(e) => setFade(e.target.value)} disabled={!rotate} /> seconds
          </span>
        </div>
      </div>
      {!valid && <p className={ui.fieldError}>Between 3 and 30 seconds per photo, and a 0.2 to 3 second crossfade.</p>}
      {error && <p className={ui.error}>{error}</p>}
      <button type="button" className={ui.secondary} onClick={save} disabled={!dirty || !valid || saving}>
        {saving ? "Saving…" : "Save settings"}
      </button>
    </div>
  );
}

function RotationCard({
  image,
  index,
  count,
  selected,
  onSelect,
  onMove,
  onToggle,
  onRemove,
  dragProps,
}: {
  image: AdminHeroImage;
  index: number;
  count: number;
  selected: boolean;
  onSelect: () => void;
  onMove: (to: number) => void;
  onToggle: (active: boolean) => void;
  onRemove: () => void;
  dragProps: Record<string, unknown>;
}) {
  const needsAlt = !image.alt.trim();
  return (
    <li className={styles.card} data-selected={selected || undefined} data-off={!image.active || undefined} {...dragProps}>
      <span className={styles.grip} aria-hidden="true">
        <GripVertical size={18} />
      </span>
      <button type="button" className={styles.cardThumb} onClick={onSelect} aria-label={`Edit photo ${index + 1}`}>
        {/* eslint-disable-next-line @next/next/no-img-element -- admin thumbnail */}
        <img src={image.small_url} alt="" style={{ objectPosition: `${image.focal_x}% ${image.focal_y}%` }} />
      </button>
      <div className={styles.cardBody}>
        <button type="button" className={styles.cardTitle} onClick={onSelect}>
          {index + 1}. {image.title || "No location yet"}
        </button>
        <span className={styles.muted}>
          {image.author} · {image.license}
          {image.season === "all" && " · both seasons"}
        </span>
        {needsAlt && <span className={ui.badgeWarn}>Needs alt text</span>}
      </div>
      <div className={styles.cardActions}>
        <label className={styles.switchRow} title={needsAlt ? "Add alt text first" : undefined}>
          <input
            type="checkbox"
            role="switch"
            checked={image.active}
            disabled={needsAlt && !image.active}
            onChange={(e) => onToggle(e.target.checked)}
            aria-label={`Show photo ${index + 1} on the landing page`}
          />
          {image.active ? "On" : "Off"}
        </label>
        <button type="button" className={ui.ghost} onClick={() => onMove(index - 1)} disabled={index === 0}
          aria-label={`Move photo ${index + 1} earlier`}>
          <ArrowUp size={16} />
        </button>
        <button type="button" className={ui.ghost} onClick={() => onMove(index + 1)} disabled={index === count - 1}
          aria-label={`Move photo ${index + 1} later`}>
          <ArrowDown size={16} />
        </button>
        <button type="button" className={ui.ghost} onClick={onRemove} aria-label={`Remove photo ${index + 1}`}>
          <Trash2 size={16} />
        </button>
      </div>
    </li>
  );
}

function LandingHeroAdmin() {
  const [state, setState] = useState<AdminHeroState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [season, setSeason] = useState<HeroSeason>("winter");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<AdminHeroImage | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);

  const [nonce, setNonce] = useState(0);
  const load = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    let live = true;
    landingHeroAdminApi
      .state()
      .then((loaded) => {
        if (!live) return;
        setState(loaded);
        setLoadError(null);
      })
      .catch((e) => live && setLoadError(message(e, "Couldn't load the landing hero.")));
    return () => {
      live = false;
    };
  }, [nonce]);

  const images = useMemo(() => (state ? tabImages(state.images, season) : []), [state, season]);
  const selected = images.find((image) => image.id === selectedId) ?? null;
  const max = state?.max_per_season ?? 8;
  const live = images.filter((image) => image.active).length;

  const replace = (image: AdminHeroImage) =>
    setState((s) => s && { ...s, images: s.images.map((i) => (i.id === image.id ? image : i)) });

  const reorder = async (from: number, to: number) => {
    const next = moveItem(images, from, to);
    if (next === images) return;
    const order = new Map(next.map((image, i) => [image.id, i]));
    setState((s) => s && { ...s, images: s.images.map((i) => (order.has(i.id) ? { ...i, sort_order: order.get(i.id)! } : i)) });
    try {
      await landingHeroAdminApi.reorder(season, next.map((image) => image.id));
    } catch (e) {
      toast.error(message(e, "Couldn't save the new order."));
      load();
    }
  };

  const toggle = async (image: AdminHeroImage, active: boolean) => {
    replace({ ...image, active });
    try {
      replace(await landingHeroAdminApi.update(image.id, { active }));
    } catch (e) {
      replace(image);
      toast.error(message(e, "Couldn't change that."));
    }
  };

  const dragProps = (index: number) => ({
    draggable: true,
    onDragStart: (event: DragEvent) => {
      setDragFrom(index);
      event.dataTransfer.effectAllowed = "move";
    },
    onDragOver: (event: DragEvent) => {
      if (dragFrom !== null) event.preventDefault();
    },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      if (dragFrom !== null) void reorder(dragFrom, index);
      setDragFrom(null);
    },
    onDragEnd: () => setDragFrom(null),
    "data-dragging": dragFrom === index || undefined,
  });

  if (loadError) {
    return (
      <div className={admin.card}>
        <p className={ui.error}>{loadError}</p>
        <button type="button" className={ui.secondary} onClick={load}>Try again</button>
      </div>
    );
  }
  if (!state) return <div className={`${ui.skeleton} ${styles.loading}`} aria-busy="true" />;

  return (
    <div className={styles.layout}>
      <p className={styles.intro}>
        Pick the photos that rotate behind the <Link href="/">landing page</Link>{" "}
        headline. Winter&apos;s set shows from
        Nov 15 to Apr 15, summer&apos;s the rest of the year; &quot;both seasons&quot; photos show in each. An empty set
        falls back to the built-in photos. Changes appear on the live page on the next visit.
      </p>

      <div className={`${ui.segmented} ${styles.seasonTabs}`} role="tablist" aria-label="Season">
        {SEASONS.map((option) => {
          const count = tabImages(state.images, option.value).length;
          return (
            <button
              key={option.value}
              type="button"
              role="tab"
              aria-selected={season === option.value}
              onClick={() => {
                setSeason(option.value);
                setSelectedId(null);
              }}
            >
              {option.label} <span className={styles.muted}>{count}/{max}</span>
            </button>
          );
        })}
      </div>

      <div className={styles.columns}>
        <div className={admin.card}>
          <div className={admin.cardHead}>
            <h2 className={admin.cardTitle}>
              {SEASON_LABEL[season]} rotation <span className={styles.muted}>· {live} on</span>
            </h2>
            <button type="button" className={ui.primary} onClick={() => setAdding(true)} disabled={images.length >= max}>
              <Plus size={16} aria-hidden="true" /> Add photos
            </button>
          </div>
          {images.length === 0 ? (
            <p className={styles.muted}>No photos yet: the landing page shows its built-in {season} photos.</p>
          ) : (
            <ol className={styles.cards} aria-label={`${SEASON_LABEL[season]} rotation, in order`}>
              {images.map((image, index) => (
                <RotationCard
                  key={image.id}
                  image={image}
                  index={index}
                  count={images.length}
                  selected={image.id === selectedId}
                  onSelect={() => setSelectedId(image.id)}
                  onMove={(to) => void reorder(index, to)}
                  onToggle={(active) => void toggle(image, active)}
                  onRemove={() => setRemoving(image)}
                  dragProps={dragProps(index)}
                />
              ))}
            </ol>
          )}
          {images.length > 0 && live === 0 && (
            <p className={ui.hint}>None are on, so the landing page still shows the built-in photos.</p>
          )}
        </div>
        <SettingsForm
          key={`${season}:${JSON.stringify(state.settings[season])}`}
          state={state}
          season={season}
          onSaved={load}
        />
      </div>

      {selected ? (
        <PhotoEditor
          key={selected.id}
          image={selected}
          winter={season === "winter"}
          onSaved={(image) => {
            replace(image);
            if (image.season !== season && image.season !== "all") setSelectedId(null);
          }}
        />
      ) : (
        images.length > 0 && <p className={styles.muted}>Select a photo to edit its alt text, location, credit and focal point.</p>
      )}

      {adding && (
        <AddPhotosDialog
          season={season}
          room={max - images.length}
          onAdded={(image) => {
            setState((s) => s && { ...s, images: [...s.images, image] });
            setSelectedId(image.id);
          }}
          onClose={() => setAdding(false)}
        />
      )}
      {removing && (
        <ConfirmDialog
          confirmation={{
            title: "Remove this photo?",
            body: `"${removing.title || "This photo"}" by ${removing.author} leaves the rotation and its files are deleted. You can add it again later.`,
            confirm: "Remove photo",
            reason: false,
            danger: true,
          }}
          onConfirm={async () => {
            await landingHeroAdminApi.remove(removing.id);
            setState((s) => s && { ...s, images: s.images.filter((i) => i.id !== removing.id) });
            if (selectedId === removing.id) setSelectedId(null);
            toast.success("Photo removed.");
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  );
}

export default function LandingHeroAdminPage() {
  return (
    <AdminFrame title="Landing hero">
      <LandingHeroAdmin />
    </AdminFrame>
  );
}
