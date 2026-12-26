import { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import LayoutClient from "@/components/layout-client";
import { resolveUnsubscribePreference } from "@/coursebuilder/email-preferences";
import {
  getSearchParamValue,
  verifyKitPreferenceLinkLocally,
} from "@/lib/email-preferences";
import { readKnownOnNewsletter } from "@/lib/cohort-updates-stop.server";
import { log } from "@/server/logger";

import { CohortUnsubscribeForm } from "./cohort-unsubscribe-form";
import { UnsubscribeForm } from "./unsubscribe-form";

export const metadata: Metadata = {
  title: "Unsubscribe",
  description: "Unsubscribe from AI Hero emails.",
  robots: "noindex, nofollow",
};

type UnsubscribedProps = {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

/**
 * Asks the reader to confirm the stop. Writes nothing on GET.
 */
const Unsubscribed = async (props: UnsubscribedProps) => {
  const searchParams = await props.searchParams;
  await headers();
  const resolution = resolveUnsubscribePreference(
    getSearchParamValue(searchParams.preference),
  );
  const subscriberId = getSearchParamValue(searchParams.ck_subscriber_id);
  const shKit = getSearchParamValue(searchParams.sh_kit);
  if (resolution.kind === "unknown") {
    // A typo or stale link must never fall back to the newsletter all-stop.
    await log.warn("email-preferences.unknown_preference", {
      source: "unsubscribe-link",
      preference: resolution.raw.slice(0, 100),
      hasKitIdentity: Boolean(subscriberId && shKit),
    });
    return (
      <UnsubscribedMessage
        message="Choose which emails you want to stop."
        managePreferencesHref={
          subscriberId && shKit
            ? `/preferences?${new URLSearchParams({
                ck_subscriber_id: subscriberId,
                sh_kit: shKit,
              }).toString()}`
            : "/preferences"
        }
      />
    );
  }
  if (!subscriberId || !shKit) {
    return (
      <UnsubscribedMessage managePreferencesLabel="Sign in to manage your email preferences" />
    );
  }

  const managePreferencesHref = `/preferences?${new URLSearchParams({
    ck_subscriber_id: subscriberId,
    sh_kit: shKit,
  }).toString()}`;

  // GET only validates. The writes happen in unsubscribeAction on POST, so a
  // link scanner or bot that opens this URL unsubscribes nobody.
  // Only a tampered link is turned away. One that cannot be checked right
  // now still gets the button: an unsubscribe always lands.
  const verification = await verifyKitPreferenceLinkLocally({
    subscriberId,
    shKit,
    source: "unsubscribe-link",
    route: "/unsubscribed",
  });

  if (verification.status === "invalid") {
    redirect("/");
  }

  const identityFields = { ck_subscriber_id: subscriberId, sh_kit: shKit };

  return (
    <LayoutClient withContainer>
      <div className="flex min-h-[calc(100vh-96px)] flex-col p-0">
        <div className="flex grow flex-col items-center justify-center p-5 pb-16 text-center sm:pb-0">
          {resolution.kind === "cohort-updates" ? (
            <CohortUnsubscribeForm
              hiddenFields={{ preference: "cohorts", ...identityFields }}
              onNewsletter={await readKnownOnNewsletter(verification)}
              managePreferencesHref={managePreferencesHref}
            />
          ) : (
            <UnsubscribeForm
              hiddenFields={{ preference: resolution.key, ...identityFields }}
              managePreferencesHref={managePreferencesHref}
            />
          )}
        </div>
      </div>
    </LayoutClient>
  );
};

const UnsubscribedMessage = ({
  message,
  managePreferencesHref = "/preferences",
  managePreferencesLabel = "Manage all email preferences",
}: {
  message?: string;
  managePreferencesHref?: string;
  managePreferencesLabel?: string;
}) => (
  <LayoutClient withContainer>
    <div className="flex min-h-[calc(100vh-96px)] flex-col p-0">
      <div className="flex grow flex-col items-center justify-center p-5 pb-16 text-center sm:pb-0">
        {message && (
          <div className="font-heading max-w-xl pt-4 text-3xl">{message}</div>
        )}
        <Link
          href={managePreferencesHref}
          className="text-primary mt-6 text-sm font-medium hover:underline"
        >
          {managePreferencesLabel}
        </Link>
      </div>
    </div>
  </LayoutClient>
);

export default Unsubscribed;
