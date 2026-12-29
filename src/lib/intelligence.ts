export type VisitAction =
  | "visit"
  | "cv_click"
  | "cta_click"
  | "outbound_click"
  | "project_click";

export type LeadTier = "hot" | "returning" | "warm";

export interface NormalizedVisit {
  baseRef: string;
  rawRef: string;
  action: VisitAction;
  label: string;
  journeyStep: string;
  isNamedRef: boolean;
}

export interface VisitorProfileSnapshot {
  ref: string;
  visitorKey: string;
  firstSeenAt: string;
  lastSeenAt: string;
  previousSeenAt?: string;
  visitCount: number;
  cvClickCount: number;
  ctaClickCount: number;
  redirectClickCount: number;
  clickedLinks: string[];
  recentJourney?: string[];
  lastLocation?: string;
  isNewVisitor: boolean;
  isNewVisitSession: boolean;
  refUniqueVisitors: number;
}

const RESUME_PATH_LABELS: Record<string, string> = {
  "/resume/nav": 'Navbar ("Resume")',
  "/resume/nav-mobile": 'Mobile Menu ("Resume")',
  "/resume/hero": 'Hero ("Check CV")',
  "/resume/contact": 'Contact ("CV PDF")',
  "/resume/footer": 'Footer ("CV PDF")',
  "/resume": "Resume / CV",
};

const GENERIC_REFS = new Set(["organic", "direct", "resume-click", "unknown"]);

/**
 * Public broadcast/social bio channels where multiple unique visitors are normal
 * followers — not "internal link sharing" inside a private company.
 */
const PUBLIC_CHANNEL_PREFIXES = [
  "instagram",
  "tiktok",
  "threads",
  "linkedin",
  "twitter",
  "x",
  "github",
  "substack",
  "youtube",
  "facebook",
  "reddit",
  "devto",
  "medium",
  "resume",
  "portfolio",
  "bio",
  "hn",
];

export function isNamedRef(ref: string): boolean {
  return !GENERIC_REFS.has(ref.toLowerCase());
}

export function isPublicChannelRef(ref: string): boolean {
  const lower = ref.trim().toLowerCase();
  return PUBLIC_CHANNEL_PREFIXES.some(
    (prefix) => lower === prefix || lower.startsWith(`${prefix}-`) || lower.startsWith(`${prefix}_`),
  );
}

/**
 * Normalizes both legacy payloads (e.g. `ref: "stripe-resume"` or `"resume-click"`)
 * and structured payloads (`ref: "stripe", action: "cv_click", label: "..."`)
 * into a unified baseRef + action + human label + compact journey step.
 */
export function normalizeVisitInput(input: {
  ref: string;
  path: string;
  action?: VisitAction;
  label?: string;
}): NormalizedVisit {
  const rawRef = input.ref.trim();
  const path = input.path.trim() || "/";
  let baseRef = rawRef;
  let action: VisitAction = input.action ?? "visit";

  if (rawRef.toLowerCase() === "resume-click") {
    baseRef = "organic";
    if (!input.action) action = "cv_click";
  } else if (rawRef.toLowerCase().endsWith("-resume") && rawRef.length > "-resume".length) {
    baseRef = rawRef.slice(0, -"-resume".length);
    if (!input.action) action = "cv_click";
  } else if (path.startsWith("/resume") && !input.action) {
    action = "cv_click";
  } else if (path.startsWith("/cta/") && !input.action) {
    action = "cta_click";
  } else if (path.startsWith("/outbound/") && !input.action) {
    action = "outbound_click";
  } else if (path.startsWith("/project/") && !input.action) {
    action = "project_click";
  }

  const label =
    input.label?.trim() ||
    RESUME_PATH_LABELS[path] ||
    (action === "cv_click" ? "Resume / CV" : path);

  const journeyStep =
    action === "visit"
      ? `Landed ${path}`
      : action === "cv_click"
        ? `Clicked CV (${label})`
        : label;

  return {
    baseRef,
    rawRef,
    action,
    label,
    journeyStep,
    isNamedRef: isNamedRef(baseRef),
  };
}

