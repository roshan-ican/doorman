import { createHash } from "node:crypto";

export interface GeoHint {
  city?: string;
  region?: string;
  country?: string;
  countryCode?: string;
  org?: string;
  /** Raw ASN/network org name (used for crawler detection & ISP visibility). */
  rawOrg?: string;
  /** Corporate/network domain from ASN lookup (e.g. "emiratesnbd.com"). */
  domain?: string;
  /** Distinguishes corporate/office networks from residential/mobile ISPs. */
  networkType?: "corporate" | "isp" | "vpn";
  /** IANA timezone of the IP exit node (from ipwho.is). */
  ipTimezone?: string;
  /** True when visitor appears to be behind a VPN, Tor exit, or privacy proxy. */
  vpnDetected?: boolean;
  vpnReason?: "vpn_org" | "timezone_mismatch" | "both";
  /** Likely physical location derived from browser timezone when VPN is detected. */
  likelyLocation?: string;
  /** Human-friendly display string, e.g. "🇺🇸 San Francisco, US" */
  display: string;
  source: "ip" | "timezone";
}

export interface GeoLookup {
  resolve(params: { sourceIp?: string; timezone?: string }): Promise<GeoHint | undefined>;
}

const PRIVATE_OR_DOC_IP_PATTERNS: RegExp[] = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^169\.254\./,
  /^0\./,
  // RFC 5737 documentation / test ranges (used in unit tests & chaos demos)
  /^192\.0\.2\./,
  /^198\.51\.100\./,
  /^203\.0\.113\./,
  /^::1$/,
  /^fe80:/i,
  /^fc/i,
  /^fd/i,
];

const GENERIC_ISP_KEYWORDS = [
  "comcast",
  "verizon",
  "at&t",
  "t-mobile",
  "charter",
  "spectrum",
  "cox",
  "etisalat",
  "emirates telecommunications",
  "du ",
  "jio",
  "airtel",
  "vodafone",
  "bt ",
  "virgin media",
  "sky uk",
  "bell canada",
  "rogers",
  "telstra",
  "singtel",
  "deutsche telekom",
  "orange",
  "cloudflare",
  "fastly",
  "akamai",
  "digitalocean",
  "hetzner",
  "ovh",
];

export function isPublicRoutableIp(ip?: string): boolean {
  if (!ip) return false;
  const clean = ip.trim();
  if (!clean || clean === "unknown" || clean === "localhost") return false;
  return !PRIVATE_OR_DOC_IP_PATTERNS.some((re) => re.test(clean));
}

export function countryCodeToFlag(code?: string): string {
  if (!code || !/^[a-zA-Z]{2}$/.test(code)) return "";
  const upper = code.toUpperCase();
  return String.fromCodePoint(
    0x1f1e6 + upper.charCodeAt(0) - 65,
    0x1f1e6 + upper.charCodeAt(1) - 65,
  );
}

/**
 * Derives a readable city/region hint from an IANA timezone string
 * (e.g. "America/Los_Angeles" -> "Los Angeles (America)").
 */
export function geoFromTimezone(timezone?: string): GeoHint | undefined {
  if (!timezone || !timezone.includes("/")) return undefined;
  const parts = timezone.split("/").filter(Boolean);
  const rawCity = parts[parts.length - 1]?.replace(/_/g, " ").trim();
  const area = parts[0]?.replace(/_/g, " ").trim();
  if (!rawCity) return undefined;

  const knownFriendly: Record<string, string> = {
    "America/Los_Angeles": "🇺🇸 US West (Los Angeles)",
    "America/New_York": "🇺🇸 US East (New York)",
    "America/Chicago": "🇺🇸 US Central (Chicago)",
    "America/Denver": "🇺🇸 US Mountain (Denver)",
    "America/Toronto": "🇨🇦 Toronto, CA",
    "Europe/London": "🇬🇧 London, UK",
    "Europe/Berlin": "🇩🇪 Berlin, DE",
    "Europe/Paris": "🇫🇷 Paris, FR",
    "Europe/Amsterdam": "🇳🇱 Amsterdam, NL",
    "Asia/Dubai": "🇦🇪 Dubai, AE",
    "Asia/Kolkata": "🇮🇳 India",
    "Asia/Calcutta": "🇮🇳 India",
    "Asia/Singapore": "🇸🇬 Singapore",
    "Asia/Tokyo": "🇯🇵 Tokyo, JP",
    "Australia/Sydney": "🇦🇺 Sydney, AU",
  };

  return {
    city: rawCity,
    region: area,
    display: knownFriendly[timezone] ?? `${rawCity}${area ? ` (${area})` : ""}`,
    source: "timezone",
  };
}

