"use client";

import * as React from "react";
import Link from "next/link";

import { unsubscribeAction, type UnsubscribeActionState } from "./actions";
import { AllStopped, STILL_COMES } from "./unsubscribe-form";

/**
 * The confirm step for a link in cohort mail. The first button stops cohort
 * mail only and is what a form without a button name means. The links don't
 * say which cohort the mail was about, so neither does the page.
 */
export function CohortUnsubscribeForm({
  hiddenFields,
  onNewsletter,
  managePreferencesHref,
}: {
  hiddenFields: Record<string, string>;
  /** False also when we can't tell, and then the page doesn't mention it. */
  onNewsletter: boolean;
  managePreferencesHref: string;
}) {
  const [state, formAction, pending] = React.useActionState<
    UnsubscribeActionState,
    FormData
  >(unsubscribeAction, { status: "idle" });

  return (
    <>
      {state.status !== "done" ? (
        <>
          <div className="font-heading max-w-xl pt-4 text-3xl">
            Stop emails about our cohorts?
          </div>
          <p className="text-muted-foreground mt-3 max-w-xl">
            {onNewsletter && "You'll stay on the AI Hero newsletter. "}
            {STILL_COMES}
          </p>
          <form
            action={formAction}
            className="mt-6 flex flex-col items-center gap-3"
          >
            {Object.entries(hiddenFields).map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={value} />
            ))}
            <button
              type="submit"
              disabled={pending}
              className="bg-primary text-primary-foreground rounded-md px-5 py-2 text-sm font-medium disabled:opacity-50"
            >
              Stop these emails
            </button>
            <button
              type="submit"
              name="stop"
              value="all-marketing"
              disabled={pending}
              className="text-muted-foreground hover:text-foreground px-5 py-2 text-sm underline underline-offset-4 disabled:opacity-50"
            >
              Stop all marketing emails
            </button>
          </form>
        </>
      ) : state.stopped === "cohort-updates" ? (
        <>
          <div className="font-heading max-w-xl pt-4 text-3xl">
            You won&apos;t get any more emails about our cohorts.
          </div>
          {onNewsletter && (
            <p className="text-muted-foreground mt-3">
              You&apos;re still on the AI Hero newsletter.
            </p>
          )}
        </>
      ) : (
        <AllStopped />
      )}
      <Link
        href={managePreferencesHref}
        className="text-primary mt-6 text-sm font-medium hover:underline"
      >
        Manage all email preferences
      </Link>
    </>
  );
}