/** Formats a ref tag into a clean display name (e.g. "stripe" -> "Stripe", "resume" -> "Resume PDF"). */
export function formatRefName(ref: string): string {
  const clean = ref.trim();
  const lower = clean.toLowerCase();
  if (!clean || lower === "organic" || lower === "direct") return "Organic";
  if (lower === "resume" || lower === "resume-pdf") return "Resume PDF";
  return clean
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => (part.length <= 2 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1)))
    .join(" ");
}

/** Extracts a concise non-PII device label from a browser User-Agent string. */
export function parseDeviceInfo(userAgent?: string): string {
  if (!userAgent) return "Unknown device";
  const ua = userAgent;

  if (/iPhone/i.test(ua)) return "Mobile (iPhone)";
  if (/iPad/i.test(ua)) return "Tablet (iPad)";
  if (/Android/i.test(ua)) {
    return /Mobile/i.test(ua) ? "Mobile (Android)" : "Tablet (Android)";
  }
  if (/Macintosh|Mac OS X/i.test(ua)) return "Desktop (macOS)";
  if (/Windows/i.test(ua)) return "Desktop (Windows)";
  if (/CrOS/i.test(ua)) return "Desktop (ChromeOS)";
  if (/Linux/i.test(ua)) return "Desktop (Linux)";
  return "Browser";
}

/** Extracts clean referrer hostname, ignoring empty or self-referrers. */
export function formatReferrerHost(referrer?: string, selfHost = "roshansahani.dev"): string | undefined {
  if (!referrer || !referrer.trim()) return undefined;
  try {
    const host = new URL(referrer).hostname.replace(/^www\./i, "");
    if (!host || host.toLowerCase() === selfHost.toLowerCase()) return undefined;
    return host;
  } catch {
    return undefined;
  }
}

/**
 * Formats elapsed time between a visitor's previous sighting and now.
 * Returns undefined if gap is under 30 minutes (same active session).
 */
export function formatReturnGap(previousIso?: string, currentIso?: string): string | undefined {
  if (!previousIso || !currentIso) return undefined;
  const prevMs = Date.parse(previousIso);
  const currMs = Date.parse(currentIso);
  if (!Number.isFinite(prevMs) || !Number.isFinite(currMs)) return undefined;
  const diffSec = Math.floor((currMs - prevMs) / 1000);
  if (diffSec < 30 * 60) return undefined;

  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} min${mins === 1 ? "" : "s"} later`;

  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} later`;

  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} later`;

  const months = Math.floor(days / 30);
  return `${months} month${months === 1 ? "" : "s"} later`;
}

export function ordinalVisit(n: number): string {
  if (n <= 1) return "first visit";
  if (n === 2) return "second visit";
  if (n === 3) return "third visit";
  return `visit #${n}`;
}

function formatLocationLine(params: {
  location?: string;
  org?: string;
  timezone?: string;
  vpnDetected?: boolean;
  likelyLocation?: string;
}): string | undefined {
  const loc = params.location?.trim();
  const org = params.org?.trim();
  const tz = params.timezone?.trim();
  const likely = params.likelyLocation?.trim();

  if (params.vpnDetected) {
    const exitInfo = [loc, org ? `via ${org}` : undefined].filter(Boolean).join(" ");
    if (likely) {
      return `📍 Where: ${likely} (likely real · 🛡️ VPN${exitInfo ? ` · exit ${exitInfo}` : ""})`;
    }
    const base = [exitInfo, tz ? `(${tz})` : undefined].filter(Boolean).join(" ");
    return base ? `📍 Where: 🛡️ VPN · ${base}` : "📍 Where: 🛡️ VPN detected";
  }

  const parts: string[] = [];
  if (loc) parts.push(loc);
  if (org) parts.push(`via ${org}`);
  if (tz && (!loc || !loc.includes(tz))) {
    parts.push(`(${tz})`);
  }
  if (parts.length === 0) return undefined;
  return `📍 Where: ${parts.join(" ")}`;
}

export interface ScoredAlert {
  tier: LeadTier;
  title: string;
  summary: string;
  formattedText: string;
}

