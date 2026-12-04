import { creditLine, type LandingPhoto } from "@/lib/landingPhotos";
import styles from "./page.module.css";

/**
 * The line under the hero for the photo on show: where it is (subtly), then
 * its author and licence, each linked when there's a link. Nothing for
 * Jordan's own built-in photos, which have neither title nor credit.
 */
export default function HeroCredit({ photo }: { photo: LandingPhoto }) {
  const line = creditLine(photo);
  if (!line) return null;
  const { place, author, authorHref, site, siteHref, license, licenseHref } = line;
  return (
    <p className={styles.credit} data-hero-credit-for={photo.src}>
      {place && <span className={styles.creditPlace}>{place}</span>}
      {place && author && <span aria-hidden="true"> · </span>}
      {author && (
        <>
          Photo:{" "}
          {authorHref ? (
            <a href={authorHref} target="_blank" rel="noopener noreferrer">
              {author}
            </a>
          ) : (
            author
          )}
          {site && (
            <>
              {" on "}
              {siteHref ? (
                <a href={siteHref} target="_blank" rel="noopener noreferrer">
                  {site}
                </a>
              ) : (
                site
              )}
            </>
          )}
          {license && (
            <>
              ,{" "}
              {licenseHref ? (
                <a href={licenseHref} target="_blank" rel="noopener noreferrer license">
                  {license}
                </a>
              ) : (
                license
              )}
            </>
          )}
        </>
      )}
    </p>
  );
}
