/** Minimal User-Agent parsing (browser + OS) for the admin device list.
 *  No dependency: only what the "linked devices" table shows. */

export interface ParsedUserAgent {
  browser: string | null;
  os: string | null;
}

export function parseUserAgent(ua: string): ParsedUserAgent {
  if (!ua || typeof ua !== "string") return { browser: null, os: null };

  let browser: string | null = null;
  if (/Edg\//.test(ua)) browser = "Edge";
  else if (/OPR\//.test(ua)) browser = "Opera";
  else if (/SamsungBrowser\//.test(ua)) browser = "Samsung Internet";
  else if (/Firefox\//.test(ua)) browser = "Firefox";
  else if (/Chrome\//.test(ua) && !/Chromium/.test(ua)) browser = "Chrome";
  else if (/Chromium\//.test(ua)) browser = "Chromium";
  else if (/Version\/[\d.]+.*Safari\//.test(ua)) browser = "Safari";

  let os: string | null = null;
  if (/iPhone|iPad|iPod/.test(ua)) os = "iOS";
  else if (/Android/.test(ua)) os = "Android";
  else if (/Windows/.test(ua)) os = "Windows";
  else if (/Mac OS X/.test(ua)) os = "macOS";
  else if (/Linux/.test(ua)) os = "Linux";

  return { browser, os };
}