const VPN_PROXY_ORG_PATTERNS: RegExp[] = [
  /artikel10/i,
  /mullvad/i,
  /proton\s*(ag|vpn)?/i,
  /nordvpn|tefincom/i,
  /expressvpn/i,
  /surfshark/i,
  /cyberghost/i,
  /private internet access/i,
  /\bm247\b/i,
  /datacamp limited/i,
  /windscribe/i,
  /\bivpn\b/i,
  /icloud private relay/i,
  /cloudflare warp/i,
  /\btor\b.*(exit|relay|node)/i,
  /\bvpn\b/i,
];

export function isKnownVpnOrg(org?: string): boolean {
  if (!org) return false;
  return VPN_PROXY_ORG_PATTERNS.some((re) => re.test(org));
}

function getTimezoneOffsetMinutes(tz: string, referenceDate = new Date()): number | undefined {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      timeZoneName: "shortOffset",
    }).formatToParts(referenceDate);
    const tzName = parts.find((p) => p.type === "timeZoneName")?.value;
    if (!tzName) return undefined;
    if (tzName === "GMT" || tzName === "UTC") return 0;
    const match = tzName.match(/GMT([+-])(\d{1,2})(?::?(\d{2}))?/i);
    if (!match) return undefined;
    const sign = match[1] === "-" ? -1 : 1;
    const hours = Number(match[2] ?? 0);
    const mins = Number(match[3] ?? 0);
    return sign * (hours * 60 + mins);
  } catch {
    return undefined;
  }
}

export function detectVpn(params: {
  rawOrg?: string;
  ipTimezone?: string;
  browserTimezone?: string;
}): {
  vpnDetected: boolean;
  vpnReason?: "vpn_org" | "timezone_mismatch" | "both";
  likelyLocation?: string;
} {
  const orgHit = isKnownVpnOrg(params.rawOrg);
  let tzMismatch = false;

  if (params.ipTimezone && params.browserTimezone && params.ipTimezone !== params.browserTimezone) {
    const ipOff = getTimezoneOffsetMinutes(params.ipTimezone);
    const brOff = getTimezoneOffsetMinutes(params.browserTimezone);
    if (ipOff !== undefined && brOff !== undefined && Math.abs(ipOff - brOff) >= 60) {
      tzMismatch = true;
    }
  }

  if (!orgHit && !tzMismatch) {
    return { vpnDetected: false };
  }

  const vpnReason = orgHit && tzMismatch ? "both" : orgHit ? "vpn_org" : "timezone_mismatch";
  const likelyLocation = geoFromTimezone(params.browserTimezone)?.display;
  return { vpnDetected: true, vpnReason, likelyLocation };
}

function cleanOrgHint(org?: string): string | undefined {
  if (!org) return undefined;
  const trimmed = org.trim();
  if (!trimmed || trimmed.length > 48) return undefined;
  const lower = trimmed.toLowerCase();
  if (GENERIC_ISP_KEYWORDS.some((kw) => lower.includes(kw))) return undefined;
  return trimmed;
}

/**
 * Privacy-first, fail-open IP geo resolver:
 * - Never logs or stores raw IPs (in-memory cache keys are SHA-256 hashed)
 * - Strict 700ms timeout so redirects and visit beacons stay fast
 * - Gracefully falls back to browser timezone hint when IP lookup is unavailable
 */
