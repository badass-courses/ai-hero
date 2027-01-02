import { createHash } from "node:crypto";
import { convert } from "html-to-text";
import { z } from "zod";
import type { broadcastArchive } from "../../db/broadcast-archive-schema";
import { archiveBody, renderMail } from "./mail-html";
import { broadcastResults, broadcastText } from "./schema";

const count = z.int().nonnegative();
const totals = z.object({
  id: count,
  stats: z.object({
    recipients: count,
    emails_opened: count,
    unsubscribes: count,
    open_tracking_disabled: z.boolean(),
    click_tracking_disabled: z.boolean(),
  }),
  clicks: z.array(z.object({ url: z.string(), unique_clicks: count })),
});
const mail = z.object({
  id: count,
  email_address: z.email(),
  send_at: z.string(),
  subject: z.string(),
  preview_text: z.string().nullable(),
  content: z.string(),
});
function visible(html: string) {
  return convert(html, {
    wordwrap: false,
    selectors: [
      { selector: "a", options: { ignoreHref: true } },
      { selector: "img", format: "skip" },
      { selector: "head", format: "skip" },
      { selector: "svg", format: "skip" },
      { selector: "hr", format: "skip" },
      ...["h1", "h2", "h3", "h4", "h5", "h6"].map((selector) => ({
        selector,
        options: { uppercase: false },
      })),
    ],
  })
    .replace(/[\s\u200b]+/g, " ")
    .trim();
}
export type ArchiveRow = typeof broadcastArchive.$inferInsert;
export function loadKit(messages: unknown[], numbers: unknown[], asOf: string) {
  const reports = new Map(
    numbers.map((input) => {
      const report = totals.parse(input);
      return [report.id, report];
    }),
  );
  if (reports.size !== numbers.length) throw Error("Duplicate totals");
  const rows: ArchiveRow[] = [];
  const mismatches: number[] = [];
  const senders = new Set<string>();
  for (const input of messages) {
    if (z.object({ status: z.string() }).parse(input).status !== "completed")
      continue;
    const m = mail.parse(input);
    if (!m.email_address.endsWith("@aihero.dev")) continue;
    senders.add(m.email_address);
    const report = reports.get(m.id);
    if (!report) throw Error("Missing totals");
    reports.delete(m.id);
    const { stats, clicks } = report;
    const body = archiveBody(m.content);
    const text = { subject: m.subject, preview: m.preview_text ?? "", body };
    broadcastText.parse(text);
    if (visible(m.content) !== visible(renderMail(body))) mismatches.push(m.id);
    rows.push({
      id: `kit-${m.id}`,
      origin: "kit",
      providerId: String(m.id),
      ...text,
      sender: {
        name: "AI Hero",
        address: m.email_address,
      },
      sentAt: z.int().parse(Date.parse(m.send_at)),
      results: broadcastResults.parse({
        sent: stats.recipients,
        delivered: null,
        openedPeople: stats.open_tracking_disabled ? null : stats.emails_opened,
        // Total clicks are events, not distinct readers across all links.
        clickedPeople: null,
        unsubscribedPeople: stats.unsubscribes,
        links: stats.click_tracking_disabled
          ? null
          : clicks.map((link) => ({
              url: link.url,
              clickedPeople: link.unique_clicks,
            })),
        asOf,
      }),
      importId: "",
    });
  }
  if (senders.size !== 1) throw Error("Expected one primary sender");
  const importId = createHash("sha256")
    .update(JSON.stringify(rows))
    .digest("hex");
  for (const row of rows) row.importId = importId;
  return { rows, mismatches };
}
