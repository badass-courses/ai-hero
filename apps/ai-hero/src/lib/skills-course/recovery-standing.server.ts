import "server-only";

import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { providerIdentity } from "@/db/schema";
import { env } from "@/env.mjs";
import { DrizzleCaptureMarketingRepository } from "@/lib/subscriber-marketing/drizzle-capture-repository";
import { parseDrovrSignupDeliveryConfig } from "@/lib/subscriber-marketing/drovr-doi-signup";
import { readDrovrContactActor } from "@/lib/subscriber-marketing/drovr-contact-actor";
import { readDrovrEmailDelivery } from "@/lib/subscriber-marketing/drovr-email-delivery";
import { SKILLS_WORKFLOW_EMAIL_ZERO } from "@/lib/subscriber-marketing/skills-newsletter-path-entry";
import { readDrovrListState } from "@/lib/subscriber-marketing/drovr-list-state";
import { DROVR_SKILLS_COURSE_JOURNEY_ID } from "@/lib/subscriber-marketing/drovr-shadow-emitter";
import { readDrovrOptOuts } from "@/lib/subscriber-marketing/drovr-opt-out-reader";

import { coursePhase } from "./course-running";
import type { RecoveryStandingReader } from "./recovery-standing";

export function createRecoveryStandingReader(
  listTimeoutMs?: number,
  courseTimeoutMs = 2_000,
): RecoveryStandingReader {
  const repository = new DrizzleCaptureMarketingRepository(db);
  const drovrConfig = parseDrovrSignupDeliveryConfig(env);
  return {
    findContactByEmail: (email) => repository.findContactByEmail(email),
    async findKitSubscriberIds(contactId) {
      const rows = await db
        .select({ externalId: providerIdentity.externalId })
        .from(providerIdentity)
        .where(
          and(
            eq(providerIdentity.contactId, contactId),
            eq(providerIdentity.provider, "kit"),
          ),
        );
      return [...new Set(rows.map((row) => row.externalId))];
    },
    findContactEventsByType: (contactId, eventType) =>
      repository.findContactEventsByType(contactId, eventType),
    async readDrovrCourse(contactId) {
      if (!drovrConfig) throw new Error("Recovery course unavailable");
      const args = { contactId, config: drovrConfig, timeoutMs: courseTimeoutMs };
      const [actor, lesson] = await Promise.all([
        readDrovrContactActor({
          ...args,
          journeyId: DROVR_SKILLS_COURSE_JOURNEY_ID,
        }),
        readDrovrEmailDelivery({ ...args, email: SKILLS_WORKFLOW_EMAIL_ZERO }),
      ]);
      if (!lesson.ok) throw new Error("Recovery course unavailable");
      const snapshot = actor.ok && actor.found ? actor : undefined;
      const phase = snapshot && coursePhase(snapshot.stateName);
      const { status, deliveredAt } = lesson.delivery;
      if (status === "delivered") {
        if (!deliveredAt || !Number.isFinite(Date.parse(deliveredAt)))
          throw new Error("Recovery delivery date unavailable");
        // Delivery is known even if we can't predict the next lesson.
        return { phase, dueAt: snapshot?.dueAt, sentAt: deliveredAt };
      }
      if (!actor.ok || (actor.found && !phase))
        throw new Error("Recovery course state unavailable");
      // A pending route can outlive the course that chose it.
      return actor.found || status === "pending"
        ? { phase, dueAt: snapshot?.dueAt }
        : undefined;
    },
    async readDrovrStops(contactId, aliases) {
      // A historical Kit alias may resolve to another directory row. Keep
      // its stops as well as the contact's own and address-level stops.
      const [list, ...legacy] = await Promise.all([
        readDrovrListState({ contactId }, drovrConfig, listTimeoutMs),
        ...aliases.map((id) => readDrovrOptOuts(id, drovrConfig)),
      ]);
      if (!list) throw new Error("Recovery list unavailable");
      const stops = list.stops.filter(({ scope }) =>
        [
          "all",
          DROVR_SKILLS_COURSE_JOURNEY_ID,
          `course:${DROVR_SKILLS_COURSE_JOURNEY_ID}`,
        ].includes(scope),
      );
      if (
        list.state === "stopped" &&
        !stops.some(({ scope }) => scope === "all")
      )
        return { confirmed: false, stops: [{ reason: "blocked" }] };
      return {
        confirmed: list.state === "confirmed",
        stops: [...stops, ...legacy.flat()],
      };
    },
  };
}
