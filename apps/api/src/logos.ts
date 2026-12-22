import { createHash } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import https from "node:https";
import net from "node:net";
import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { normalizePublicDomain } from "../../../lib/bills";
import { Identity } from "./identity";
import { API_OPTIONS, type ApiOptions, transaction } from "./shared";

export const MAX_LOGO_BYTES = 200 * 1024; // 200 KB
export const LOGO_FETCH_TIMEOUT_MS = 3_000;
export const LOGO_MAX_REDIRECTS = 3;
export const LOGO_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const LOGO_NEGATIVE_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
export const LOGO_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const DEFAULT_LOGO_RATE_LIMIT_MAX = 60;

export class SsrfBlockedError extends Error {
  constructor(message = "Blocked host or IP address") {
    super(message);
    this.name = "SsrfBlockedError";
  }
}

export class LogoFetchError extends Error {
  constructor(
    readonly code:
      | "too_large"
      | "timeout"
      | "too_many_redirects"
      | "invalid_image"
      | "not_found"
      | "upstream_error",
    message: string,
  ) {
    super(message);
    this.name = "LogoFetchError";
  }
}

function isBlockedIpv4Octets(a: number, b: number, c: number, _d: number): boolean {
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function expandIpv6(raw: string): number[] | null {
  let addr = raw.toLowerCase();
  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1) to two hex groups
  const lastColon = addr.lastIndexOf(":");
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes(".")) {
    const ipv4Part = addr.slice(lastColon + 1);
    if (net.isIP(ipv4Part) !== 4) return null;
    const octets = ipv4Part.split(".").map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = addr.split("::");
  if (halves.length > 2) return null;

  const parseSide = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(":");
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(parseInt(token, 16));
    }
    return out;
  };

  const left = parseSide(halves[0]);
  if (!left) return null;
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parseSide(halves[1]);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isBlockedIp(rawIp: string): boolean {
  if (typeof rawIp !== "string" || !rawIp || rawIp.includes("%")) return true;
  const ip = rawIp.trim();
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split(".").map(Number);
    return isBlockedIpv4Octets(parts[0], parts[1], parts[2], parts[3]);
  }
  if (family === 6) {
    const g = expandIpv6(ip);
    if (!g) return true;
    // :: unspecified
    if (g.every((v) => v === 0)) return true;
    // ::1 loopback
    if (g.slice(0, 7).every((v) => v === 0) && g[7] === 1) return true;
    // ::ffff:0:0/96 IPv4-mapped IPv6
    if (g.slice(0, 5).every((v) => v === 0) && g[5] === 0xffff) {
      return isBlockedIpv4Octets(
        (g[6] >> 8) & 0xff,
        g[6] & 0xff,
        (g[7] >> 8) & 0xff,
        g[7] & 0xff,
      );
    }
    // ::/96 deprecated IPv4-compatible
    if (g.slice(0, 6).every((v) => v === 0)) return true;
    // ::ffff:0:0:0/96 IPv4-translated
    if (g.slice(0, 4).every((v) => v === 0) && g[4] === 0xffff && g[5] === 0) {
      return true;
    }
    // 64:ff9b::/96 and 64:ff9b:1::/48 NAT64
    if (g[0] === 0x0064 && g[1] === 0xff9b) return true;
    // fc00::/7 unique local address
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 link-local
    if ((g[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 deprecated site-local
    if ((g[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 multicast
    if ((g[0] & 0xff00) === 0xff00) return true;
    // 100::/64 discard-only
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    // 2001:db8::/32 documentation
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
    // 2001::/23 IETF protocol assignments (includes Teredo 2001::/32)
    if (g[0] === 0x2001 && (g[1] & 0xfe00) === 0x0000) return true;
    // 2002::/16 6to4
    if (g[0] === 0x2002) return true;
    return false;
  }
  return true;
}

const ALLOWED_SVG_TAGS = new Set([
  "svg",
  "g",
  "path",
  "circle",
  "ellipse",
  "rect",
  "line",
  "polyline",
  "polygon",
  "defs",
  "lineargradient",
  "radialgradient",
  "stop",
  "clippath",
  "mask",
  "title",
  "desc",
  "symbol",
  "use",
]);

const DROP_SUBTREE_TAGS = new Set([
  "script",
  "style",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "applet",
  "audio",
  "video",
  "handler",
]);

const ALLOWED_SVG_ATTRS = new Set([
  "xmlns",
  "xmlns:xlink",
  "viewbox",
  "width",
  "height",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "d",
  "points",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-miterlimit",
  "opacity",
  "transform",
  "gradientunits",
  "gradienttransform",
  "spreadmethod",
  "offset",
  "stop-color",
  "stop-opacity",
  "clip-path",
  "clip-rule",
  "mask",
  "id",
  "preserveaspectratio",
  "role",
  "aria-hidden",
  "aria-label",
  "version",
  "href",
  "xlink:href",
]);

const SAFE_ATTR_NAME_CANONICAL: Record<string, string> = {
  viewbox: "viewBox",
  gradientunits: "gradientUnits",
  gradienttransform: "gradientTransform",
  spreadmethod: "spreadMethod",
  preserveaspectratio: "preserveAspectRatio",
};

const SAFE_TAG_NAME_CANONICAL: Record<string, string> = {
  lineargradient: "linearGradient",
  radialgradient: "radialGradient",
  clippath: "clipPath",
};

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : "";
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function isSafeSvgAttributeValue(attrLower: string, rawValue: string): string | null {
  const decoded = decodeBasicEntities(rawValue).trim();
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(decoded)) return null;
  const compact = decoded.replace(/\s+/g, "").toLowerCase();

  if (attrLower === "xmlns") {
    return decoded === "http://www.w3.org/2000/svg" ? decoded : null;
  }
  if (attrLower === "xmlns:xlink") {
    return decoded === "http://www.w3.org/1999/xlink" ? decoded : null;
  }
  if (attrLower === "href" || attrLower === "xlink:href") {
    return /^#[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(decoded) ? decoded : null;
  }

  // Block scriptable schemes, external URLs, CSS expressions
  if (
    compact.includes("javascript:") ||
    compact.includes("vbscript:") ||
    compact.includes("data:") ||
    compact.includes("expression(") ||
    compact.includes("@import")
  ) {
    return null;
  }

  if (/url\s*\(/i.test(decoded)) {
    // Only allow internal fragment references like url(#grad1)
    const stripped = decoded.replace(/url\(\s*['"]?#[A-Za-z_][A-Za-z0-9_.-]{0,127}['"]?\s*\)/g, "");
    if (/url\s*\(/i.test(stripped)) return null;
  }

  if (/(?:https?:)?\/\//i.test(decoded)) {
    return null;
  }

  return decoded;
}

export function sanitizeSvg(raw: Buffer): Buffer | null {
  if (!raw.length || raw.length > MAX_LOGO_BYTES) return null;
  if (raw.includes(0)) return null;

  let text = raw.toString("utf8").trim();
  // Strip UTF-8 BOM
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1).trim();

  // Reject DOCTYPE / ENTITY / processing instructions that can trigger XXE or stylesheets
  if (/<!\s*(?:doctype|entity)/i.test(text)) return null;
  if (/<\?\s*xml-stylesheet/i.test(text)) return null;

  // Strip XML declaration and comments
  text = text.replace(/<\?xml[\s\S]*?\?>/gi, "");
  text = text.replace(/<!--[\s\S]*?-->/g, "");
  // Reject CDATA blocks (commonly used to smuggle script/style payloads)
  if (/<!\[CDATA\[/i.test(text)) return null;

  // Strip dangerous subtrees (script, style, foreignObject, etc.) completely
  for (const dangerous of DROP_SUBTREE_TAGS) {
    const pairRe = new RegExp(
      `<\\s*${dangerous}\\b[^>]*>[\\s\\S]*?<\\s*\\/\\s*${dangerous}\\s*>`,
      "gi",
    );
    const selfRe = new RegExp(`<\\s*${dangerous}\\b[^>]*\\/?>`, "gi");
    text = text.replace(pairRe, "").replace(selfRe, "");
  }

  const tagRe = /<\s*(\/?)\s*([A-Za-z][A-Za-z0-9:_-]*)([^>]*)>/g;
  const attrRe =
    /([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

  const out: string[] = [];
  const stack: string[] = [];
  let sawRootSvg = false;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(text)) !== null) {
    const textChunk = text.slice(lastIndex, match.index);
    lastIndex = tagRe.lastIndex;

    // Preserve plain text only inside title/desc elements
    const parent = stack[stack.length - 1];
    if (textChunk.trim() && (parent === "title" || parent === "desc")) {
      out.push(escapeXmlAttr(textChunk));
    }

    const isClosing = match[1] === "/";
    const rawTag = match[2];
    const tagLower = rawTag.toLowerCase();
    const rawAttrs = match[3] ?? "";
    const isSelfClosing = !isClosing && /\/\s*$/.test(rawAttrs);

    if (!ALLOWED_SVG_TAGS.has(tagLower)) {
      continue;
    }

    const canonicalTag = SAFE_TAG_NAME_CANONICAL[tagLower] ?? tagLower;

    if (isClosing) {
      const idx = stack.lastIndexOf(tagLower);
      if (idx === -1) continue;
      while (stack.length > idx) {
        const popped = stack.pop()!;
        out.push(`</${SAFE_TAG_NAME_CANONICAL[popped] ?? popped}>`);
      }
      continue;
    }

    if (!sawRootSvg) {
      if (tagLower !== "svg") continue;
      sawRootSvg = true;
    }

    const cleanAttrs: string[] = [];
    const seenAttrs = new Set<string>();
    const attrSource = isSelfClosing ? rawAttrs.replace(/\/\s*$/, "") : rawAttrs;
    attrRe.lastIndex = 0;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRe.exec(attrSource)) !== null) {
      const attrLower = attrMatch[1].toLowerCase();
      if (attrLower.startsWith("on") || attrLower === "style") continue;
      if (!ALLOWED_SVG_ATTRS.has(attrLower)) continue;
      if (seenAttrs.has(attrLower)) continue;
      const rawVal = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
      const safeVal = isSafeSvgAttributeValue(attrLower, rawVal);
      if (safeVal === null) continue;
      seenAttrs.add(attrLower);
      const canonicalAttr = SAFE_ATTR_NAME_CANONICAL[attrLower] ?? attrLower;
      cleanAttrs.push(`${canonicalAttr}="${escapeXmlAttr(safeVal)}"`);
    }

    if (tagLower === "svg" && !seenAttrs.has("xmlns")) {
      cleanAttrs.unshift('xmlns="http://www.w3.org/2000/svg"');
    }

    const attrStr = cleanAttrs.length ? " " + cleanAttrs.join(" ") : "";
    if (isSelfClosing) {
      out.push(`<${canonicalTag}${attrStr}/>`);
    } else {
      stack.push(tagLower);
      out.push(`<${canonicalTag}${attrStr}>`);
    }
  }

  while (stack.length) {
    const popped = stack.pop()!;
    out.push(`</${SAFE_TAG_NAME_CANONICAL[popped] ?? popped}>`);
  }

  if (!sawRootSvg) return null;
  const sanitized = Buffer.from(out.join(""), "utf8");
  if (!sanitized.length || sanitized.length > MAX_LOGO_BYTES) return null;
  return sanitized;
}

function hasMagicBytes(buf: Buffer, sig: readonly number[], offset = 0): boolean {
  if (buf.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (buf[offset + i] !== sig[i]) return false;
  }
  return true;
}

export function validateAndNormalizeImage(
  contentTypeHeader: string | undefined,
  body: Buffer,
): { contentType: string; body: Buffer } | null {
  if (!body.length || body.length > MAX_LOGO_BYTES) return null;

  const declared = (contentTypeHeader ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();

  // Reject explicitly non-image types even if bytes might look ambiguous
  if (
    declared &&
    !declared.startsWith("image/") &&
    declared !== "application/octet-stream"
  ) {
    return null;
  }

  // PNG
  if (hasMagicBytes(body, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { contentType: "image/png", body };
  }
  // JPEG
  if (hasMagicBytes(body, [0xff, 0xd8, 0xff])) {
    return { contentType: "image/jpeg", body };
  }
  // GIF87a / GIF89a
  if (
    hasMagicBytes(body, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    hasMagicBytes(body, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    return { contentType: "image/gif", body };
  }
  // WebP (RIFF....WEBP)
  if (
    hasMagicBytes(body, [0x52, 0x49, 0x46, 0x46], 0) &&
    hasMagicBytes(body, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return { contentType: "image/webp", body };
  }
  // ICO / CUR
  if (
    hasMagicBytes(body, [0x00, 0x00, 0x01, 0x00]) ||
    hasMagicBytes(body, [0x00, 0x00, 0x02, 0x00])
  ) {
    return { contentType: "image/x-icon", body };
  }
  // SVG
  if (
    declared === "image/svg+xml" ||
    body.subarray(0, 512).toString("utf8").includes("<svg")
  ) {
    const sanitized = sanitizeSvg(body);
    if (!sanitized) return null;
    return { contentType: "image/svg+xml; charset=utf-8", body: sanitized };
  }

  return null;
}

export type DnsResolveFn = (
  hostname: string,
) => Promise<{ address: string; family: 4 | 6 }[]>;

export interface SsrfFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  resolveDns?: DnsResolveFn;
  /**
   * Test hook only: allows connecting to a specific local test port and custom
   * CA / TLS check while still running the full connect-time DNS + IP check.
   */
  testHttpsPort?: number;
  testRejectUnauthorized?: boolean;
  /**
   * Test hook only: allows skipping public-IP enforcement ONLY for the final
   * loopback socket connection AFTER validating the resolved IP returned by
   * resolveDns against isBlockedIp (so tests can point a mocked public IP to a
   * local HTTPS server without hitting the public internet).
   */
  testConnectAddress?: string;
  /** Request headers for callers that fetch pages rather than logos. */
  userAgent?: string;
  accept?: string;
}

export interface SsrfFetchResponse {
  statusCode: number;
  /** Address of the last hop after redirects. */
  finalUrl: string;
  contentType: string | undefined;
  body: Buffer;
}

async function defaultResolveDns(
  hostname: string,
): Promise<{ address: string; family: 4 | 6 }[]> {
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => ({
    address: entry.address,
    family: entry.family === 6 ? 6 : 4,
  }));
}

function assertSafeHttpsUrl(rawUrl: string, allowCustomPort: boolean): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError("Invalid URL");
  }
  if (parsed.protocol !== "https:") {
    throw new SsrfBlockedError("Only HTTPS URLs are allowed");
  }
  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError("Credentials in URL are not allowed");
  }
  if (parsed.port && !allowCustomPort && parsed.port !== "443") {
    throw new SsrfBlockedError("Non-standard HTTPS port is not allowed");
  }
  if (!normalizePublicDomain(parsed.hostname)) {
    throw new SsrfBlockedError("Blocked or non-public hostname");
  }
  return parsed;
}

function singleHttpsHop(
  target: URL,
  deadlineMs: number,
  maxBytes: number,
  options: SsrfFetchOptions,
): Promise<{
  statusCode: number;
  location?: string;
  contentType?: string;
  body: Buffer;
}> {
  const resolveDns = options.resolveDns ?? defaultResolveDns;

  return new Promise((resolve, reject) => {
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) {
      reject(new LogoFetchError("timeout", "Logo fetch timed out"));
      return;
    }

    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const customLookup: NonNullable<https.RequestOptions["lookup"]> = (
      hostname,
      lookupOpts,
      callback,
    ) => {
      resolveDns(hostname)
        .then((addresses) => {
          if (!addresses.length) {
            throw new SsrfBlockedError("No DNS records found");
          }
          // Every returned IP must be public; reject dual-stack private leaks.
          for (const entry of addresses) {
            if (isBlockedIp(entry.address)) {
              throw new SsrfBlockedError("Resolved to blocked IP address");
            }
          }
          const connectList = options.testConnectAddress
            ? [
                {
                  address: options.testConnectAddress,
                  family: (net.isIP(options.testConnectAddress) === 6 ? 6 : 4) as
                    | 4
                    | 6,
                },
              ]
            : addresses;
          if (typeof lookupOpts === "object" && lookupOpts?.all) {
            (
              callback as (
                err: NodeJS.ErrnoException | null,
                addresses: { address: string; family: number }[],
              ) => void
            )(null, connectList);
          } else {
            (
              callback as (
                err: NodeJS.ErrnoException | null,
                address: string,
                family: number,
              ) => void
            )(null, connectList[0].address, connectList[0].family);
          }
        })
        .catch((err) => {
          callback(err as NodeJS.ErrnoException, "" as never, 4);
        });
    };

    const req = https.request(
      {
        protocol: "https:",
        hostname: target.hostname,
        port: options.testHttpsPort ?? (target.port ? Number(target.port) : 443),
        path: `${target.pathname}${target.search}`,
        method: "GET",
        servername: target.hostname,
        headers: {
          Host: target.hostname,
          "User-Agent": options.userAgent ?? "WhatSubbLogoFetcher/1.0",
          Accept: options.accept ?? "image/png,image/svg+xml,image/webp,image/jpeg,image/x-icon,image/*;q=0.8",
        },
        lookup: customLookup,
        rejectUnauthorized: options.testRejectUnauthorized ?? true,
        // Disable connection reuse so every hop runs connect-time lookup check
        agent: false,
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        const location =
          typeof res.headers.location === "string"
            ? res.headers.location
            : undefined;
        const contentType =
          typeof res.headers["content-type"] === "string"
            ? res.headers["content-type"]
            : undefined;

        if ([301, 302, 303, 307, 308].includes(statusCode) && location) {
          res.resume();
          finish(() =>
            resolve({
              statusCode,
              location,
              contentType,
              body: Buffer.alloc(0),
            }),
          );
          return;
        }

        const declaredLength = Number(res.headers["content-length"]);
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
          res.destroy();
          finish(() =>
            reject(new LogoFetchError("too_large", "Logo exceeds 200 KB limit")),
          );
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            res.destroy();
            finish(() =>
              reject(
                new LogoFetchError("too_large", "Logo exceeds 200 KB limit"),
              ),
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          finish(() =>
            resolve({
              statusCode,
              location,
              contentType,
              body: Buffer.concat(chunks, total),
            }),
          );
        });
        res.on("error", (err) => {
          finish(() =>
            reject(
              err instanceof SsrfBlockedError || err instanceof LogoFetchError
                ? err
                : new LogoFetchError("upstream_error", err.message),
            ),
          );
        });
      },
    );

    const timer = setTimeout(() => {
      req.destroy(new LogoFetchError("timeout", "Logo fetch timed out"));
    }, remaining);

    req.on("error", (err) => {
      finish(() =>
        reject(
          err instanceof SsrfBlockedError || err instanceof LogoFetchError
            ? err
            : new LogoFetchError("upstream_error", err.message),
        ),
      );
    });

    req.end();
  });
}

export async function ssrfSafeHttpsGet(
  initialUrl: string,
  options: SsrfFetchOptions = {},
): Promise<SsrfFetchResponse> {
  const timeoutMs = options.timeoutMs ?? LOGO_FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_LOGO_BYTES;
  const maxRedirects = options.maxRedirects ?? LOGO_MAX_REDIRECTS;
  const deadlineMs = Date.now() + timeoutMs;
  const allowCustomPort = options.testHttpsPort !== undefined;

  let current = assertSafeHttpsUrl(initialUrl, allowCustomPort);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await singleHttpsHop(current, deadlineMs, maxBytes, options);
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.location) {
      if (hop === maxRedirects) {
        throw new LogoFetchError(
          "too_many_redirects",
          "Exceeded maximum redirects",
        );
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(res.location, current);
      } catch {
        throw new SsrfBlockedError("Invalid redirect URL");
      }
      current = assertSafeHttpsUrl(nextUrl.toString(), allowCustomPort);
      continue;
    }
    return {
      statusCode: res.statusCode,
      finalUrl: current.toString(),
      contentType: res.contentType,
      body: res.body,
    };
  }

  throw new LogoFetchError("too_many_redirects", "Exceeded maximum redirects");
}

export interface LogoServiceOptions {
  fetchOptions?: SsrfFetchOptions;
  cacheTtlMs?: number;
  negativeCacheTtlMs?: number;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
}

const CANDIDATE_PATHS = [
  "/apple-touch-icon.png",
  "/favicon.svg",
  "/favicon.ico",
] as const;

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

@Injectable()
export class LogoService {
  constructor(@Inject(API_OPTIONS) private readonly options: ApiOptions) {}

  private now(): Date {
    return this.options.now ? this.options.now() : new Date();
  }

  async enforceRateLimit(accountId: string, ip: string): Promise<void> {
    const now = this.now();
    const cfg = this.options.logoOptions;
    const maxPerAccount = cfg?.rateLimitMax ?? DEFAULT_LOGO_RATE_LIMIT_MAX;
    const windowMs = cfg?.rateLimitWindowMs ?? LOGO_RATE_LIMIT_WINDOW_MS;
    const cutoff = new Date(now.getTime() - windowMs);

    const allowed = await transaction(this.options.pool, async (db) => {
      const checkBucket = async (bucket: string, limit: number) => {
        const res = await db.query<{ requests: number }>(
          `INSERT INTO login_rate_limits AS r (bucket, starts_at, requests)
           VALUES ($1, $3, 1)
           ON CONFLICT (bucket) DO UPDATE SET
             starts_at = CASE WHEN r.starts_at <= $4 THEN $3 ELSE r.starts_at END,
             requests = CASE WHEN r.starts_at <= $4 THEN 1 ELSE least(r.requests + 1, $2 + 1) END
           RETURNING requests`,
          [digest(bucket), limit, now, cutoff],
        );
        return res.rows[0].requests <= limit;
      };
      const accountOk = await checkBucket("logo:account:" + accountId, maxPerAccount);
      const ipOk = await checkBucket("logo:source:" + ip, maxPerAccount * 3);
      return accountOk && ipOk;
    });

    if (!allowed) {
      throw new HttpException("Too many logo requests", 429);
    }
  }

  async getLogo(
    domain: string,
  ): Promise<{ contentType: string; body: Buffer; etag: string }> {
    const now = this.now();
    const cfg = this.options.logoOptions;
    const ttlMs = cfg?.cacheTtlMs ?? LOGO_CACHE_TTL_MS;
    const negativeTtlMs = cfg?.negativeCacheTtlMs ?? LOGO_NEGATIVE_CACHE_TTL_MS;

    const cached = await this.options.pool.query<{
      status: "ok" | "not_found";
      content_type: string | null;
      body: Buffer | null;
      etag: string | null;
      expires_at: Date;
    }>(
      `SELECT status, content_type, body, etag, expires_at
       FROM logo_cache
       WHERE domain = $1 AND expires_at > $2`,
      [domain, now],
    );

    if (cached.rowCount) {
      const row = cached.rows[0];
      if (row.status === "ok" && row.content_type && row.body) {
        return {
          contentType: row.content_type,
          body: row.body,
          etag: row.etag ?? `"${digest(row.body.toString("base64"))}"`,
        };
      }
      throw new NotFoundException({ error: "logo_not_found" });
    }

    const totalDeadlineMs =
      Date.now() + (cfg?.fetchOptions?.timeoutMs ?? LOGO_FETCH_TIMEOUT_MS);
    let lastError: LogoFetchError | null = null;

    for (const path of CANDIDATE_PATHS) {
      const remaining = totalDeadlineMs - Date.now();
      if (remaining <= 0) {
        lastError = new LogoFetchError("timeout", "Logo fetch timed out");
        break;
      }
      try {
        const response = await ssrfSafeHttpsGet(`https://${domain}${path}`, {
          ...cfg?.fetchOptions,
          timeoutMs: remaining,
        });
        if (response.statusCode !== 200) {
          continue;
        }
        const normalized = validateAndNormalizeImage(
          response.contentType,
          response.body,
        );
        if (!normalized) {
          lastError = new LogoFetchError("invalid_image", "Not a valid image");
          continue;
        }
        const etag = `"${createHash("sha256").update(normalized.body).digest("hex").slice(0, 32)}"`;
        const expiresAt = new Date(now.getTime() + ttlMs);
        await this.options.pool.query(
          `INSERT INTO logo_cache (domain, status, content_type, body, etag, fetched_at, expires_at)
           VALUES ($1, 'ok', $2, $3, $4, $5, $6)
           ON CONFLICT (domain) DO UPDATE SET
             status = 'ok',
             content_type = EXCLUDED.content_type,
             body = EXCLUDED.body,
             etag = EXCLUDED.etag,
             fetched_at = EXCLUDED.fetched_at,
             expires_at = EXCLUDED.expires_at`,
          [domain, normalized.contentType, normalized.body, etag, now, expiresAt],
        );
        return {
          contentType: normalized.contentType,
          body: normalized.body,
          etag,
        };
      } catch (error) {
        if (error instanceof SsrfBlockedError) {
          throw new ForbiddenException({ error: "ssrf_blocked" });
        }
        if (error instanceof LogoFetchError) {
          lastError = error;
          if (
            error.code === "timeout" ||
            error.code === "too_many_redirects" ||
            error.code === "too_large"
          ) {
            break;
          }
          continue;
        }
        throw error;
      }
    }

    // Cache negative miss for ordinary 404/invalid responses (not timeouts)
    if (!lastError || lastError.code !== "timeout") {
      const expiresAt = new Date(now.getTime() + negativeTtlMs);
      await this.options.pool.query(
        `INSERT INTO logo_cache (domain, status, content_type, body, etag, fetched_at, expires_at)
         VALUES ($1, 'not_found', NULL, NULL, NULL, $2, $3)
         ON CONFLICT (domain) DO UPDATE SET
           status = 'not_found',
           content_type = NULL,
           body = NULL,
           etag = NULL,
           fetched_at = EXCLUDED.fetched_at,
           expires_at = EXCLUDED.expires_at`,
        [domain, now, expiresAt],
      );
    }

    throw new NotFoundException({
      error: lastError ? `logo_${lastError.code}` : "logo_not_found",
    });
  }
}

@Controller("logos")
export class LogosController {
  constructor(
    @Inject(Identity) private readonly identity: Identity,
    @Inject(LogoService) private readonly logos: LogoService,
  ) {}

  @Get()
  async fetchLogo(
    @Req() req: Request,
    @Query("domain") rawDomain: string | undefined,
    @Res() res: Response,
  ) {
    const account = await this.identity.account(req);
    const domain = normalizePublicDomain(rawDomain);
    if (!domain) {
      throw new BadRequestException({ error: "invalid_domain" });
    }
    const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
    await this.logos.enforceRateLimit(account.id, ip);

    const asset = await this.logos.getLogo(domain);

    res.setHeader("Cache-Control", "private, max-age=604800");
    res.setHeader("ETag", asset.etag);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; sandbox",
    );

    if (req.headers["if-none-match"] === asset.etag) {
      res.status(304).end();
      return;
    }

    res.setHeader("Content-Type", asset.contentType);
    res.status(200).send(asset.body);
  }
}
