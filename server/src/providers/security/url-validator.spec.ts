import { BadRequestException } from '@nestjs/common';
import { UrlValidator } from './url-validator';

describe('UrlValidator (SSRF Protection)', () => {
  const allowedHosts = ['.audius.co', '.audius.org', '.figment.io', '.jamendo.com'];

  describe('isPrivateIp', () => {
    it('detects loopback addresses (127.0.0.0/8 and ::1)', () => {
      expect(UrlValidator.isPrivateIp('127.0.0.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('127.0.1.5')).toBe(true);
      expect(UrlValidator.isPrivateIp('::1')).toBe(true);
    });

    it('detects RFC 1918 private IPv4 ranges', () => {
      expect(UrlValidator.isPrivateIp('10.0.0.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('10.254.1.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('172.16.0.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('172.31.255.255')).toBe(true);
      expect(UrlValidator.isPrivateIp('192.168.1.1')).toBe(true);
      expect(UrlValidator.isPrivateIp('192.168.0.254')).toBe(true);
    });

    it('detects link-local and cloud metadata addresses', () => {
      expect(UrlValidator.isPrivateIp('169.254.169.254')).toBe(true);
      expect(UrlValidator.isPrivateIp('169.254.1.1')).toBe(true);
    });

    it('detects IPv6 private and link-local ranges', () => {
      expect(UrlValidator.isPrivateIp('fc00::1')).toBe(true);
      expect(UrlValidator.isPrivateIp('fd12:3456:789a::1')).toBe(true);
      expect(UrlValidator.isPrivateIp('fe80::1')).toBe(true);
    });

    it('allows public Internet IP addresses', () => {
      expect(UrlValidator.isPrivateIp('8.8.8.8')).toBe(false);
      expect(UrlValidator.isPrivateIp('1.1.1.1')).toBe(false);
      expect(UrlValidator.isPrivateIp('104.238.140.45')).toBe(false);
      expect(UrlValidator.isPrivateIp('142.250.190.46')).toBe(false);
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
      const parsed = await UrlValidator.validateUrl(
        'https://api.audius.co/v1/tracks/search',
        allowedHosts,
      );
      expect(parsed.hostname).toBe('api.audius.co');
    }, 15000);
  });
});
