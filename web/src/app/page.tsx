import { DoormanApp } from "@/components/DoormanApp";
import { fetchDashboardSnapshot } from "@/lib/doorman-server";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const initialData = await fetchDashboardSnapshot();
  const siteBaseUrl = process.env.NEXT_PUBLIC_SITE_BASE_URL ?? "https://roshansahani.dev";
  const ingestUrl =
    process.env.NEXT_PUBLIC_INGEST_URL ?? "https://YOUR_INGEST_URL.lambda-url.us-east-1.on.aws";

  return (
    <DoormanApp
      initialData={initialData}
      siteBaseUrl={siteBaseUrl}
      ingestUrl={ingestUrl}
    />
  );
}
