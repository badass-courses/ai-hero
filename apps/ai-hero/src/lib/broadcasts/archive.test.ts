import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import Broadcasts from "../../app/admin/broadcasts/page";
import BroadcastDetail from "../../app/admin/broadcasts/[id]/page";
import { MailFrame } from "../../app/admin/broadcasts/view";
import * as mailHtml from "./mail-html";
import { archiveBody, renderMail } from "./mail-html";
import { loadKit } from "./kit-import";

it("keeps Markdown as one HTML block, including image links, tables and template fields", () => {
  const tag = "{{ subscriber.first_name }}";
  const body = archiveBody(
    `<style>hidden</style><div><p></p></div><table><tr><td><a href="https://example.org/"><img src="https://example.org/photo" alt="A"></a></td></tr></table><p>${tag}</p><pre>a\n\n**b**</pre><img width="1" src="https://example.org/t"><script>hidden</script>`,
  );
  expect(body).not.toMatch(/hidden|example.org\/t|<div>\s*<\/div>/);
  const html = renderMail(body);
  expect(html).toContain("<table>");
  expect(html).toContain('href="https://example.org/"');
  expect(html).toContain('src="https://example.org/photo"');
  expect(html).toContain(tag);
  expect(html).toContain("<pre>a\n\n**b**</pre>");
});

it("shows scripts neither as markup nor as active content in the preview", () => {
  const frame = MailFrame({
    body: '**A**\n\n<script>alert(1)</script><img src="https://example.org/x" onerror="alert(2)"><a href="https://example.org/">B</a>',
  });
  const preview = renderToStaticMarkup(frame).split("<details")[0] ?? "";
  expect(preview).toContain("<iframe");
  expect(preview).toContain('sandbox=""');
  expect(preview).toContain("default-src &#x27;none&#x27;");
  expect(preview).toContain("&lt;strong&gt;A&lt;/strong&gt;");
  expect(preview).not.toMatch(/&lt;script|alert|onerror|example.org/i);
});

it("discards raw xmp contents in the preview, rendered mail and archive", () => {
  const body = '<xmp><a href="https://example.org/">hidden</a></xmp>';
  const preview = renderToStaticMarkup(MailFrame({ body })).split(
    "<details",
  )[0];
  expect(preview).toContain("<iframe");
  expect(preview).not.toContain("hidden");
  expect(renderMail(body)).not.toContain("hidden");
  expect(archiveBody(body)).not.toContain("hidden");
});

it("opens escaped source when rendering fails", () => {
  const render = vi.spyOn(mailHtml, "renderMail").mockImplementationOnce(() => {
    throw Error("render failed");
  });
  try {
    const page = renderToStaticMarkup(MailFrame({ body: "<b>A</b>" }));
    expect(page).not.toContain("<iframe");
    expect(page).toContain("<details open");
    expect(page).toContain("&lt;b&gt;A&lt;/b&gt;");
  } finally {
    render.mockRestore();
  }
});

it("previews up to 50,000 UTF-8 bytes and opens source above that", () => {
  const body = "é ".repeat(16_666) + "ab";
  expect(renderToStaticMarkup(MailFrame({ body }))).toContain("<iframe");
  const page = renderToStaticMarkup(MailFrame({ body: body + "a" }));
  expect(page).toContain("<details open");
  expect(page).not.toContain("<iframe");
});

it("allows ordinary HTML, 2,000 spaced signs and a 1,999-character run", () => {
  for (const body of [
    "<b>a</b> ".repeat(1500),
    "! ".repeat(2000),
    "a".repeat(1999),
  ]) {
    expect(renderToStaticMarkup(MailFrame({ body }))).toContain("<iframe");
  }
});

it("skips parsing excessive nesting and still shows the source", () => {
  const render = vi.spyOn(mailHtml, "renderMail").mockReturnValue("");
  try {
    for (const body of [
      "*a_".repeat(8400),
      ">".repeat(5000),
      "a".repeat(2000),
      "! ".repeat(2001),
      "\\ ".repeat(2001),
      "1. ".repeat(17000),
    ]) {
      const page = renderToStaticMarkup(MailFrame({ body }));
      expect(page).toContain("<details open");
      expect(page).not.toContain("<iframe");
    }
    expect(render).not.toHaveBeenCalled();
  } finally {
    render.mockRestore();
  }
});

const access = vi.hoisted(() => ({
  cannot: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
}));
vi.mock("@/server/auth", () => ({
  getServerAuthSession: async () => ({
    session: { user: { id: "sample" } },
    ability: { cannot: access.cannot },
  }),
}));
vi.mock("@/lib/broadcasts/service", () => ({
  broadcasts: { list: access.list, get: access.get },
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw Error("404");
  },
}));

it("refuses signed-in non-admins before listing broadcasts", async () => {
  access.cannot.mockReturnValue(true);
  await expect(
    Broadcasts({ searchParams: Promise.resolve({}) }),
  ).rejects.toThrow("404");
  expect(access.list).not.toHaveBeenCalled();
});
it("refuses signed-in non-admins before reading a broadcast", async () => {
  access.cannot.mockReturnValue(true);
  await expect(
    BroadcastDetail({
      params: Promise.resolve({ id: "sample" }),
      searchParams: Promise.resolve({}),
    }),
  ).rejects.toThrow("404");
  expect(access.get).not.toHaveBeenCalled();
});
it("returns 404 before querying an empty admin cursor", async () => {
  access.cannot.mockReturnValue(false);
  await expect(
    Broadcasts({ searchParams: Promise.resolve({ cursor: "" }) }),
  ).rejects.toThrow("404");
  expect(access.list).not.toHaveBeenCalled();
});

it("imports completed mail only, projecting aggregate fields without inferring distinct readers", () => {
  const asOf = new Date(0).toISOString();
  const input = {
    id: 1,
    email_address: ["test", "aihero.dev"].join("@"),
    subject: "A",
    preview_text: null,
    content: "<p>A</p>",
    send_at: asOf,
    status: "completed",
  };
  const report = {
    id: 1,
    stats: {
      recipients: 2,
      emails_opened: 1,
      unsubscribes: 0,
      open_tracking_disabled: false,
      click_tracking_disabled: false,
    },
    clicks: [{ url: "https://example.org", unique_clicks: 1, extra: "ignore" }],
  };
  const { rows, mismatches } = loadKit(
    [
      input,
      { status: "draft" },
      {
        ...input,
        id: 2,
        email_address: ["test", "example.org"].join("@"),
      },
    ],
    [report],
    asOf,
  );
  expect(mismatches).toEqual([]);
  const cleaner = vi
    .spyOn(mailHtml, "archiveBody")
    .mockReturnValueOnce("<p>B</p>");
  try {
    expect(loadKit([input], [report], asOf).mismatches).toEqual([input.id]);
  } finally {
    cleaner.mockRestore();
  }
  expect(rows).toHaveLength(1);
  expect(rows[0]?.results).toEqual({
    asOf,
    sent: 2,
    delivered: null,
    openedPeople: 1,
    clickedPeople: null,
    unsubscribedPeople: 0,
    links: [{ url: "https://example.org", clickedPeople: 1 }],
  });
  expect(() => loadKit([input], [], asOf)).toThrow("Missing totals");
});
