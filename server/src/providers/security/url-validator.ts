/**
 * URL Validator & SSRF Protection
 * Milestone 6.2 — External Music Discovery & Direct Streaming Resolver
 *
 * Enforces strict SSRF protections:
 * - Requires HTTPS protocol
 * - Validates hostname against permitted provider host allowlists
 * - Validates resolved DNS IP against RFC 1918 / RFC 3927 / Loopback / Link-Local / Internal ranges
 * - Rejects embedded credentials in URLs
 * - Securely validates redirect chains up to max hops, re-checking allowlist and IP at each hop
 */

import { BadRequestException, Logger } from '@nestjs/common';
import * as dns from 'dns';
import * as net from 'net';

export interface ValidatedUrlResolution {
  url: URL;
  addresses: Array<{ address: string; family: 4 | 6 }>;
}

function inCidr4(value: number, a: number, b: number, c: number, d: number, prefixBits: number): boolean {
  const network = (((a & 0xff) << 24) | ((b & 0xff) << 16) | ((c & 0xff) << 8) | (d & 0xff)) >>> 0;
  const mask = prefixBits === 0 ? 0 : (0xffffffff << (32 - prefixBits)) >>> 0;
  return (value & mask) === (network & mask);
}

export class UrlValidator {
  private static readonly logger = new Logger(UrlValidator.name);

  private static parseIPv4ToUint32(ip: string): number | null {
    if (net.isIPv4(ip) === false) return null;
    const parts = ip.split('.').map((p) => Number(p));
    if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
      return null;
    }
    return (((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0);
  }

  private static isBlockedIPv4Uint32(v: number): boolean {
    if (inCidr4(v, 0, 0, 0, 0, 8)) return true; // 0.0.0.0/8 Current network
    if (inCidr4(v, 10, 0, 0, 0, 8)) return true; // RFC 1918 Private
    if (inCidr4(v, 100, 64, 0, 0, 10)) return true; // RFC 6598 CGNAT
    if (inCidr4(v, 127, 0, 0, 0, 8)) return true; // Loopback
    if (inCidr4(v, 169, 254, 0, 0, 16)) return true; // Link-local / Cloud Metadata
    if (inCidr4(v, 172, 16, 0, 0, 12)) return true; // RFC 1918 Private
    if (inCidr4(v, 192, 0, 0, 0, 24)) return true; // IETF special-purpose
    if (inCidr4(v, 192, 0, 2, 0, 24)) return true; // TEST-NET-1 documentation
    if (inCidr4(v, 192, 88, 99, 0, 24)) return true; // Deprecated 6to4 anycast
    if (inCidr4(v, 192, 168, 0, 0, 16)) return true; // RFC 1918 Private
    if (inCidr4(v, 198, 18, 0, 0, 15)) return true; // RFC 2544 benchmarking
    if (inCidr4(v, 198, 51, 100, 0, 24)) return true; // TEST-NET-2 documentation
    if (inCidr4(v, 203, 0, 113, 0, 24)) return true; // TEST-NET-3 documentation
    if (inCidr4(v, 224, 0, 0, 0, 4)) return true; // Multicast
    if (inCidr4(v, 240, 0, 0, 0, 4)) return true; // Reserved & broadcast
    return false;
  }

  private static parseIPv6ToHextets(rawIp: string): { hextets: number[]; hasZone: boolean } | null {
    const zoneIdx = rawIp.indexOf('%');
    const hasZone = zoneIdx >= 0;
    const ip = hasZone ? rawIp.slice(0, zoneIdx) : rawIp;
    if (!net.isIPv6(ip)) return null;

    let working = ip;
    let trailingHextets: number[] = [];

    const lastColon = working.lastIndexOf(':');
    if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
      const v4Str = working.slice(lastColon + 1);
      const v4Int = this.parseIPv4ToUint32(v4Str);
      if (v4Int === null) return null;
      trailingHextets = [(v4Int >>> 16) & 0xffff, v4Int & 0xffff];
      working = working.slice(0, lastColon);
      if (working.endsWith(':')) {
        // Keep trailing empty segment before `::` intact when originally e.g. `::127.0.0.1`
        working += ':';
      }
    }

    const totalTargetHextets = 8 - trailingHextets.length;
    const doubleColonIdx = working.indexOf('::');
    let headParts: string[] = [];
    let tailParts: string[] = [];

    if (doubleColonIdx !== -1) {
      if (working.indexOf('::', doubleColonIdx + 2) !== -1) return null;
      const headRaw = working.slice(0, doubleColonIdx);
      const tailRaw = working.slice(doubleColonIdx + 2);
      headParts = headRaw ? headRaw.split(':').filter((p) => p.length > 0) : [];
      tailParts = tailRaw ? tailRaw.split(':').filter((p) => p.length > 0) : [];
    } else {
      headParts = working ? working.split(':') : [];
    }

    const missingZeros =
      doubleColonIdx !== -1 ? totalTargetHextets - (headParts.length + tailParts.length) : 0;
    if (missingZeros < 0 || (doubleColonIdx === -1 && headParts.length !== totalTargetHextets)) {
      return null;
    }

    const parseGroup = (g: string): number | null => {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
      return parseInt(g, 16);
    };

    const hextets: number[] = [];
    for (const p of headParts) {
      const val = parseGroup(p);
      if (val === null) return null;
      hextets.push(val);
    }
    for (let i = 0; i < missingZeros; i++) {
      hextets.push(0);
    }
    for (const p of tailParts) {
      const val = parseGroup(p);
      if (val === null) return null;
      hextets.push(val);
    }
    hextets.push(...trailingHextets);

    return hextets.length === 8 ? { hextets, hasZone } : null;
  }

