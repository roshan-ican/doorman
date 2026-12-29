import type { InboxEvent } from "@/lib/types";

export interface VisitorProfileSummary {
  visitCount: number;
  cvClickCount: number;
  ctaClickCount: number;
  redirectClickCount: number;
  refUniqueVisitors: number;
  isNewVisitor: boolean;
  isRepeat: boolean;
  recentJourney: string[];
  clickedLinks: string[];
  firstSeenAt?: string;
}

export interface VisitorIntel {
  action?: string;
  label?: string;
  location?: string;
  device?: string;
  timezone?: string;
  visitorLocalTime?: string;
  referrerHost?: string;
  org?: string;
  network?: string;
  networkDomain?: string;
  networkType?: "corporate" | "isp" | "vpn";
  vpnDetected?: boolean;
  likelyLocation?: string;
  profile?: VisitorProfileSummary;
  badges: Array<{ label: string; tone: "warning" | "primary" | "success" | "neutral" }>;
}

const CLIENT_VPN_ORG_RE =
  /(artikel10|mullvad|proton|nordvpn|tefincom|expressvpn|surfshark|cyberghost|private internet access|\bm247\b|datacamp limited|windscribe|\bivpn\b|icloud private relay|cloudflare warp|\bvpn\b)/i;

const FRIENDLY_TZ_LOCATION: Record<string, string> = {
  "Asia/Dubai": "🇦🇪 Dubai, AE",
  "Asia/Kolkata": "🇮🇳 India",
  "Asia/Calcutta": "🇮🇳 India",
  "Europe/London": "🇬🇧 London, UK",
  "Europe/Berlin": "🇩🇪 Berlin, DE",
  "America/New_York": "🇺🇸 New York, US",
  "America/Los_Angeles": "🇺🇸 Los Angeles, US",
  "Asia/Singapore": "🇸🇬 Singapore",
};

function inferHistoricalVpn(params: {
  org?: string;
  network?: string;
  location?: string;
  timezone?: string;
}): { vpnDetected: boolean; likelyLocation?: string } {
  const orgHit = CLIENT_VPN_ORG_RE.test(params.org ?? "") || CLIENT_VPN_ORG_RE.test(params.network ?? "");
  let regionMismatch = false;
  if (params.location && params.timezone) {
    const tzPrefix = params.timezone.split("/")[0] ?? "";
    const loc = params.location;
    if (
      (tzPrefix === "Asia" && /\b(DE|NL|FR|GB|UK|CH|SE|US|CA)\b/.test(loc)) ||
      (tzPrefix === "America" && /\b(DE|NL|SG|IN|AE|JP)\b/.test(loc)) ||
      (tzPrefix === "Europe" && /\b(US|CA|SG|IN|AE|JP)\b/.test(loc))
    ) {
      regionMismatch = true;
    }
  }
  if (!orgHit && !regionMismatch) return { vpnDetected: false };
  return {
    vpnDetected: true,
    likelyLocation: params.timezone ? FRIENDLY_TZ_LOCATION[params.timezone] ?? params.timezone : undefined,
  };
}

export function relativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function formatDuration(seconds: number): string {
  if (seconds <= 0) return "—";
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function formatDueIn(iso: string): { label: string; overdue: boolean } {
  const diffMs = new Date(iso).getTime() - Date.now();
  const absHrs = Math.abs(Math.round(diffMs / 3_600_000));
  if (diffMs < 0) {
    return { label: absHrs < 1 ? "overdue" : `${absHrs}h overdue`, overdue: true };
  }
  if (absHrs < 1) {
    const mins = Math.max(1, Math.round(diffMs / 60_000));
    return { label: `in ${mins}m`, overdue: false };
  }
  return { label: `in ${absHrs}h`, overdue: false };
}

export function formatVisitorLocalTime(iso: string, timezone?: string): string | undefined {
  if (!timezone) return undefined;
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return undefined;
  }
}

function parseReferrerHost(referrer: unknown): string | undefined {
  if (typeof referrer !== "string" || !referrer.trim()) return undefined;
  try {
    const host = new URL(referrer).hostname.replace(/^www\./, "");
    return host || undefined;
  } catch {
    return undefined;
  }
}

