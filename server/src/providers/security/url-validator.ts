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

export class UrlValidator {
  private static readonly logger = new Logger(UrlValidator.name);

  /**
   * Checks if an IPv4 or IPv6 address belongs to private, loopback, link-local, or reserved ranges.
   */
  public static isPrivateIp(ip: string): boolean {
    if (!ip) return true;

    // Normalize IPv4-mapped IPv6 address (e.g., "::ffff:127.0.0.1")
    if (ip.startsWith('::ffff:')) {
      ip = ip.substring(7);
    }

    const ipFamily = net.isIP(ip);
    if (!ipFamily) return true;

    if (ipFamily === 4) {
      const parts = ip.split('.').map((p) => parseInt(p, 10));
      if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) {
        return true;
      }

      // 0.0.0.0/8 (Broadcast/Current network)
      if (parts[0] === 0) return true;

      // 127.0.0.0/8 (Loopback)
      if (parts[0] === 127) return true;

      // 10.0.0.0/8 (Private)
      if (parts[0] === 10) return true;

      // 172.16.0.0/12 (Private: 172.16.0.0 - 172.31.255.255)
      if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;

      // 192.168.0.0/16 (Private)
      if (parts[0] === 192 && parts[1] === 168) return true;

      // 169.254.0.0/16 (Link-local, including Cloud Metadata 169.254.169.254)
      if (parts[0] === 169 && parts[1] === 254) return true;

      // 224.0.0.0/4 (Multicast) & 240.0.0.0/4 (Reserved)
      if (parts[0] >= 224) return true;

      // 255.255.255.255 (Limited Broadcast)
      if (ip === '255.255.255.255') return true;

      return false;
    }

    if (ipFamily === 6) {
      const normalized = ip.toLowerCase();
      // ::1 (Loopback) & :: (Unspecified)
      if (normalized === '::1' || normalized === '::') return true;

      // fc00::/7 (Unique local address / private)
      if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;

      // fe80::/10 (Link-local unicast)
      if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
        return true;
      }

      return false;
    }

    return true;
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

    // Resolve DNS and verify IP (resilient against musl/alpine EAI_AGAIN)
    try {
      let addresses: string[] = [];
      try {
        const lookupResult = await dns.promises.lookup(parsed.hostname, { all: true });
        addresses = lookupResult.map((e) => e.address);
      } catch (lookupErr: any) {
        // Fallback to direct c-ares DNS resolver if getaddrinfo had transient error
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

      for (const address of addresses) {
        if (this.isPrivateIp(address)) {
          throw new BadRequestException(
            `Destination host "${parsed.hostname}" resolved to forbidden private IP address: ${address}`,
          );
        }
      }
    } catch (err: unknown) {
      if (err instanceof BadRequestException) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      throw new BadRequestException(
        `Failed to resolve destination host "${parsed.hostname}": ${msg}`,
      );
    }

    return parsed;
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
