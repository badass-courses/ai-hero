import {
  activeContactStops,
  isContactStopped,
  type ContactStopSignal,
} from "./contact-stop-rule";

/**
 * drovr -> ai-hero stops (option 2 of the K25 retirement, 2026-11-08).
 *
 * drovr holds every account-wide stop: its Kit webhook, its unsubscribe
 * links, imports. Each run reads the ones recorded or applied again since the
 * last run and compares them with our own ContactEvents. A contact our
 * records still call subscribed gets a row of the stop's own kind, so every
 * reader of the stop rule sees it without asking drovr. A bounce or a
 * complaint never lifts, so it is added to a mere unsubscribe as well.
 *
 * Reading the same stop twice is harmless: the second time we hold it
 * already. drovr dates a stop again when it applies again after a lift, but
 * not when an unsubscribe becomes a bounce or when it lifts one. So once a
 * day a run reads the whole list. Nothing is sent to drovr, where the stop
 * came from.
 *
 * A row follows its stop: once drovr has lifted it, the pull deletes its own
 * rows for that contact. A stop from our pages or from Kit is never touched.
 *
 * Each row names its run and drovr's source: see
 * scripts/drovr-stops-undo.ts for taking a group out again.
 *
 * Course stops (`course:...`) end one drovr course, not the contact, and stay
 * with drovr. A lift is a fresh double opt-in, which ai-hero records itself
 * as contact.resubscribed.
 */

/** Every stop this pull writes carries `source: drovr-suppression:<reason>`. */
export const DROVR_SUPPRESSION_SOURCE_PREFIX = "drovr-suppression:";

/** What a pulled row's providerReference starts with, then `<run>/<source>`. */
export const PULLED_STOP_REFERENCE_PREFIX = "drovr-stops:";

/** drovr's account-wide scope (drovr packages/storage/src/kit-stop-tags.ts). */
export const DROVR_SCOPE_ALL = "all";

/** Before drovr's first stop (2026-09-24): a first run reads them all. */
export const DROVR_SUPPRESSION_PULL_START = "2026-09-01T00:00:00.000Z";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Read again each run, for a stop drovr stored late or we failed to write. */
export const SUPPRESSION_PULL_OVERLAP_MS = WEEK_MS;

/** How often a run reads the whole list again. */
export const SUPPRESSION_PULL_FULL_EVERY_MS = 24 * 60 * 60 * 1000;

export const SUPPRESSION_PULL_PAGE_LIMIT = 1000;

/**
 * A run with a limit takes a hundredth of it from each page, so a first look
 * holds some of every kind: the list is about a hundred pages, oldest first.
 */
const LOOK_PAGES = 100;

export type DrovrSuppressionReason = "unsubscribed" | "bounced" | "complained";

export type DrovrSuppression = {
  contactId: string;
  reason: DrovrSuppressionReason;
  scope: string;
  lifted: boolean;
  /** When drovr recorded the stop, or last applied it again. */
  createdAt: string;
  /** Where drovr has it from, such as `tenant-event` or an import. */
  source: string | null;
};

export type DrovrSuppressionPage = {
  suppressions: DrovrSuppression[];
  /** null when caught up. */
  nextCursor: string | null;
};

export type DrovrSuppressionRead =
  | { ok: true; page: DrovrSuppressionPage }
  | { ok: false; reason: string; status?: number };

/** drovr wants the same `since` with every cursor. */
export type SuppressionPullPosition = { since: string; cursor?: string };

/** What our records say about a contact drovr stopped. */
export type PulledContact = {
  providerIdentityId?: string;
  /** `pulledId` marks a row this pull wrote. */
  signals: (ContactStopSignal & { pulledId?: string })[];
};

export type PulledStop = DrovrSuppression & { providerIdentityId: string };

export type SuppressionPullPorts = {
  readPage(at: SuppressionPullPosition): Promise<DrovrSuppressionRead>;
  /** By contact id; unknown ids are absent. */
  readContacts(
    contactIds: readonly string[],
  ): Promise<Map<string, PulledContact>>;
  writeStops(stops: readonly PulledStop[]): Promise<void>;
  /** Deletes rows this pull wrote, no others; says how many there were. */
  removePulled(ids: readonly string[]): Promise<number>;
  /** Rows of all runs so far; asked only when there is a limit. */
  countWritten(): Promise<number>;
};

