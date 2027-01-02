import { notFound } from "next/navigation";
import { broadcasts } from "@/lib/broadcasts/service";
import { getServerAuthSession } from "@/server/auth";
import { BroadcastView } from "../view";

export default async function BroadcastDetail({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ version?: string | string[] }>;
}) {
  const { ability } = await getServerAuthSession();
  if (ability.cannot("manage", "all")) notFound();
  const { id } = await params;
  const { version } = await searchParams;
  if (
    version !== undefined &&
    (typeof version !== "string" ||
      !/^[1-9]\d*$/.test(version) ||
      !Number.isSafeInteger(Number(version)))
  )
    notFound();
  const mail = await broadcasts.get(id);
  if (!mail) notFound();
  const [versions, selected] = await Promise.all([
    broadcasts.versions(id),
    broadcasts.version(id, Number(version ?? mail.version)),
  ]);
  if (!versions || !selected) notFound();
  return <BroadcastView mail={mail} selected={selected} versions={versions} />;
}
