"use client";

import { useId } from "react";
import ui from "@/components/ui.module.css";
import { creditLine, httpUrl, sourceSite } from "@/lib/landingPhotos";
import { CREDIT_LICENSES, licenseOption, type CreditLicense } from "@/lib/landingHeroAdminApi";
import styles from "./page.module.css";

export interface CreditDraft {
  author: string;
  license: CreditLicense;
  /** Used when license is "other". */
  licenseName: string;
  licenseUrl: string;
  sourceUrl: string;
}

/** A saved credit as an editable draft: a preset licence by its name, else "Other" with the name kept. */
export function creditDraft(credit: { author: string; license: string; license_url: string | null; source_url: string | null }): CreditDraft {
  const license = licenseOption(credit.license);
  return {
    author: credit.author,
    license,
    licenseName: license === "other" ? credit.license : "",
    licenseUrl: credit.license_url ?? "",
    sourceUrl: credit.source_url ?? "",
  };
}

export function draftLicenseName(draft: CreditDraft): string {
  return draft.license === "other"
    ? draft.licenseName.trim()
    : CREDIT_LICENSES.find((option) => option.value === draft.license)!.name;
}

/**
 * What's missing before the credit can be saved, or null. Mirrors the
 * backend's credit_problem (app/landing_hero.py).
 */
export function creditDraftProblem(draft: CreditDraft, { needsSource, needsLicenseUrl }: { needsSource: boolean; needsLicenseUrl: boolean }): string | null {
  if (!draft.author.trim()) return "Add the photographer's name.";
  if (!draftLicenseName(draft)) return "Name the licence.";
  for (const url of [draft.licenseUrl, draft.sourceUrl]) {
    if (url.trim() && !httpUrl(url.trim())) return "Links must start with http:// or https://.";
  }
  if (needsSource && !draft.sourceUrl.trim()) return "Add the link to the photo's page.";
  if (needsLicenseUrl && !draft.licenseUrl.trim()) return "Add the licence link.";
  return null;
}

/**
 * Author, licence (presets fill in their link), licence link and the
 * photo's page, with the credit line previewed as the landing page shows it.
 */
export default function CreditFields({
  draft,
  onChange,
  place,
  external,
  disabled,
}: {
  draft: CreditDraft;
  onChange: (draft: CreditDraft) => void;
  /** The location, for the preview. */
  place: string;
  /** A photo from another source: the line says "on <site>". */
  external: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  const set = (changes: Partial<CreditDraft>) => onChange({ ...draft, ...changes });
  const pickLicense = (value: CreditLicense) => {
    const option = CREDIT_LICENSES.find((o) => o.value === value)!;
    set({ license: value, licenseUrl: value === "other" ? draft.licenseUrl : option.url ?? "" });
  };
  const site = sourceSite(draft.sourceUrl.trim());
  const preview = creditLine({
    src: "",
    title: place,
    credit: {
      author: draft.author,
      license: draftLicenseName(draft),
      licenseHref: draft.licenseUrl.trim(),
      href: draft.sourceUrl.trim(),
      site: external ? site : null,
    },
  });

  return (
    <div className={styles.creditFields}>
      <div className={ui.field}>
        <label className={ui.label} htmlFor={`${id}-author`}>Author</label>
        <input
          id={`${id}-author`}
          className={ui.input}
          maxLength={200}
          value={draft.author}
          onChange={(e) => set({ author: e.target.value })}
          placeholder="The photographer's name"
          disabled={disabled}
        />
      </div>
      <div className={ui.field}>
        <label className={ui.label} htmlFor={`${id}-license`}>Licence</label>
        <select
          id={`${id}-license`}
          className={ui.input}
          value={draft.license}
          onChange={(e) => pickLicense(e.target.value as CreditLicense)}
          disabled={disabled}
        >
          {CREDIT_LICENSES.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </div>
      {draft.license === "other" && (
        <div className={ui.field}>
          <label className={ui.label} htmlFor={`${id}-license-name`}>Licence name</label>
          <input
            id={`${id}-license-name`}
            className={ui.input}
            maxLength={80}
            value={draft.licenseName}
            onChange={(e) => set({ licenseName: e.target.value })}
            placeholder="e.g. Pixabay Content License"
            disabled={disabled}
          />
        </div>
      )}
      <div className={ui.field}>
        <label className={ui.label} htmlFor={`${id}-license-url`}>Licence URL</label>
        <input
          id={`${id}-license-url`}
          className={ui.input}
          type="url"
          inputMode="url"
          maxLength={500}
          value={draft.licenseUrl}
          onChange={(e) => set({ licenseUrl: e.target.value })}
          placeholder="https://"
          disabled={disabled}
        />
      </div>
      <div className={ui.field}>
        <label className={ui.label} htmlFor={`${id}-source-url`}>Source URL</label>
        <input
          id={`${id}-source-url`}
          className={ui.input}
          type="url"
          inputMode="url"
          maxLength={500}
          value={draft.sourceUrl}
          onChange={(e) => set({ sourceUrl: e.target.value })}
          placeholder="https://www.pexels.com/photo/…"
          disabled={disabled}
        />
        <p className={ui.hint}>
          The photo&apos;s own page{external && site ? `; the credit names the site: ${site}` : ""}.
        </p>
      </div>
      {preview?.author && (
        <p className={styles.creditPreview}>
          <span className={styles.muted}>Shows as: </span>
          {preview.place && `${preview.place} · `}Photo: {preview.author}
          {preview.site && ` on ${preview.site}`}
          {preview.license && `, ${preview.license}`}
        </p>
      )}
    </div>
  );
}
