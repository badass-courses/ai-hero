import {
  activeContactStops,
  readContactStopSignals,
} from "@/lib/subscriber-marketing/contact-stop-rule";
import {
  JOURNEY_OWNER_ASSIGNED_EVENT_TYPE,
  journeyOwnerAssignmentJourneyId,
} from "@/lib/subscriber-marketing/drovr-ownership";
import { DROVR_SKILLS_COURSE_JOURNEY_ID } from "@/lib/subscriber-marketing/drovr-shadow-emitter";
import { SKILLS_WORKFLOW_VALUE_PATH } from "@/lib/subscriber-marketing/skills-newsletter-path-entry";
import type { ContactEventRecord } from "@/lib/subscriber-marketing/types";

import { courseStepIsCurrent } from "./course-running";

/**
 * Whether an email may get a skills-course lesson-one recovery, answered from
 * AI Hero's own records and drovr instead of Kit (off-Kit family 8).
 *
 * - Who: the directory contact for the email and, when supplied, its trusted Kit alias.
 * - On the course: drovr's Skills actor or delivery, or a local course
 *   entry or owner assignment.
 * - Current stops decide what to tell the reader. A later opt-in does
 *   not authorize sending an old course again.
 *
 * Every read failure is `unknown`, never `subscribed`: callers send nothing
 * and report why.
 */
export type RecoveryStanding =
  | {
      state: "subscribed";
      contactId: string;
      email: string;
      kitSubscriberId?: string;
      drovrCourse?: DrovrCourse & { running: boolean };
      previousCourseEnded?: boolean;
    }
  | {
      state: "stopped";
      reason: string;
      source: "local" | "drovr";
      courseOnly?: boolean;
    }
  | {
      state: "not-found";
      reason:
        | "contact-not-found"
        | "kit-identity-not-found"
        | "course-entry-not-found";
    }
  | {
      state: "unknown";
      reason:
        | "directory-unreadable"
        | "local-stops-unreadable"
        | "drovr-stops-unreadable"
        | "drovr-course-unreadable";
    };

type DrovrCourse = {
  phase?: "live" | "ended";
  dueAt?: string;
  sentAt?: string;
};

export type RecoveryStandingReader = {
  findContactByEmail(
    email: string,
  ): Promise<{ id: string; email?: string | null } | undefined>;
  findKitSubscriberIds(contactId: string): Promise<string[]>;
  findContactEventsByType(
    contactId: string,
    eventType: string,
  ): Promise<ContactEventRecord[]>;
  readDrovrCourse(contactId: string): Promise<DrovrCourse | undefined>;
  /** Read the contact and older aliases. Throws when unreadable. */
  readDrovrStops(
    contactId: string,
    kitSubscriberIds: string[],
  ): Promise<{
    confirmed: boolean;
    stops: { reason: string; scope?: string }[];
  }>;
};

const SKILLS_PATH_REFERENCE = `value-path:${SKILLS_WORKFLOW_VALUE_PATH}`;