export function extractVisitorIntel(event: InboxEvent): VisitorIntel {
  const p = event.payload;
  const rawProfile =
    p.profile && typeof p.profile === "object" && !Array.isArray(p.profile)
      ? (p.profile as Record<string, unknown>)
      : undefined;

  const profile: VisitorProfileSummary | undefined = rawProfile
    ? {
        visitCount: Number(rawProfile.visitCount ?? 1),
        cvClickCount: Number(rawProfile.cvClickCount ?? 0),
        ctaClickCount: Number(rawProfile.ctaClickCount ?? 0),
        redirectClickCount: Number(rawProfile.redirectClickCount ?? 0),
        refUniqueVisitors: Number(rawProfile.refUniqueVisitors ?? 1),
        isNewVisitor: Boolean(rawProfile.isNewVisitor ?? true),
        isRepeat: Number(rawProfile.visitCount ?? 1) > 1 || rawProfile.isNewVisitor === false,
        recentJourney: Array.isArray(rawProfile.recentJourney)
          ? rawProfile.recentJourney.map(String).filter(Boolean)
          : [],
        clickedLinks: Array.isArray(rawProfile.clickedLinks)
          ? rawProfile.clickedLinks.map(String).filter(Boolean)
          : [],
        firstSeenAt: typeof rawProfile.firstSeenAt === "string" ? rawProfile.firstSeenAt : undefined,
      }
    : undefined;

  const action = typeof p.action === "string" ? p.action : undefined;
  const label = typeof p.label === "string" ? p.label : undefined;
  const location = typeof p.location === "string" ? p.location : undefined;
  const device = typeof p.device === "string" ? p.device : undefined;
  const timezone = typeof p.timezone === "string" ? p.timezone : undefined;
  const org = typeof p.org === "string" && p.org.trim() ? p.org.trim() : undefined;
  const network = typeof p.network === "string" && p.network.trim() ? p.network.trim() : undefined;
  const networkDomain =
    typeof p.networkDomain === "string" && p.networkDomain.trim()
      ? p.networkDomain.trim()
      : undefined;
  const inferredVpn = inferHistoricalVpn({ org, network, location, timezone });
  const vpnDetected = Boolean(p.vpnDetected) || inferredVpn.vpnDetected;
  const likelyLocation =
    typeof p.likelyLocation === "string" && p.likelyLocation.trim()
      ? p.likelyLocation.trim()
      : inferredVpn.likelyLocation;

  const networkType =
    vpnDetected || p.networkType === "vpn"
      ? "vpn"
      : p.networkType === "corporate" || p.networkType === "isp"
        ? p.networkType
        : org
          ? "corporate"
          : undefined;
  const referrerHost = parseReferrerHost(p.referrer);
  const visitorLocalTime = formatVisitorLocalTime(event.receivedAt, timezone);

  const badges: VisitorIntel["badges"] = [];
  if (vpnDetected) {
    badges.push({
      label: likelyLocation ? `VPN · real ${likelyLocation}` : "VPN",
      tone: "warning",
    });
  }
  if (action === "cv_click" || (profile && profile.cvClickCount > 0)) {
    badges.push({ label: "CV CLICK", tone: "warning" });
  }
  if (profile?.isRepeat) {
    badges.push({ label: `REPEAT ${profile.visitCount}x`, tone: "primary" });
  }
  if (!vpnDetected && networkType === "corporate" && (org || networkDomain)) {
    badges.push({ label: `CORP · ${org ?? networkDomain}`, tone: "success" });
  } else if (!vpnDetected && network) {
    badges.push({ label: `ISP · ${network}`, tone: "neutral" });
  }
  if (referrerHost) {
    badges.push({ label: `via ${referrerHost}`, tone: "neutral" });
  }

  return {
    action,
    label,
    location,
    device,
    timezone,
    visitorLocalTime,
    referrerHost,
    org,
    network,
    networkDomain,
    networkType,
    vpnDetected,
    likelyLocation,
    profile,
    badges,
  };
}

export function extractRefTag(event: InboxEvent): string {
  const ref = event.payload.ref;
  return typeof ref === "string" && ref.trim() ? `?ref=${ref}` : event.source;
}

export function extractHeadline(event: InboxEvent): string {
  if (typeof event.payload.headline === "string" && event.payload.headline.trim()) {
    return event.payload.headline;
  }
  if (event.type === "tagged_link.visit") {
    const action = typeof event.payload.action === "string" ? event.payload.action : "";
    const label = typeof event.payload.label === "string" ? event.payload.label : "";
    const path = typeof event.payload.path === "string" ? event.payload.path : "/";

    if (action === "cv_click") {
      return label ? `Clicked CV — ${label}` : `Clicked CV (${path})`;
    }
    if (action === "cta_click") {
      return label ? `Clicked CTA — ${label}` : `Clicked CTA (${path})`;
    }
    if (action === "redirect_click") {
      return label ? `Opened ${label}` : `Clicked redirect (${path})`;
    }
    return label ? `${label} (${path})` : `Visited ${path}`;
  }
  return `${event.source} · ${event.type}`;
}

export function extractMetaLine(event: InboxEvent): string {
  const intel = extractVisitorIntel(event);
  const parts: string[] = [];
  if (intel.location) parts.push(intel.location);
  if (intel.visitorLocalTime) parts.push(intel.visitorLocalTime);
  if (intel.device) parts.push(intel.device);
  if (intel.org) parts.push(intel.org);
  if (parts.length === 0 && typeof event.payload.path === "string" && event.payload.path) {
    parts.push(event.payload.path);
  }
  parts.push(extractRefTag(event));
  return parts.join(" · ");
}

export function extractJourney(event: InboxEvent): string[] {
  const intel = extractVisitorIntel(event);
  if (intel.profile && intel.profile.recentJourney.length > 0) {
    return intel.profile.recentJourney;
  }
  const raw = event.payload.journey;
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item)).filter(Boolean);
  }
  return [];
}