export type SuppressionPullCounts = {
  rows: number;
  /** Rows written; fewer than the next two together when there is a limit. */
  written: number;
  /** Contacts that were subscribed in our records. */
  stopped: number;
  /** A bounce or complaint for a contact we held as unsubscribed. */
  bounceAdded: number;
  alreadyStopped: number;
  /** drovr's stop is older than the sign-up we recorded. */
  resubscribedSince: number;
  lifted: number;
  /** Our own rows deleted, because drovr lifted the stop. */
  removed: number;
  /** Lifted at drovr, still stopped by a record of our own, which stays. */
  liftedButStopped: number;
  /** Stops we were told to leave out: suppressionPullSkip. */
  skipped: number;
  courseScope: number;
  unknownContact: number;
  noIdentity: number;
};

const NO_COUNTS: SuppressionPullCounts = {
  rows: 0,
  written: 0,
  stopped: 0,
  bounceAdded: 0,
  alreadyStopped: 0,
  resubscribedSince: 0,
  lifted: 0,
  removed: 0,
  liftedButStopped: 0,
  skipped: 0,
  courseScope: 0,
  unknownContact: 0,
  noIdentity: 0,
};

export function addSuppressionPullCounts(
  a: SuppressionPullCounts = NO_COUNTS,
  b: SuppressionPullCounts = NO_COUNTS,
): SuppressionPullCounts {
  return Object.fromEntries(
    Object.entries(a).map(([key, count]) => [
      key,
      count + b[key as keyof SuppressionPullCounts],
    ]),
  ) as SuppressionPullCounts;
}

const REASONS: ReadonlySet<string> = new Set([
  "unsubscribed",
  "bounced",
  "complained",
]);

const stringOr = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

/** One row, or undefined when it is not a suppression we can read. */
export function suppressionOf(value: unknown): DrovrSuppression | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const contactId = stringOr(row.contactId);
  const scope = stringOr(row.scope);
  const createdAt = stringOr(row.createdAt);
  const reason = stringOr(row.reason);
  if (!contactId || !scope || !createdAt || !reason || !REASONS.has(reason))
    return undefined;
  if (typeof row.lifted !== "boolean") return undefined;
  if (!Number.isFinite(Date.parse(createdAt))) return undefined;
  return {
    contactId,
    reason: reason as DrovrSuppressionReason,
    scope,
    lifted: row.lifted,
    createdAt,
    source: stringOr(row.source) ?? null,
  };
}

/**
 * A page, or undefined if any row is unreadable: a page is all or nothing,
 * so a malformed row can never be skipped past.
 */
export function suppressionPageOf(
  body: unknown,
): DrovrSuppressionPage | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  if (!Array.isArray(record.suppressions)) return undefined;
  const nextCursor =
    record.nextCursor === null ? null : stringOr(record.nextCursor);
  if (nextCursor === undefined) return undefined;
  const suppressions: DrovrSuppression[] = [];
  for (const row of record.suppressions) {
    const suppression = suppressionOf(row);
    if (!suppression) return undefined;
    suppressions.push(suppression);
  }
  return { suppressions, nextCursor };
}

const skipKey = (stop: { contactId: string; createdAt: string }) =>
  `${stop.contactId}@${stop.createdAt}`;

/**
 * What one page changes in our records: the stops it adds, the pull's own
 * rows it takes out, and what became of every row.
 */