export async function readRecoveryStanding(args: {
  email: string;
  /** The Kit id the caller already trusts (signed token, support request). */
  expectedKitSubscriberId?: string;
  reader: RecoveryStandingReader;
  forReaderAnswer?: boolean;
}): Promise<RecoveryStanding> {
  const email = args.email.trim().toLowerCase();
  const { reader } = args;

  let contactId: string;
  let kitSubscriberIds: string[];
  try {
    const contact = await reader.findContactByEmail(email);
    if (!contact || contact.email?.trim().toLowerCase() !== email) {
      return { state: "not-found", reason: "contact-not-found" };
    }
    contactId = contact.id;
    kitSubscriberIds = await reader.findKitSubscriberIds(contactId);
  } catch {
    return { state: "unknown", reason: "directory-unreadable" };
  }

  let kitSubscriberId: string | undefined;
  if (args.expectedKitSubscriberId !== undefined) {
    if (!kitSubscriberIds.includes(args.expectedKitSubscriberId)) {
      return { state: "not-found", reason: "kit-identity-not-found" };
    }
    kitSubscriberId = args.expectedKitSubscriberId;
  } else if (kitSubscriberIds.length === 1 && kitSubscriberIds[0]) {
    kitSubscriberId = kitSubscriberIds[0];
  }

  let enteredAt: string | undefined;
  let localStop: string | undefined;
  let previousCourseEnded = false;
  try {
    enteredAt = await readCourseEnteredAt(reader, contactId);
    const { signals } = await readContactStopSignals(reader, contactId);
    const stops = activeContactStops(signals);
    previousCourseEnded =
      !!enteredAt && activeContactStops(signals, enteredAt).unsubscribed;
    if (stops.bounced || stops.complained)
      return {
        state: "stopped",
        reason: stops.bounced ? "bounced" : "complained",
        source: "local",
      };
    if (stops.unsubscribed) localStop = "unsubscribed";
  } catch {
    return { state: "unknown", reason: "local-stops-unreadable" };
  }
  let list;
  try {
    list = await reader.readDrovrStops(contactId, kitSubscriberIds);
  } catch {
    return { state: "unknown", reason: "drovr-stops-unreadable" };
  }
  const { stops: drovrStops } = list;
  // A permanent stop always outranks an unsubscribe, even across sources.
  const hardStop = drovrStops.find(({ reason }) => reason !== "unsubscribed");
  if (hardStop)
    return { state: "stopped", reason: hardStop.reason, source: "drovr" };
  if (localStop) {
    // The local lift can lag confirmation. Answer from drovr only when
    // every alias is clear; this never authorizes a local resend.
    if (!args.forReaderAnswer || !list.confirmed || drovrStops.length)
      return { state: "stopped", reason: localStop, source: "local" };
    previousCourseEnded = true;
  }
  if (drovrStops.length)
    return {
      state: "stopped",
      reason: "unsubscribed",
      source: "drovr",
      ...(drovrStops.every(({ scope }) => scope && scope !== "all") && {
        courseOnly: true,
      }),
    };
  // Double opt-in can start a course entirely in drovr. A local DOI
  // request alone is not entry, and a failed read is not absence.
  let drovrCourse;
  try {
    drovrCourse = await reader.readDrovrCourse(contactId);
  } catch {
    return { state: "unknown", reason: "drovr-course-unreadable" };
  }
  if (!drovrCourse && !enteredAt && !previousCourseEnded)
    return { state: "not-found", reason: "course-entry-not-found" };

  return {
    state: "subscribed",
    contactId,
    email,
    kitSubscriberId,
    drovrCourse: drovrCourse && {
      ...drovrCourse,
      running:
        list.confirmed &&
        drovrCourse.phase === "live" &&
        courseStepIsCurrent(drovrCourse.dueAt),
    },
    ...(previousCourseEnded && { previousCourseEnded }),
  };
}

/** The earliest readable skills-course entry, if the contact has one. */
export async function readCourseEnteredAt(
  reader: Pick<RecoveryStandingReader, "findContactEventsByType">,
  contactId: string,
): Promise<string | undefined> {
  const [entries, owners] = await Promise.all([
    reader.findContactEventsByType(contactId, "value-path.entered"),
    reader.findContactEventsByType(
      contactId,
      JOURNEY_OWNER_ASSIGNED_EVENT_TYPE,
    ),
  ]);
  const times = [
    ...entries
      .filter((entry) => entry.providerReference === SKILLS_PATH_REFERENCE)
      .map((entry) => entry.occurredAt),
    ...owners
      .filter(
        (owner) =>
          journeyOwnerAssignmentJourneyId(owner) ===
          DROVR_SKILLS_COURSE_JOURNEY_ID,
      )
      .map((owner) => owner.occurredAt),
  ].filter((at) => Number.isFinite(Date.parse(at)));
  return times.reduce<string | undefined>(
    (earliest, at) =>
      earliest === undefined || Date.parse(at) < Date.parse(earliest)
        ? at
        : earliest,
    undefined,
  );
}
