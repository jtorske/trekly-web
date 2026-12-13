import { creditLine, type LandingPhoto } from "@/lib/landingPhotos";
import styles from "./page.module.css";

/**
 * The credit for the photo on show: its author and licence, each linked when
 * there's a link. At the foot (a photo linked to a trail, whose card names
 * the trail) it reads "Place · Photo: author, licence" in small text; in the
 * card of a photo with no trail (`inCard`), the place is the card's title
 * and the credit sits under it. Nothing for Jordan's own built-in photos,
 * which have neither place nor credit.
 */
export default function HeroCredit({ photo, inCard = false }: { photo: LandingPhoto; inCard?: boolean }) {
  const line = creditLine(photo);
  if (!line) return null;
  const { place, author, authorHref, site, siteHref, license, licenseHref } = line;
  const credit = author && (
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
  );

  if (inCard) {
    return (
      <>
        {place && <span className={styles.cardName}>{place}</span>}
        {credit && (
          <span className={styles.cardCredit} data-hero-credit-for={photo.src}>
            {credit}
          </span>
        )}
      </>
    );
  }
  return (
    <p className={styles.credit} data-hero-credit-for={photo.src}>
      {place && <span className={styles.creditPlace}>{place}</span>}
      {place && author && <span aria-hidden="true"> · </span>}
      {credit}
    </p>
  );
}
