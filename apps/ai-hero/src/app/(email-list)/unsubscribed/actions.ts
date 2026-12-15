"use server";

import { redirect } from "next/navigation";
import { resolveUnsubscribePreference } from "@/coursebuilder/email-preferences";
import {
  acceptKitLinkPreferenceChange,
  getEmailPreferenceDefinition,
  verifyKitPreferenceLinkLocally,
} from "@/lib/email-preferences";

export type UnsubscribeActionState = { status: "idle" | "done" };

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

  // Only a known preference may write. Unknown or cohort values never fall
  // back to the newsletter all-stop.
  if (resolution.kind !== "known") {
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
  const result = await acceptKitLinkPreferenceChange({
    verification,
    subscriberId,
    shKit,
    preference: getEmailPreferenceDefinition(resolution.key),
    subscribed: false,
    source: "unsubscribe-link",
  });

  if (result.status === "rejected") {
    redirect("/");
  }

  return { status: "done" };
}
