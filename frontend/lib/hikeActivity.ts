/**
 * What a logged outing was (hike_logs.activity_type). Null and "hike" both
 * read as a plain hike, which shows no label; the winter types show one on
 * posts and the profile.
 */
export type ActivityType = "hike" | "winter_hike" | "snowshoe" | "xc_ski";

export const ACTIVITY_OPTIONS: { value: ActivityType; label: string }[] = [
  { value: "hike", label: "Hike" },
  { value: "winter_hike", label: "Winter hike" },
  { value: "snowshoe", label: "Snowshoe" },
  { value: "xc_ski", label: "Cross-country ski" },
];

/** The label shown on posts and the profile; null for a plain hike. */
export function activityLabel(type: ActivityType | null | undefined): string | null {
  if (!type || type === "hike") return null;
  return ACTIVITY_OPTIONS.find((option) => option.value === type)?.label ?? null;
}

/** What to send for the dialog's choice: a plain hike is stored as null. */
export function activityToSave(choice: ActivityType): ActivityType | null {
  return choice === "hike" ? null : choice;
}

export function activityChoice(saved: ActivityType | null | undefined): ActivityType {
  return saved ?? "hike";
}
