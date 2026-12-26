"use server";

import { redirect } from "next/navigation";
import {
  DEFAULT_EMAIL_PREFERENCE_KEY,
  resolveUnsubscribePreference,
} from "@/coursebuilder/email-preferences";
import { acceptKitLinkCohortUpdatesStop } from "@/lib/cohort-updates-stop.server";
import {
  acceptKitLinkPreferenceChange,
  getEmailPreferenceDefinition,
  verifyKitPreferenceLinkLocally,
} from "@/lib/email-preferences";

export type UnsubscribeActionState =
  | { status: "idle" }
  | { status: "done"; stopped: "all-marketing" | "cohort-updates" };

const readField = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" && value ? value : undefined;
};

/**
 * The only place /unsubscribed writes. Opening the page changes nothing;
 * pressing the button posts here. Identity is re-validated from the form
 * fields, so nothing is trusted beyond what the server checks itself.
 */
export async function unsubscribeAction(
  _previous: UnsubscribeActionState,
  formData: FormData,
): Promise<UnsubscribeActionState> {
  const subscriberId = readField(formData, "ck_subscriber_id");
  const shKit = readField(formData, "sh_kit");
  const resolution = resolveUnsubscribePreference(
    readField(formData, "preference"),
  );

  // Only a preference we know may write. An unknown one never falls back to
  // the newsletter all-stop.
  if (resolution.kind === "unknown") {
    redirect("/");
  }

  if (!subscriberId || !shKit) {
    redirect("/preferences");
  }

  // Kit stays out of the request: the directory checks the link, and an
  // opt-out that cannot be checked now is queued and still lands.
  const verification = await verifyKitPreferenceLinkLocally({
    subscriberId,
    shKit,
    source: "unsubscribe-link",
    route: "/unsubscribed",
  });

  // A cohort link stops everything only when its second button was pressed.
  // Without that button's own value it is cohort mail and nothing else.
  const stopsAll =
    resolution.kind === "known" ||
    readField(formData, "stop") === "all-marketing";
  if (!stopsAll) {
    const stop = await acceptKitLinkCohortUpdatesStop({
      verification,
      subscriberId,
      shKit,
    });
    if (stop.status === "rejected") {
      redirect("/");
    }
    return { status: "done", stopped: "cohort-updates" };
  }

  const result = await acceptKitLinkPreferenceChange({
    verification,
    subscriberId,
    shKit,
    preference: getEmailPreferenceDefinition(
      resolution.kind === "known"
        ? resolution.key
        : DEFAULT_EMAIL_PREFERENCE_KEY,
    ),
    subscribed: false,
    source: "unsubscribe-link",
  });

  if (result.status === "rejected") {
    redirect("/");
  }

  return { status: "done", stopped: "all-marketing" };
}
