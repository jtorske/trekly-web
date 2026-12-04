import type { Metadata } from "next";
import Link from "next/link";
import styles from "@/components/LegalPage.module.css";

export const metadata: Metadata = {
  title: "Privacy Policy",
  alternates: { canonical: "/privacy" },
  description: "Trekly's Privacy Policy: what we collect when you plan hikes, track trails and share trips, how it's used and stored, and the choices and controls you have.",
};

const CONTACT_EMAIL = "treklyusersupport@gmail.com";

export default function PrivacyPage() {
  return (
    <main className={styles.page}>
      <article className={styles.sheet}>
        <h1 className={styles.title}>Privacy Policy</h1>
        <p className={styles.updated}>Last updated: December 1, 2026</p>
        <p className={styles.summary}>
          Trekly collects only what it needs to run your account, your trip plans, and your permit
          alerts. It does not sell your personal information or show you ads based on it.
        </p>

        <h2>Who we are</h2>
        <p>
          Trekly is a hiking and backpacking web app operated by Jordan Torske in Calgary, Alberta,
          Canada (&ldquo;Trekly,&rdquo; &ldquo;we,&rdquo; &ldquo;us&rdquo;). You can contact us about
          privacy at <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
        </p>

        <h2>Information we collect</h2>
        <h3>Information you give us</h3>
        <ul>
          <li>
            <strong>Account details:</strong> your email address and password when you sign up with
            email. Passwords are stored hashed by our authentication provider; we never see them in
            plain text.
          </li>
          <li>
            <strong>Google sign-in:</strong>{" "}if you choose &ldquo;Sign in with Google,&rdquo; Google
            shares your name, email address, and profile picture with us. We don&apos;t receive your
            Google password or access to your Google account.
          </li>
          <li>
            <strong>Profile:</strong> your display name, profile picture, and anything else you add
            to your profile.
          </li>
          <li>
            <strong>Photos:</strong> any photos you upload.
          </li>
          <li>
            <strong>Trip and gear data:</strong> trails you save, trip plans, gear lists, and
            loadouts you create.
          </li>
          <li>
            <strong>Permit alerts:</strong> the campsites, dates, and party details you ask us to
            watch, and the email address we send alerts to.
          </li>
          <li>
            <strong>Messages to us:</strong> anything you send when you contact us.
          </li>
        </ul>

        <h3>Information collected automatically</h3>
        <ul>
          <li>
            <strong>Technical data:</strong> IP address, browser type, and pages visited, collected
            in standard server logs by our hosting providers.
          </li>
          <li>
            <strong>Visit streak:</strong>{" "}when you&apos;re signed in, the date of your most recent
            visit and your current and longest streak. We don&apos;t keep a history of your visits.
            Your browser&apos;s time zone is used to work out the date and isn&apos;t stored.
          </li>
          <li>
            <strong>Cookies and local storage:</strong> used to keep you signed in and remember your
            settings.
          </li>
        </ul>
        <p>
          We don&apos;t currently use analytics, advertising trackers, or your device&apos;s
          location. If that changes, we&apos;ll update this policy first.
        </p>
        <p>
          You can use much of Trekly without an account. We only collect account information when
          you choose to sign up.
        </p>

        <h2>How we use your information</h2>
        <ul>
          <li>To create and secure your account and sign you in.</li>
          <li>To save and show your trails, trip plans, and gear.</li>
          <li>
            To check reservation availability and email you when a campsite you&apos;re watching
            opens up.
          </li>
          <li>To send service messages, such as sign-up confirmation and password resets.</li>
          <li>To fix bugs, prevent abuse, and improve Trekly.</li>
          <li>
            To check what you post against our{" "}
            <Link href="/guidelines">Community Guidelines</Link>{" "}(see Content moderation below).
          </li>
          <li>To respond to you when you contact us.</li>
        </ul>
        <p>
          We don&apos;t send marketing emails or newsletters. We only email you about your account
          and the alerts you set up.
        </p>

        <h2>Content moderation</h2>
        <p>
          To keep Trekly safe, text and photos you post (hike notes and photos, Activity posts,
          comments, your bio and your profile photo) are checked by an automated moderation
          service, OpenAI&apos;s moderation API, when you post or edit them. The service returns
          scores for categories such as harassment, hate, sexual content and violence. We keep
          those scores with the item so our administrator can review it.
        </p>
        <ul>
          <li>
            Only the content itself is sent for checking, not your name, username or email
            address. OpenAI doesn&apos;t use it to train its models.
          </li>
          <li>
            If the check flags something, it&apos;s held for a person to review. You still see it,
            marked &ldquo;being reviewed,&rdquo; but nobody else does until it&apos;s approved.
            Nothing is removed by the automated check alone.
          </li>
          <li>
            When you report something, we record who reported it, the reason and any details you
            add. The person you report is never told who you are. We also use your account&apos;s
            age and whether your email is confirmed to decide whether a report counts toward
            hiding content automatically.
          </li>
          <li>
            Our administrator reviews held and reported content and may approve it, hide it, warn
            you, or suspend or close your account. We email you if something you posted is hidden,
            with the reason and how to appeal.
          </li>
          <li>
            If content appears to involve the sexual exploitation of a child, we keep it and the
            related account information, lock the account, and report it to Cybertip.ca and the
            police, as Canadian law requires.
          </li>
        </ul>

        <h2>What other users can see</h2>
        <p>
          Trekly profiles are public by default, so other people can see your profile at its
          profile link. You choose what appears on it in Settings → Privacy:
        </p>
        <ul>
          <li>
            Shown even when your profile is private: your username, display name, and profile
            picture.
          </li>
          <li>
            Shown whenever your profile is public, and to followers you&apos;ve approved while
            it&apos;s private: your bio and the month you joined.
          </li>
          <li>
            Public by default, and you can hide each one: your Trail Journal and badges, rank, gear
            and loadouts, and saved trails.
          </li>
          <li>
            Private by default, and you can choose to show them: your trip plans, your home province or territory (or that you live outside Canada), and your visit streak. Public trip plans
            show where and when you&apos;ll be on a trail, so think carefully before sharing them.
          </li>
          <li>
            Always private: your email address, your permit alerts, and anything not listed above.
          </li>
        </ul>
        <p>
          You can make your whole profile private at any time, hide the dates of your hikes, and
          choose whether search engines can show your profile (off by default). Changes take effect
          right away. If you also turn on Show me in community features (off by default), the trail
          pages for trails you&apos;ve hiked can show your username, display name and profile
          picture, plus any notes and photos you&apos;ve added to those hikes, without dates if
          you&apos;ve chosen to hide them. Other users can report a trip note they believe breaks our Terms of Use. If
          you joined Trekly before public profiles were introduced, your profile
          stays private until you change your settings.
        </p>
        <p>
          Other signed-in users can follow you. If your profile is public, they follow you right
          away. If it&apos;s private, they send a request, and only followers you approve can see
          your bio and the sections you&apos;ve chosen to show; everything else stays private. Your
          follower and following counts appear on your profile. Anyone who can see your profile can
          also see who follows you and who you follow (username, display name and profile picture
          only), unless you turn on Hide my followers and following lists (off by default). You can
          remove a follower at any time, and they aren&apos;t told. If you make a private profile
          public, any waiting requests are approved.
        </p>
        <p>
          Signed-in users can search for other hikers by username or display name. A public profile
          always appears in search. A private profile appears only if you turn on Let people find me
          in search (off by default), and then only with your username, display name and profile
          picture, so people can ask to follow you. When your profile is public, or for followers
          you&apos;ve approved, a result can also show what your profile already shows them: your
          rank, your home province, and how many trails you&apos;ve both hiked (only if they can see
          your Trail Journal). Results are ordered by
          who they follow and what you have in common, using only what they can see. If you&apos;ve
          turned on Show me in community features, Trekly may also suggest you on the Activity page
          to hikers from your home province (if you show it) or who&apos;ve hiked the same trails.
          Profiles we&apos;ve hidden and accounts without a username never appear in search or
          suggestions. We don&apos;t save your searches, though like any request they can appear
          briefly in our hosting providers&apos; server logs.
        </p>
        <p>
          If you turn on Share my activity in the feed (off by default), hikes you choose to share,
          and the milestones and ranks they earn, appear on the Activity page with your username,
          display name and profile picture, plus the note and photo on that hike, without dates if
          you&apos;ve chosen to hide them. Trip plans, alerts and future dates are never shared.
          Turning it off hides your posts right away, and you can delete any post. Other users can
          give a post a high five or report it; a report includes the post. Signed-in users who can
          see a post can also comment on it. Your comments show with your username, display name and
          profile picture to anyone who can see that post, even if your profile is private. You can
          edit or delete your comments at any time, and a post&apos;s author can delete comments on
          their post or turn comments off. Comments are checked by our automated moderation like
          other content. If you and another user have blocked each other, neither of you sees the
          other&apos;s comments. We order your Activity
          feed using trails you&apos;ve hiked or saved, places on your radar and your home province;
          this is used only for your own feed and is never shown to others.
        </p>
        <p>
          Trekly shows you notifications in the app when someone follows you, asks to follow you,
          approves your request to follow them, gives one of your posts a high five, comments on
          your post, replies to your comment, or mentions you in a comment on a post you can see. A
          notification shows the other person&apos;s username, display name and profile picture,
          and only you can see your notifications. If someone takes back what they did, for example
          by unfollowing you or taking back a high five, its notification is removed. You can turn
          off each type in Settings → Notifications. We don&apos;t send notifications by email or
          push. They&apos;re kept for 180 days, and deleted with your account.
        </p>
        <p>
          Other signed-in users can report a profile they believe breaks our Terms of Use. A report
          includes the profile, the trip note or comment if one was reported, the reason and any details
          given, and the reporter&apos;s account so we can follow up. It&apos;s sent only to us, and
          we never tell the reported person who reported them.
        </p>

        <h2>Service providers</h2>
        <p>
          We share information only with providers that help run Trekly, and only what they need:
        </p>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th scope="col">Provider</th>
                <th scope="col">What it does</th>
                <th scope="col">Data involved</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Supabase</td>
                <td>Accounts, sign-in, database, photo storage, and account emails</td>
                <td>Account, profile, photos, trip and gear data, email address</td>
              </tr>
              <tr>
                <td>Vercel</td>
                <td>Hosts the website</td>
                <td>Technical data, server logs</td>
              </tr>
              <tr>
                <td>Render</td>
                <td>Hosts the Trekly API</td>
                <td>Technical data, app data</td>
              </tr>
              <tr>
                <td>GitHub</td>
                <td>Runs the scheduled permit alert checks</td>
                <td>Alert details, email address for alerts</td>
              </tr>
              <tr>
                <td>OpenAI</td>
                <td>Automated moderation of posts, notes, comments, bios and photos</td>
                <td>The text or photo being checked</td>
              </tr>
              <tr>
                <td>Google</td>
                <td>&ldquo;Sign in with Google&rdquo; (only if you use it)</td>
                <td>Name, email, profile picture</td>
              </tr>
              <tr>
                <td>Open-Meteo</td>
                <td>Weather forecasts and snow conditions on trail pages</td>
                <td>
                  Your browser sends your IP address and the trail&apos;s coordinates; no account data
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          Some of these providers store data outside Canada, including in the United States, where
          it may be accessible to authorities under local law. We may also disclose information if
          required by law, or to protect the safety of users or the public.
        </p>
        <p>
          Trekly is not affiliated with Parks Canada. When we check campsite availability for your
          alerts, we don&apos;t send Parks Canada your personal information.
        </p>

        <h2>How long we keep it</h2>
        <p>
          We keep your information while your account is active. If you delete your account, we
          delete your personal information, including your photos, within 30 days, except where we
          need to keep it longer for legal reasons. Our hosting providers keep server logs for a
          limited time under their own retention policies. Moderation records about content you
          posted (scores, reports and decisions) are deleted with your account, except where
          the law requires us to keep them, such as material reported to the police.
          Reports you sent about others are deleted with your account too. Your comments are deleted
          with your account, along with any replies to them.
        </p>

        <h2>Your choices and rights</h2>
        <p>You can:</p>
        <ul>
          <li>View and edit your profile and saved data in the app.</li>
          <li>
            Choose what&apos;s public on your profile, or make it fully private, in Settings →
            Privacy.
          </li>
          <li>Stop any permit alert at any time.</li>
          <li>Ask for a copy of your personal information, or ask us to correct it.</li>
          <li>Delete your account at any time from within the app.</li>
          <li>
            Contact us at <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>{" "}with any other
            privacy request.
          </li>
        </ul>
        <p>
          We&apos;ll respond within 30 days. If you&apos;re not satisfied with our answer, you can
          contact the{" "}
          <a href="https://www.priv.gc.ca/" target="_blank" rel="noopener noreferrer">
            Office of the Privacy Commissioner of Canada
          </a>
          .
        </p>

        <h2>Security</h2>
        <p>
          We use encryption in transit (HTTPS), hashed passwords, and access controls on our
          database. No system is perfectly secure, so please use a strong, unique password.
        </p>
        <p>
          Trekly&apos;s administrator can view account information, such as your email address,
          sign-in history, and activity counts, only to provide support, review reports, and keep
          Trekly secure. Every administrative action is recorded in an audit log.
        </p>

        <h2>Children</h2>
        <p>
          Trekly is not intended for children under 13. We don&apos;t knowingly collect information
          from them. If you believe a child has given us information, contact us and we&apos;ll
          delete it.
        </p>

        <h2>Changes to this policy</h2>
        <p>
          If we make significant changes, we&apos;ll update the date above and notify you by email
          or in the app before they take effect.
        </p>

        <h2>Contact</h2>
        <p>
          Jordan Torske, Trekly &mdash; <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>{" "}
          &mdash; Calgary, Alberta, Canada
        </p>

        <p className={styles.related}>
          See also our <Link href="/terms">Terms of Use</Link>.
        </p>
      </article>
    </main>
  );
}
