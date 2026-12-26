"use client";

import * as React from "react";
import Link from "next/link";

import { unsubscribeAction, type UnsubscribeActionState } from "./actions";

/** True whichever button is pressed: these go out from this app. */
export const STILL_COMES =
  "Login, purchase and team emails still come. So do reminders for a class you've joined.";

/** What everybody reads once all marketing mail is stopped. */
export function AllStopped() {
  return (
    <>
      <div className="font-heading max-w-xl pt-4 text-3xl">
        You won&apos;t get any more marketing emails from AI Hero.
      </div>
      <p className="text-muted-foreground mt-3">{STILL_COMES}</p>
    </>
  );
}

/**
 * The confirm step for /unsubscribed. Shows the question until the button is
 * pressed, then the confirmation copy once the server action has written. The
 * stop covers all marketing mail, whichever list the link was for, and the
 * mail drovr sends to course and cohort students. Only what this app sends
 * itself still goes out.
 */
export function UnsubscribeForm({
  hiddenFields,
  managePreferencesHref,
}: {
  hiddenFields: Record<string, string>;
  managePreferencesHref: string;
}) {
  const [state, formAction, pending] = React.useActionState<
    UnsubscribeActionState,
    FormData
  >(unsubscribeAction, { status: "idle" });

  return (
    <>
      {state.status === "done" ? (
        <AllStopped />
      ) : (
        <>
          <div className="font-heading max-w-xl pt-4 text-3xl">
            Stop all marketing emails from AI Hero?
          </div>
          <p className="text-muted-foreground mt-3">
            This includes course and cohort emails. {STILL_COMES}
          </p>
        </>
      )}
      {state.status !== "done" && (
        <form action={formAction} className="mt-6">
          {Object.entries(hiddenFields).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <button
            type="submit"
            disabled={pending}
            className="bg-primary text-primary-foreground rounded-md px-5 py-2 text-sm font-medium disabled:opacity-50"
          >
            Unsubscribe
          </button>
        </form>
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
