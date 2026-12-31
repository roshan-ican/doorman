import { DoormanApp } from "@/components/DoormanApp";
import { fetchDashboardSnapshot } from "@/lib/doorman-server";
import { getCurrentSessionRole } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const role = await getCurrentSessionRole();
  const isDemo = role === "demo";
  const initialData = await fetchDashboardSnapshot(isDemo);
  const siteBaseUrl = process.env.NEXT_PUBLIC_SITE_BASE_URL ?? "https://roshansahani.dev";
  const ingestUrl = isDemo
    ? "https://demo-ingest.lambda-url.us-east-1.on.aws"
    : (process.env.NEXT_PUBLIC_INGEST_URL ?? "https://YOUR_INGEST_URL.lambda-url.us-east-1.on.aws");

  return (
    <DoormanApp
      initialData={initialData}
      siteBaseUrl={siteBaseUrl}
      ingestUrl={ingestUrl}
      isDemoSession={isDemo}
    />
  );
}