export function buildVisitAlert(params: {
  baseRef: string;
  path: string;
  action: VisitAction;
  label: string;
  referrer?: string;
  device?: string;
  timezone?: string;
  location?: string;
  org?: string;
  vpnDetected?: boolean;
  likelyLocation?: string;
  receivedAt: string;
  profile?: Partial<VisitorProfileSnapshot>;
}): ScoredAlert {
  const refName = formatRefName(params.baseRef);
  const named = isNamedRef(params.baseRef);
  const publicChannel = isPublicChannelRef(params.baseRef);
  const visitCount = Number(params.profile?.visitCount ?? 1);
  const cvClickCount = Number(params.profile?.cvClickCount ?? (params.action === "cv_click" ? 1 : 0));
  const ctaClickCount = Number(
    params.profile?.ctaClickCount ?? (params.action === "cta_click" ? 1 : 0),
  );
  const redirectClickCount = Number(params.profile?.redirectClickCount ?? 0);
  const clickedLinks = Array.isArray(params.profile?.clickedLinks)
    ? params.profile.clickedLinks.map(String)
    : [];
  const recentJourney = Array.isArray(params.profile?.recentJourney)
    ? params.profile.recentJourney.map(String)
    : [];
  const refUniqueVisitors = Number(params.profile?.refUniqueVisitors ?? 1);
  const isNewVisitor = Boolean(params.profile?.isNewVisitor ?? visitCount <= 1);
  const gap = formatReturnGap(params.profile?.previousSeenAt, params.receivedAt);
  const isReturning = visitCount >= 2 || Boolean(gap);
  // Only flag "internal link sharing" for private/company refs (e.g. stripe, stealth-fintech),
  // NOT public bio links (instagram, tiktok, threads, linkedin) where many people click normally.
  const isForwarded = named && !publicChannel && isNewVisitor && refUniqueVisitors >= 2;
  const referrerHost = formatReferrerHost(params.referrer);
  const resolvedLocation = params.location ?? params.profile?.lastLocation;

  // Intent tiering
  let tier: LeadTier = "warm";
  if (
    params.action === "cta_click" ||
    (isReturning && (params.action === "cv_click" || cvClickCount >= 2)) ||
    isForwarded ||
    visitCount >= 3
  ) {
    tier = "hot";
  } else if (isReturning || params.action === "cv_click" || params.action === "project_click") {
    tier = "returning";
  }

  const who = named ? `your ${refName} visitor` : "someone";
  const whoCap = named ? `${refName} visitor` : "Someone";
  const gapSuffix = gap ? ` (${gap})` : "";

  let headline: string;
  let detailSentence: string;
  let nextMove: string;

  if (params.action === "cta_click") {
    headline = `🔥 Hey Roshan — HOT LEAD! ${whoCap} clicked "${params.label}"${gapSuffix}`;
    detailSentence = `High intent right now on ${params.path}.`;
    nextMove =
      params.path.includes("book") || params.path.includes("demo")
        ? "Watch Cal.com / inbox — if no booking lands in 2h, send a quick personal follow-up."
        : "They're actively reaching out — stay ready to reply fast.";
  } else if (isForwarded && params.action === "cv_click") {
    headline = `🔥 Hey Roshan — your ${refName} link was shared! (Person #${refUniqueVisitors} clicked your CV)`;
    detailSentence = `A new person from ${refName} just opened your CV via ${params.label}.`;
    nextMove = "Your profile was likely forwarded to a hiring manager or founder — big buying signal.";
  } else if (isForwarded) {
    headline = `🔥 Hey Roshan — your ${refName} link was shared! (Person #${refUniqueVisitors})`;
    detailSentence = `A second person from ${refName} just landed on ${params.path}${referrerHost ? ` from ${referrerHost}` : ""}.`;
    nextMove = `Internal sharing inside ${refName} — expect a closer look at your projects or CV soon.`;
  } else if (params.action === "cv_click" && isReturning) {
    const cvPhrase = cvClickCount >= 2 ? "clicked CV again" : "clicked your CV";
    headline = `🔥 Hey Roshan — HOT LEAD! ${whoCap} returned${gapSuffix}, ${ordinalVisit(visitCount)}, ${cvPhrase}`;
    detailSentence = `Button clicked: ${params.label} (${params.path}).`;
    nextMove = named
      ? `Strong hiring signal — follow up with your ${refName} contact today while you're top of mind.`
      : "Repeat CV viewer — they're seriously comparing candidates right now.";
  } else if (params.action === "cv_click") {
    headline = `📄 Hey Roshan — ${who} clicked your CV (${params.label})`;
    detailSentence = `Opened Resume / CV from ${params.path}.`;
    nextMove = named
      ? `${refName} is reviewing your resume — keep an eye out for GitHub/project clicks next.`
      : "Someone is checking your CV — watch for follow-up project or LinkedIn clicks.";
  } else if (params.action === "project_click") {
    headline = `🚀 Hey Roshan — ${who} checked out ${params.label}${gapSuffix}`;
    detailSentence = `They're digging into your actual builds (${params.path}).`;
    nextMove = "Great technical signal — remember this project if they reach out for an interview.";
  } else if (params.action === "outbound_click") {
    headline = `🔗 Hey Roshan — ${who} clicked ${params.label}${gapSuffix}`;
    detailSentence = `Outbound profile click from ${params.path}.`;
    nextMove = "They're checking your external credibility (LinkedIn/GitHub/Socials).";
  } else if (isReturning) {
    headline = `${tier === "hot" ? "🔥 Hey Roshan — HOT LEAD!" : "🔁 Hey Roshan —"} ${whoCap} returned${gapSuffix} (${ordinalVisit(visitCount)})`;
    detailSentence = `Came back to ${params.path}${referrerHost ? ` from ${referrerHost}` : ""}.`;
    nextMove = named
      ? `${refName} came back on their own — a light touchpoint or follow-up works great now.`
      : "Returning visitor — watch if they open your CV or book a call.";
  } else {
    headline = `👀 Hey Roshan — ${who} just landed on ${params.path}`;
    detailSentence = `First visit${referrerHost ? ` from ${referrerHost}` : ""}.`;
    nextMove = "Warm signal — see if they explore a project or open your CV next.";
  }

  const lines: string[] = [detailSentence];

  const locLine = formatLocationLine({
    location: resolvedLocation,
    org: params.org,
    timezone: params.timezone,
    vpnDetected: params.vpnDetected,
    likelyLocation: params.likelyLocation,
  });
  if (locLine) lines.push(locLine);

  if (recentJourney.length >= 2) {
    lines.push(`🧭 Journey: ${recentJourney.join(" → ")}`);
  }

  const statsParts: string[] = [`${visitCount} ${visitCount === 1 ? "visit" : "visits"}`];
  if (cvClickCount > 0) {
    statsParts.push(`${cvClickCount} CV ${cvClickCount === 1 ? "click" : "clicks"}`);
  }
  if (ctaClickCount > 0) {
    statsParts.push(`${ctaClickCount} CTA ${ctaClickCount === 1 ? "click" : "clicks"}`);
  }
  if (redirectClickCount > 0 || clickedLinks.length > 0) {
    const linksLabel = clickedLinks.length > 0 ? ` (${clickedLinks.slice(0, 3).join(", ")})` : "";
    statsParts.push(
      `${redirectClickCount || clickedLinks.length} resume link click${redirectClickCount === 1 ? "" : "s"}${linksLabel}`,
    );
  }
  if (named && refUniqueVisitors >= 2) {
    statsParts.push(`${refUniqueVisitors} people from ${refName}`);
  }
  if (params.device) {
    statsParts.push(params.device);
  }
  lines.push(`📊 Stats: ${statsParts.join(" · ")}`);
  lines.push(`💡 Move: ${nextMove}`);

  const summary = lines.join("\n");
  return {
    tier,
    title: headline,
    summary,
    formattedText: `${headline}\n${summary}`,
  };
}

