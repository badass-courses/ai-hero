import * as React from "react";
import Link from "next/link";
import { TYPE } from "@/components/landing/type";
import { renderMail } from "@/lib/broadcasts/mail-html";
import type {
  Broadcast,
  BroadcastVersion,
  VersionSummary,
} from "@/lib/broadcasts/schema";

export const dateLabel = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });

function previewHtml(body: string) {
  // Bound synchronous Markdown work without counting ordinary HTML tag endings.
  if (Buffer.byteLength(body, "utf8") > 50_000) return null;
  let signs = 0;
  let run = 0;
  for (const char of body) {
    if ("*_~`[]!\\".includes(char) && ++signs > 2_000) return null;
    run = /\s/u.test(char) ? 0 : run + 1;
    if (run >= 2_000) return null;
  }
  try {
    return renderMail(body, true);
  } catch {
    return null;
  }
}

export function MailFrame({ body }: { body: string }) {
  const html = previewHtml(body);
  return (
    <>
      {html !== null && (
        <iframe
          title="Email preview"
          sandbox=""
          referrerPolicy="no-referrer"
          className="h-[26rem] w-full border"
          srcDoc={`<!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>body{font:16px/1.6 system-ui;color:CanvasText;background:Canvas;max-width:38rem;margin:auto;padding:1rem;overflow-wrap:anywhere}a{text-decoration:underline}pre{white-space:pre-wrap}img,table{max-width:100%}</style></head><body>${html}</body></html>`}
        />
      )}
      <details open={html === null}>
        <summary className="cursor-pointer font-medium">Source text</summary>
        <pre className="mt-4 whitespace-pre-wrap">{body}</pre>
      </details>
    </>
  );
}
export function BroadcastView({
  mail,
  selected,
  versions,
}: {
  mail: Broadcast;
  selected: BroadcastVersion;
  versions: VersionSummary[];
}) {
  return (
    <main className="[overflow-wrap:anywhere]">
      <header className="border-b">
        <div className="space-y-4 px-[18px] py-8 sm:px-11">
          <Link
            className="block w-fit underline underline-offset-4"
            href="/admin/broadcasts"
          >
            Broadcasts
          </Link>
          <h1 className={`${TYPE.title} text-balance`}>
            {selected.subject || "No subject"}
          </h1>
          {selected.label && <p>{selected.label}</p>}
          <p className="text-muted-foreground">
            <span className="capitalize">{mail.status}</span> · {mail.updatedBy}{" "}
            · {dateLabel(mail.updatedAt)}
            {mail.readOnly ? " · Read only" : ""}
          </p>
        </div>
      </header>
      <div className="bg-border grid gap-px border-b sm:grid-cols-[2fr_1fr]">
        <section className="bg-background min-w-0 space-y-4 px-[18px] py-8 sm:px-11">
          <h2 className={TYPE.panelTitle}>
            Email preview · Version {selected.version}
          </h2>
          {selected.preview && <p>{selected.preview}</p>}
          <MailFrame body={selected.body} />
        </section>
        <section className="bg-background min-w-0 px-[18px] py-8 sm:px-11">
          <h2 className={TYPE.panelTitle}>Versions</h2>
          <ol className="divide-y">
            {versions.map((v) => (
              <li key={v.version}>
                <Link
                  href={{
                    pathname: `/admin/broadcasts/${encodeURIComponent(mail.id)}`,
                    query: { version: v.version },
                  }}
                  aria-current={
                    v.version === selected.version ? "page" : undefined
                  }
                  className="group block py-4"
                >
                  <span className="font-medium underline-offset-4 group-hover:underline group-aria-current:underline">
                    Version {v.version}
                  </span>
                  <p>{v.subject || "No subject"}</p>
                  <p className="text-muted-foreground">
                    {v.createdBy} · {dateLabel(v.createdAt)}
                  </p>
                </Link>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </main>
  );
}
