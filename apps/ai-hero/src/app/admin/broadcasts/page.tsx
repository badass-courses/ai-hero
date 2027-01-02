import Link from "next/link";
import { notFound } from "next/navigation";
import { TYPE } from "@/components/landing/type";
import { broadcasts } from "@/lib/broadcasts/service";
import { getServerAuthSession } from "@/server/auth";
import { dateLabel } from "./view";

export default async function Broadcasts({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const { ability } = await getServerAuthSession();
  if (ability.cannot("manage", "all")) notFound();
  const { cursor } = await searchParams;
  if (cursor === "" || Array.isArray(cursor)) notFound();
  const page = await broadcasts
    .list({ limit: 25, cursor })
    .catch((error: unknown) => {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "invalid-cursor"
      )
        notFound();
      throw error;
    });
  return (
    <main className="[overflow-wrap:anywhere]">
      <header className="border-b">
        <div className="px-[18px] py-10 sm:px-11">
          <h1 className={TYPE.title}>Broadcasts</h1>
        </div>
      </header>
      <ul className="divide-y border-b">
        {page.broadcasts.map((mail) => (
          <li key={mail.id}>
            <Link
              className="hover:bg-muted focus-visible:ring-ring flex flex-col gap-2 px-[18px] py-5 focus-visible:ring-2 focus-visible:ring-inset sm:flex-row sm:items-center sm:justify-between sm:px-11"
              href={`/admin/broadcasts/${encodeURIComponent(mail.id)}`}
            >
              <div>
                <h2 className={TYPE.subhead}>{mail.subject || "No subject"}</h2>
                {mail.label && <p>{mail.label}</p>}
              </div>
              <div className="text-muted-foreground shrink-0 sm:text-right">
                <p className="capitalize">
                  {mail.status} · {mail.origin}
                </p>
                <time dateTime={mail.updatedAt}>
                  {dateLabel(mail.updatedAt)}
                </time>
              </div>
            </Link>
          </li>
        ))}
      </ul>
      {!page.broadcasts.length && (
        <p className="px-[18px] py-8 sm:px-11">No broadcasts yet.</p>
      )}
      {page.nextCursor && (
        <Link
          className="inline-block px-[18px] py-6 underline sm:px-11"
          href={{
            pathname: "/admin/broadcasts",
            query: { cursor: page.nextCursor },
          }}
        >
          Older broadcasts
        </Link>
      )}
    </main>
  );
}