export function planPulledStops(
  suppressions: readonly DrovrSuppression[],
  contacts: ReadonlyMap<string, PulledContact>,
  skip: ReadonlySet<string> = new Set(),
): { stops: PulledStop[]; remove: string[]; counts: SuppressionPullCounts } {
  const counts = { ...NO_COUNTS, rows: suppressions.length };
  const stops: PulledStop[] = [];
  const remove: string[] = [];
  for (const row of suppressions) {
    if (row.scope !== DROVR_SCOPE_ALL) {
      counts.courseScope++;
      continue;
    }
    const contact = contacts.get(row.contactId);
    const ours = activeContactStops(contact?.signals ?? []);
    const stopped = isContactStopped(ours);
    // drovr folded Kit's complaints into bounces: the two count alike.
    const held =
      row.reason === "unsubscribed" ? stopped : ours.bounced || ours.complained;
    if (row.lifted) {
      counts.lifted++;
      const signals = contact?.signals ?? [];
      remove.push(...signals.flatMap(({ pulledId }) => pulledId ?? []));
      const own = signals.filter(({ pulledId }) => !pulledId);
      if (isContactStopped(activeContactStops(own))) counts.liftedButStopped++;
    } else if (row.reason === "unsubscribed" && skip.has(skipKey(row)))
      counts.skipped++;
    else if (!contact) counts.unknownContact++;
    else if (held) counts.alreadyStopped++;
    else if (
      !isContactStopped(
        activeContactStops([
          ...contact.signals,
          { kind: row.reason, at: row.createdAt },
        ]),
      )
    )
      counts.resubscribedSince++;
    else if (!contact.providerIdentityId) counts.noIdentity++;
    else {
      if (stopped) counts.bounceAdded++;
      else counts.stopped++;
      stops.push({ ...row, providerIdentityId: contact.providerIdentityId });
    }
  }
  return { stops, remove, counts };
}

/** When the last complete run and the last one from the start began. */
export type SuppressionPullLastRuns = { any?: string; full?: string };

/** Where a run starts reading. */
export function suppressionPullSince(
  last: SuppressionPullLastRuns,
  now: string,
): string {
  if (!last.any || !last.full) return DROVR_SUPPRESSION_PULL_START;
  return Date.parse(now) - Date.parse(last.full) >=
    SUPPRESSION_PULL_FULL_EVERY_MS
    ? DROVR_SUPPRESSION_PULL_START
    : new Date(
        Date.parse(last.any) - SUPPRESSION_PULL_OVERLAP_MS,
      ).toISOString();
}

/**
 * AIH_DROVR_SUPPRESSION_PULL_LIMIT: the most rows the pull may ever have
 * written, for a first look. Empty is no limit; anything but a whole number
 * is refused, so a typo can't write them all.
 */
export function suppressionPullLimit(
  value: string | undefined,
): number | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (!/^\d+$/.test(text))
    throw new Error("AIH_DROVR_SUPPRESSION_PULL_LIMIT is not a whole number");
  return Number(text);
}

/**
 * AIH_DROVR_SUPPRESSION_PULL_SKIP: stops not to take over, as
 * `<contact id>@<drovr's date>`, split by commas or spaces. With the date, so
 * a later stop of the same contact still counts. Anything else is refused, so
 * a typo can't let one through.
 */
export function suppressionPullSkip(
  value: string | undefined,
): ReadonlySet<string> {
  const keys = (value ?? "").split(/[\s,]+/).filter(Boolean);
  return new Set(
    keys.map((key) => {
      const [, contactId, date] = key.match(/^([^@]+)@([^@]+)$/) ?? [];
      const at = Date.parse(date ?? "");
      if (!contactId || !Number.isFinite(at))
        throw new Error("AIH_DROVR_SUPPRESSION_PULL_SKIP is not id@date");
      return skipKey({ contactId, createdAt: date! });
    }),
  );
}

/**
 * One page: read, compare, write. Throws when drovr cannot be read. With a
 * limit, the rows already there count, so a retry or a later run adds none.
 */
export async function pullSuppressionPage(
  ports: SuppressionPullPorts,
  at: SuppressionPullPosition,
  { limit, skip }: { limit?: number; skip?: ReadonlySet<string> } = {},
): Promise<{ counts: SuppressionPullCounts; nextCursor: string | null }> {
  const read = await ports.readPage(at);
  if (!read.ok) throw new Error(`drovr suppressions unread: ${read.reason}`);
  const { suppressions, nextCursor } = read.page;
  const contacts = await ports.readContacts([
    ...new Set(suppressions.map((row) => row.contactId)),
  ]);
  const plan = planPulledStops(suppressions, contacts, skip);
  const removed =
    plan.remove.length > 0 ? await ports.removePulled(plan.remove) : 0;
  const room =
    limit === undefined
      ? Infinity
      : Math.max(0, limit - (await ports.countWritten()));
  const share = limit === undefined ? Infinity : Math.ceil(limit / LOOK_PAGES);
  const stops = plan.stops.slice(0, Math.min(room, share));
  if (stops.length > 0) await ports.writeStops(stops);
  return {
    counts: { ...plan.counts, written: stops.length, removed },
    nextCursor: stops.length < room ? nextCursor : null,
  };
}