export function buildRedirectAlert(params: {
  slug: string;
  ref: string;
  targetUrl: string;
  label?: string;
  referrer?: string;
  device?: string;
  location?: string;
  org?: string;
  receivedAt: string;
  profile?: Partial<VisitorProfileSnapshot>;
}): ScoredAlert {
  const refName = formatRefName(params.ref);
  const named = isNamedRef(params.ref);
  const linkName = params.label?.trim() || formatRefName(params.slug);
  const visitCount = Number(params.profile?.visitCount ?? 1);
  const cvClickCount = Number(params.profile?.cvClickCount ?? 0);
  const redirectClickCount = Number(params.profile?.redirectClickCount ?? 1);
  const refUniqueVisitors = Number(params.profile?.refUniqueVisitors ?? 1);
  const recentJourney = Array.isArray(params.profile?.recentJourney)
    ? params.profile.recentJourney.map(String)
    : [];
  const gap = formatReturnGap(params.profile?.previousSeenAt, params.receivedAt);
  const isReturning = visitCount >= 2 || Boolean(gap) || redirectClickCount >= 2;
  const referrerHost = formatReferrerHost(params.referrer);
  const resolvedLocation = params.location ?? params.profile?.lastLocation;

  const isResumeSource =
    params.ref.toLowerCase() === "resume" || params.ref.toLowerCase().includes("resume");

  const tier: LeadTier = isReturning ? "hot" : "returning";
  const gapSuffix = gap ? ` (${gap})` : "";

  let headline: string;
  let detailSentence: string;
  let nextMove: string;

  if (isResumeSource) {
    headline = isReturning
      ? `🔥 Hey Roshan — Resume PDF reader is back${gapSuffix} & clicked ${linkName}!`
      : `📄 Hey Roshan — someone clicked ${linkName} inside your Resume PDF!`;
    detailSentence = `Tracked link: /r/${params.slug}?ref=${params.ref} → ${params.targetUrl}`;
    nextMove =
      params.slug.toLowerCase().includes("github") || params.slug.toLowerCase().includes("lambda")
        ? "They're inspecting your code straight from your PDF — strong technical screen signal."
        : params.slug.toLowerCase().includes("cal")
          ? "They clicked your booking link from your resume — watch Cal.com!"
          : "Active resume review happening right now.";
  } else if (named) {
    headline = isReturning
      ? `🔥 Hey Roshan — HOT LEAD! ${refName} visitor returned${gapSuffix} & clicked ${linkName}`
      : `🔗 Hey Roshan — your ${refName} visitor clicked ${linkName}`;
    detailSentence = `Tracked link: /r/${params.slug}?ref=${params.ref} → ${params.targetUrl}`;
    nextMove = `Someone from ${refName} followed your tracked ${linkName} link — good moment to stay sharp for a reply.`;
  } else {
    headline = `🔗 Hey Roshan — someone clicked ${linkName} (/r/${params.slug})`;
    detailSentence = `Target: ${params.targetUrl}`;
    nextMove = "Tracked redirect click recorded in your Doorman inbox.";
  }

  const lines: string[] = [detailSentence];
  if (referrerHost) lines.push(`From: ${referrerHost}`);

  const locLine = formatLocationLine({
    location: resolvedLocation,
    org: params.org,
  });
  if (locLine) lines.push(locLine);

  if (recentJourney.length >= 2) {
    lines.push(`🧭 Journey: ${recentJourney.join(" → ")}`);
  }

  const statsParts: string[] = [`${visitCount} ${visitCount === 1 ? "visit" : "visits"}`];
  if (cvClickCount > 0) {
    statsParts.push(`${cvClickCount} CV ${cvClickCount === 1 ? "click" : "clicks"}`);
  }
  statsParts.push(
    `${redirectClickCount} link ${redirectClickCount === 1 ? "click" : "clicks"}`,
  );
  if (named && refUniqueVisitors >= 2) {
    statsParts.push(`${refUniqueVisitors} people from ${refName}`);
  }
  if (params.device) statsParts.push(params.device);

  lines.push(`📊 Stats: ${statsParts.join(" · ")}`);
  lines.push(`💡 Move: ${nextMove}`);

  const summary = lines.join("\n");
  return {
    tier,
    title: headline,
    summary,
    formattedText: `${headline}\n${summary}`,
  };
}