export class IpWhoisGeoLookup implements GeoLookup {
  private readonly cache = new Map<string, { hint?: GeoHint; expiresAt: number }>();

  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 700,
    private readonly cacheTtlMs = 60 * 60 * 1000,
  ) {}

  async resolve(params: { sourceIp?: string; timezone?: string }): Promise<GeoHint | undefined> {
    const tzFallback = geoFromTimezone(params.timezone);

    if (!isPublicRoutableIp(params.sourceIp)) {
      return tzFallback;
    }

    const ip = params.sourceIp!.trim();
    const cacheKey = createHash("sha256").update(ip, "utf8").digest("hex").slice(0, 20);
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      if (!cached.hint) return tzFallback;
      const vpn = detectVpn({
        rawOrg: cached.hint.rawOrg,
        ipTimezone: cached.hint.ipTimezone,
        browserTimezone: params.timezone,
      });
      return {
        ...cached.hint,
        ...(vpn.vpnDetected ? vpn : { vpnDetected: false, vpnReason: undefined, likelyLocation: undefined }),
        networkType: vpn.vpnDetected ? "vpn" : cached.hint.networkType,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const url = `https://ipwho.is/${encodeURIComponent(ip)}?fields=success,city,region,country,country_code,connection,timezone`;
      const res = await this.fetchImpl(url, {
        method: "GET",
        signal: controller.signal,
        headers: { accept: "application/json" },
      });
      if (!res.ok) {
        return tzFallback;
      }

      const data = (await res.json()) as {
        success?: boolean;
        city?: string;
        region?: string;
        country?: string;
        country_code?: string;
        connection?: { org?: string; isp?: string; domain?: string };
        timezone?: { id?: string };
      };

      if (!data.success) {
        this.remember(cacheKey, undefined);
        return tzFallback;
      }

      const flag = countryCodeToFlag(data.country_code);
      const place = [data.city, data.country_code || data.country].filter(Boolean).join(", ");
      if (!place) {
        this.remember(cacheKey, undefined);
        return tzFallback;
      }

      const rawOrg = data.connection?.org?.trim() || data.connection?.isp?.trim() || undefined;
      const org = cleanOrgHint(data.connection?.org);
      const domain = data.connection?.domain?.trim() || undefined;
      const ipTimezone = data.timezone?.id?.trim() || undefined;
      const vpn = detectVpn({
        rawOrg,
        ipTimezone,
        browserTimezone: params.timezone,
      });
      const networkType: "corporate" | "isp" | "vpn" | undefined = vpn.vpnDetected
        ? "vpn"
        : rawOrg
          ? org
            ? "corporate"
            : "isp"
          : undefined;
      const hint: GeoHint = {
        city: data.city,
        region: data.region,
        country: data.country,
        countryCode: data.country_code,
        org,
        rawOrg,
        domain,
        networkType,
        ipTimezone,
        ...(vpn.vpnDetected ? vpn : {}),
        display: `${flag ? `${flag} ` : ""}${place}`,
        source: "ip",
      };

      this.remember(cacheKey, hint);
      return hint;
    } catch {
      return tzFallback;
    } finally {
      clearTimeout(timer);
    }
  }

  private remember(key: string, hint?: GeoHint) {
    if (this.cache.size >= 500) {
      const firstKey = this.cache.keys().next().value;
      if (firstKey) this.cache.delete(firstKey);
    }
    this.cache.set(key, { hint, expiresAt: Date.now() + this.cacheTtlMs });
  }
}

export class StaticGeoLookup implements GeoLookup {
  constructor(private readonly hintsByIp: Record<string, GeoHint> = {}) {}

  async resolve(params: { sourceIp?: string; timezone?: string }): Promise<GeoHint | undefined> {
    if (params.sourceIp && this.hintsByIp[params.sourceIp]) {
      return this.hintsByIp[params.sourceIp];
    }
    return geoFromTimezone(params.timezone);
  }
}
