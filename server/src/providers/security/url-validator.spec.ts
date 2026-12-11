import { BadRequestException } from '@nestjs/common';
import * as dns from 'dns';
import { UrlValidator } from './url-validator';

describe('UrlValidator (SSRF Protection)', () => {
  const allowedHosts = ['.audius.co', '.audius.org', '.figment.io', '.jamendo.com'];

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('isPrivateIp', () => {
    it('detects loopback addresses (127.0.0.0/8 and ::1)', () => {
      expect(UrlValidator.isPrivateIp('127.0.0.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('127.0.1.5')).toBe(true);
      expect(UrlValidator.isPrivateIp('::1')).toBe(true);
    });

    it('detects RFC 1918 private, CGNAT, special-purpose, documentation, benchmarking, multicast, and broadcast IPv4 ranges', () => {
      expect(UrlValidator.isPrivateIp('10.0.0.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('10.254.1.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('172.16.0.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('172.31.255.255')).toBe(true);
      expect(UrlValidator.isPrivateIp('192.168.1.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('192.168.0.254')).toBe(true);
      // CGNAT 100.64.0.0/10
      expect(UrlValidator.isPrivateIp('100.64.0.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('100.127.255.254')).toBe(true);
      // 0.0.0.0/8, special-purpose, documentation, benchmarking, multicast, broadcast
      expect(UrlValidator.isPrivateIp('0.0.0.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('192.0.0.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('192.0.2.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('198.18.0.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('198.51.100.5')).toBe(true);
      expect(UrlValidator.isPrivateIp('203.0.113.9')).toBe(true);
      expect(UrlValidator.isPrivateIp('224.0.0.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('255.255.255.255')).toBe(true);
    });

    it('detects link-local and cloud metadata addresses', () => {
      expect(UrlValidator.isPrivateIp('169.254.169.254')).toBe(true);
      expect(UrlValidator.isPrivateIp('169.254.1.1')).toBe(true);
    });

    it('detects IPv6 private, link-local, multicast, documentation, expanded, and mapped IPv4 forms', () => {
      expect(UrlValidator.isPrivateIp('fc00::1')).toBe(true);
      expect(UrlValidator.isPrivateIp('fc00:0000:0000:0000:0000:0000:0000:0001')).toBe(true);
      expect(UrlValidator.isPrivateIp('fd12:3456:789a::1')).toBe(true);
      expect(UrlValidator.isPrivateIp('fe80::1')).toBe(true);
      expect(UrlValidator.isPrivateIp('fe80::1%eth0')).toBe(true);
      expect(UrlValidator.isPrivateIp('ff00::1')).toBe(true);
      expect(UrlValidator.isPrivateIp('ff02::1')).toBe(true);
      expect(UrlValidator.isPrivateIp('2001:db8::1')).toBe(true);
      // IPv4-mapped IPv6 dotted, hex, and fully expanded forms
      expect(UrlValidator.isPrivateIp('::ffff:127.0.0.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('::ffff:7f00:1')).toBe(true);
      expect(UrlValidator.isPrivateIp('0:0:0:0:0:ffff:127.0.0.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('0000:0000:0000:0000:0000:ffff:0a00:0001')).toBe(true);
      // Deprecated IPv4-compatible, NAT64 private, 6to4 private
      expect(UrlValidator.isPrivateIp('::127.0.0.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('64:ff9b::10.0.0.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('2002:7f00:0001::1')).toBe(true);
    });

    it('allows normal public IPv4 and public IPv6 addresses (including expanded forms)', () => {
      expect(UrlValidator.isPrivateIp('8.8.8.8')).toBe(false);
      expect(UrlValidator.isPrivateIp('1.1.1.1')).toBe(false);
      expect(UrlValidator.isPrivateIp('104.238.140.45')).toBe(false);
      expect(UrlValidator.isPrivateIp('142.250.190.46')).toBe(false);
      expect(UrlValidator.isPrivateIp('2001:4860:4860::8888')).toBe(false);
      expect(UrlValidator.isPrivateIp('2001:4860:4860:0000:0000:0000:0000:8888')).toBe(false);
      expect(UrlValidator.isPrivateIp('2606:4700:4700::1111')).toBe(false);
    });
  });

  describe('isHostAllowed', () => {
    it('matches exact and subdomain hostnames against allowed suffixes', () => {
      expect(UrlValidator.isHostAllowed('api.audius.co', allowedHosts)).toBe(true);
      expect(UrlValidator.isHostAllowed('creatornode.audius.co', allowedHosts)).toBe(true);
      expect(UrlValidator.isHostAllowed('audius.co', allowedHosts)).toBe(true);
      expect(UrlValidator.isHostAllowed('sub.figment.io', allowedHosts)).toBe(true);
    });

    it('rejects unallowed or spoofed hostnames', () => {
      expect(UrlValidator.isHostAllowed('evil.com', allowedHosts)).toBe(false);
      expect(UrlValidator.isHostAllowed('audius.co.attacker.com', allowedHosts)).toBe(false);
      expect(UrlValidator.isHostAllowed('localhost', allowedHosts)).toBe(false);
    });
  });

  describe('validateUrl', () => {
    it('rejects non-HTTPS URLs', async () => {
      await expect(
        UrlValidator.validateUrl('http://api.audius.co/v1/tracks', allowedHosts),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects URLs with embedded credentials', async () => {
      await expect(
        UrlValidator.validateUrl('https://user:pass@api.audius.co/v1/tracks', allowedHosts),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects non-standard ports', async () => {
      await expect(
        UrlValidator.validateUrl('https://api.audius.co:8443/v1/tracks', allowedHosts),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects hosts not in allowlist', async () => {
      await expect(
        UrlValidator.validateUrl('https://example.com/stream.mp3', allowedHosts),
      ).rejects.toThrow(BadRequestException);
    });

    it('accepts valid HTTPS URLs from allowed hosts', async () => {
      jest.spyOn(dns.promises, 'lookup').mockResolvedValue([
        { address: '93.184.216.34', family: 4 },
      ] as any);
      const res = await UrlValidator.resolveAndValidateUrl(
        'https://api.audius.co/v1/tracks/search',
        allowedHosts,
      );
      expect(res.url.hostname).toBe('api.audius.co');
      expect(res.addresses).toEqual([{ address: '93.184.216.34', family: 4 }]);
    });

    it('rejects DNS responses containing mixed public and unsafe private/mapped IPs or empty answers', async () => {
      jest.spyOn(dns.promises, 'lookup').mockResolvedValueOnce([
        { address: '93.184.216.34', family: 4 },
        { address: '::ffff:7f00:1', family: 6 },
      ] as any);

      await expect(
        UrlValidator.resolveAndValidateUrl('https://api.audius.co/v1/tracks', allowedHosts),
      ).rejects.toThrow(BadRequestException);

      jest.spyOn(dns.promises, 'lookup').mockResolvedValueOnce([] as any);
      await expect(
        UrlValidator.resolveAndValidateUrl('https://api.audius.co/v1/tracks', allowedHosts),
      ).rejects.toThrow(BadRequestException);

      jest.spyOn(dns.promises, 'lookup').mockRejectedValueOnce(new Error('ENOTFOUND'));
      await expect(
        UrlValidator.resolveAndValidateUrl('https://api.audius.co/v1/tracks', allowedHosts),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