  /**
   * Checks if an IPv4 or IPv6 address belongs to private, loopback, link-local,
   * CGNAT, multicast, documentation, benchmarking, mapped, or reserved ranges
   * after full binary normalization.
   */
  public static isPrivateIp(rawIp: string): boolean {
    if (!rawIp || typeof rawIp !== 'string') return true;
    let ip = rawIp.trim();
    if (ip.startsWith('[') && ip.endsWith(']')) {
      ip = ip.slice(1, -1);
    }
    if (!ip) return true;

    const v4Int = this.parseIPv4ToUint32(ip);
    if (v4Int !== null) {
      return this.isBlockedIPv4Uint32(v4Int);
    }

    const v6Parsed = this.parseIPv6ToHextets(ip);
    if (!v6Parsed) {
      return true;
    }
    if (v6Parsed.hasZone) {
      return true;
    }

    const [h0, h1, h2, h3, h4, h5, h6, h7] = v6Parsed.hextets;

    // ::/96 (covers ::/128 unspecified, ::1/128 loopback, and deprecated IPv4-compatible ::a.b.c.d)
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
      return true;
    }

    // ::ffff:0:0/96 (IPv4-mapped IPv6 in dotted or hex/expanded form, e.g. ::ffff:7f00:1)
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
      return true;
    }

    // ::ffff:0:0:0/96 (IPv4-translated RFC 2765)
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) {
      return true;
    }

    // 64:ff9b::/96 (NAT64 well-known prefix: block if embedded IPv4 is non-public)
    if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
      const embeddedV4 = (((h6 << 16) | h7) >>> 0);
      return this.isBlockedIPv4Uint32(embeddedV4);
    }

    // 64:ff9b:1::/48 (NAT64 local-use)
    if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0x0001) {
      return true;
    }

    // 100::/64 (Discard-Only RFC 6666)
    if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) {
      return true;
    }

    // 2001::/32 (Teredo tunneling special-purpose)
    if (h0 === 0x2001 && h1 === 0x0000) {
      return true;
    }

    // 2001:2::/48 (Benchmarking RFC 5180)
    if (h0 === 0x2001 && h1 === 0x0002 && h2 === 0x0000) {
      return true;
    }

    // 2001:10::/28 & 2001:20::/28 (ORCHID)
    if (h0 === 0x2001 && ((h1 & 0xfff0) === 0x0010 || (h1 & 0xfff0) === 0x0020)) {
      return true;
    }

    // 2001:db8::/32 (Documentation RFC 3849)
    if (h0 === 0x2001 && h1 === 0x0db8) {
      return true;
    }

    // 2002::/16 (6to4: block if embedded IPv4 is private/reserved)
    if (h0 === 0x2002) {
      const embeddedV4 = (((h1 << 16) | h2) >>> 0);
      if (this.isBlockedIPv4Uint32(embeddedV4)) return true;
    }

    // fc00::/7 (Unique Local Address / private)
    if ((h0 & 0xfe00) === 0xfc00) {
      return true;
    }

    // fe80::/10 (Link-Local) & fec0::/10 (Deprecated Site-Local)
    if ((h0 & 0xffc0) === 0xfe80 || (h0 & 0xffc0) === 0xfec0) {
      return true;
    }

    // ff00::/8 (Multicast)
    if ((h0 & 0xff00) === 0xff00) {
      return true;
    }

    return false;
  }

  /**
   * Verifies that a given hostname matches at least one permitted suffix/pattern.
   */
  public static isHostAllowed(hostname: string, allowedHostSuffixes: string[]): boolean {
    if (!hostname) return false;
    const lowerHost = hostname.toLowerCase();

    return allowedHostSuffixes.some((allowed) => {
      const lowerAllowed = allowed.toLowerCase();
      if (lowerAllowed.startsWith('.')) {
        return lowerHost.endsWith(lowerAllowed) || lowerHost === lowerAllowed.substring(1);
      }
      return lowerHost === lowerAllowed;
    });
  }

  /**
   * Resolves DNS, validates ALL returned addresses against private/reserved CIDR ranges,
   * and returns the validated URL + pinned address list for socket pinning.
   */
  public static async resolveAndValidateUrl(
    urlString: string,
    allowedHostSuffixes: string[],
  ): Promise<ValidatedUrlResolution> {
    let parsed: URL;
    try {
      parsed = new URL(urlString);
    } catch {
      throw new BadRequestException(`Malformed URL: ${urlString}`);
    }

    if (parsed.protocol !== 'https:') {
      throw new BadRequestException(
        `Insecure protocol "${parsed.protocol}" rejected: HTTPS required`,
      );
    }

    if (parsed.username || parsed.password) {
      throw new BadRequestException('URLs with embedded credentials are not permitted');
    }

    if (parsed.port && parsed.port !== '443') {
      throw new BadRequestException(`Non-standard port "${parsed.port}" rejected`);
    }

    if (!this.isHostAllowed(parsed.hostname, allowedHostSuffixes)) {
      throw new BadRequestException(
        `Hostname "${parsed.hostname}" is not in the permitted provider host allowlist`,
      );
    }

    const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(cleanHost) !== 0) {
      if (this.isPrivateIp(cleanHost)) {
        throw new BadRequestException(
          `Destination IP address is forbidden private/reserved address: ${cleanHost}`,
        );
      }
      return {
        url: parsed,
        addresses: [{ address: cleanHost, family: net.isIPv6(cleanHost) ? 6 : 4 }],
      };
    }

    // Resolve DNS and verify ALL returned answers (resilient against musl/alpine EAI_AGAIN)
    try {
      let addresses: string[] = [];
      try {
        const lookupResult = await dns.promises.lookup(parsed.hostname, { all: true });
        addresses = lookupResult.map((e) => e.address);
      } catch (lookupErr: any) {
        if (lookupErr?.code === 'EAI_AGAIN' || lookupErr?.code === 'ETIMEOUT') {
          try {
            addresses = await dns.promises.resolve4(parsed.hostname);
          } catch {
            try {
              addresses = await dns.promises.resolve6(parsed.hostname);
            } catch {
              throw lookupErr;
            }
          }
        } else {
          throw lookupErr;
        }
      }

      if (addresses.length === 0) {
        throw new BadRequestException(
          `Destination host "${parsed.hostname}" resolved to no addresses`,
        );
      }

      const pinnedAddresses: Array<{ address: string; family: 4 | 6 }> = [];
      const seen = new Set<string>();
      for (const address of addresses) {
        if (this.isPrivateIp(address)) {
          throw new BadRequestException(
            `Destination host "${parsed.hostname}" resolved to forbidden private IP address: ${address}`,
          );
        }
        if (!seen.has(address)) {
          seen.add(address);
          const fam = net.isIPv6(address) ? 6 : 4;
          pinnedAddresses.push({ address, family: fam });
        }
      }

      return { url: parsed, addresses: pinnedAddresses };
    } catch (err: unknown) {
      if (err instanceof BadRequestException) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      throw new BadRequestException(
        `Failed to resolve destination host "${parsed.hostname}": ${msg}`,
      );
    }
  }

  /**
   * Performs complete validation of a single URL:
   * 1. Protocol is HTTPS
   * 2. No embedded user:pass credentials
   * 3. Host matches allowed suffixes
   * 4. DNS resolution does not point to internal/private IP
   */
  public static async validateUrl(
    urlString: string,
    allowedHostSuffixes: string[],
  ): Promise<URL> {
    const res = await this.resolveAndValidateUrl(urlString, allowedHostSuffixes);
    return res.url;
  }

  /**
   * Resolves a URL that may return redirects (HTTP 301/302/307/308).
   * Validates each redirect hop against permitted hosts and private IP checks.
   * Returns the final destination URL.
   */
  public static async resolveSafeRedirectUrl(
    initialUrl: string,
    allowedHostSuffixes: string[],
    maxRedirects = 3,
  ): Promise<string> {
    let currentUrl = initialUrl;
    let hops = 0;

    while (hops <= maxRedirects) {
      // Validate current URL before fetching
      await this.validateUrl(currentUrl, allowedHostSuffixes);

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);

      try {
        const response = await fetch(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'User-Agent': 'Afterhours/2.0 (AudioResolver)',
            Range: 'bytes=0-0',
          },
        });

        clearTimeout(timeoutId);

        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get('location');
          if (response.body) {
            try {
              await response.body.cancel();
            } catch {}
          }
          if (!location) {
            throw new BadRequestException(`Redirect status ${response.status} missing Location header`);
          }

          // Resolve relative or absolute redirect URL
          const nextUrl = new URL(location, currentUrl).toString();
          hops++;
          if (hops > maxRedirects) {
            throw new BadRequestException(`Too many redirects (exceeded limit of ${maxRedirects})`);
          }
          currentUrl = nextUrl;
          continue;
        }

        if (response.body) {
          try {
            await response.body.cancel();
          } catch {}
        }

        // Successfully reached target endpoint
        return currentUrl;
      } catch (err: unknown) {
        clearTimeout(timeoutId);
        if (err instanceof BadRequestException) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Redirect resolution failed for ${currentUrl}: ${msg}`);
        // If HEAD failed with 405 Method Not Allowed or similar, fall back to validated currentUrl
        return currentUrl;
      }
    }

    return currentUrl;
  }
}
