/**
 * The landing hero's credit licences, shared by the admin upload form and
 * photo editor (no imports, so node tests can load it).
 */

export type OwnLicense = "all-rights-reserved" | "cc-by-4.0" | "cc-by-sa-4.0" | "cc0";

/**
 * Licences offered for a credit. "other" takes a name typed in; picking one
 * fills in its link, which stays editable.
 */
export type CreditLicense = OwnLicense | "pexels" | "unsplash" | "other";

export const CREDIT_LICENSES: { value: CreditLicense; label: string; name: string; url: string | null }[] = [
  { value: "all-rights-reserved", label: "All rights reserved", name: "All rights reserved", url: null },
  { value: "cc-by-4.0", label: "CC BY 4.0", name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
  { value: "cc-by-sa-4.0", label: "CC BY-SA 4.0", name: "CC BY-SA 4.0", url: "https://creativecommons.org/licenses/by-sa/4.0/" },
  { value: "cc0", label: "CC0 (public domain)", name: "CC0 1.0", url: "https://creativecommons.org/publicdomain/zero/1.0/" },
  { value: "pexels", label: "Pexels License", name: "Pexels License", url: "https://www.pexels.com/license/" },
  { value: "unsplash", label: "Unsplash License", name: "Unsplash License", url: "https://unsplash.com/license" },
  { value: "other", label: "Other", name: "", url: null },
];

/** Which option a saved licence name is: a preset by its name, else "other". */
export function licenseOption(name: string): CreditLicense {
  const trimmed = name.trim().toLowerCase();
  return CREDIT_LICENSES.find((option) => option.value !== "other" && option.name.toLowerCase() === trimmed)?.value ?? "other";
}
