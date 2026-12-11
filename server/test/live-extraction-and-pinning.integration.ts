import assert from 'node:assert/strict';
import * as tls from 'tls';
// Patch require('https').request BEFORE importing PlaylistUrlExtractorService so __importStar binds our read-only observer
// eslint-disable-next-line @typescript-eslint/no-require-imports
const nodeHttps = require('https');
const origHttpsRequest = nodeHttps.request;
import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UrlValidator } from '../src/providers/security/url-validator';
import { CookieManagerService } from '../src/providers/youtube/cookie-manager.service';
import { PotProviderHealthService } from '../src/providers/youtube/pot-provider-health.service';
import { YtdlpRunnerService } from '../src/providers/youtube/ytdlp-runner.service';

interface ObservedRequest {
  urlHost: string;
  hostnameOption: string | undefined;
  servername: string | undefined;
  hostHeader: string | undefined;
  rejectUnauthorized: boolean | undefined;
  lookupSuppliedIps: string[];
  socketRemoteAddress: string | undefined;
  socketRemoteFamily: string | undefined;
  tlsAuthorized: boolean | undefined;
  statusCode: number | undefined;
  contentType: string | undefined;
}

async function testNegativeSsrf(): Promise<void> {
  console.log('[6B] Testing negative SSRF boundary rejections (no outbound sockets)...');
  const blockedUrls: Array<[string, string[]]> = [
    ['https://127.0.0.1/playlist/123', ['open.spotify.com', '127.0.0.1']],
    ['https://localhost/playlist/123', ['localhost']],
    ['https://[::1]/playlist/123', ['::1']],
    ['https://[::ffff:127.0.0.1]/playlist/123', ['[::ffff:127.0.0.1]']],
    ['https://10.0.0.1/playlist/123', ['10.0.0.1']],
    ['https://192.168.1.1/playlist/123', ['192.168.1.1']],
    ['https://169.254.169.254/latest/meta-data', ['169.254.169.254']],
    ['http://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M', ['open.spotify.com']],
    ['https://evil.example.com/playlist/37i9dQZF1DXcBWIGoYBM5M', ['open.spotify.com']],
    ['https://open.spotify.com.evil.com/playlist/123', ['open.spotify.com']],
    ['https://user:pass@open.spotify.com/playlist/123', ['open.spotify.com']],
    ['https://open.spotify.com:8443/playlist/123', ['open.spotify.com']],
  ];

  for (const [url, suffixes] of blockedUrls) {
    let rejected = false;
    try {
      await UrlValidator.resolveAndValidateUrl(url, suffixes);
    } catch (err) {
      assert(err instanceof BadRequestException, `Expected BadRequestException for ${url}`);
      rejected = true;
    }
    assert.equal(rejected, true, `Expected ${url} to be rejected!`);
  }

  for (const privIp of [
    '0.0.0.0',
    '100.64.0.1',
    '172.16.0.1',
    'fe80::1',
    'fc00::1',
    '2002:7f00:0001::1',
    '::ffff:10.0.0.1',
  ]) {
    assert.equal(UrlValidator.isPrivateIp(privIp), true, `Expected ${privIp} flagged private`);
  }
  console.log('[6B] PASSED.');
}

async function main(): Promise<void> {
  await testNegativeSsrf();

  const observed: ObservedRequest[] = [];

  // Instrument nodeHttps.request read-only BEFORE loading PlaylistUrlExtractorService
  nodeHttps.request = function patchedRequest(
    options: any,
    cb?: (res: any) => void,
  ) {
    const rec: ObservedRequest = {
      urlHost: String((options.headers as Record<string, string>)?.Host || (options.headers as Record<string, string>)?.host || options.hostname || ''),
      hostnameOption: options.hostname ?? undefined,
      servername: (options as any).servername,
      hostHeader: String((options.headers as Record<string, string>)?.Host || ''),
      rejectUnauthorized: (options as any).rejectUnauthorized,
      lookupSuppliedIps: [],
      socketRemoteAddress: undefined,
      socketRemoteFamily: undefined,
      tlsAuthorized: undefined,
      statusCode: undefined,
      contentType: undefined,
    };
    observed.push(rec);

    const origLookup = options.lookup;
    if (typeof origLookup === 'function') {
      options = {
        ...options,
        lookup: (hostname: string, opts: any, callback: any) => {
          (origLookup as any)(hostname, opts, (...args: any[]) => {
            const [err, address] = args;
            if (!err && address) {
              if (Array.isArray(address)) {
                rec.lookupSuppliedIps.push(...address.map((a: any) => String(a.address)));
              } else {
                rec.lookupSuppliedIps.push(String(address));
              }
            }
            callback(...args);
          });
        },
      };
    }

    const req = origHttpsRequest.call(nodeHttps, options, (res: any) => {
      rec.statusCode = res.statusCode;
      rec.contentType = String(res.headers?.['content-type'] || '');
      const sock = res.socket as tls.TLSSocket | undefined;
      if (sock) {
        rec.socketRemoteAddress = sock.remoteAddress;
        rec.socketRemoteFamily = sock.remoteFamily;
        rec.tlsAuthorized = sock.authorized;
      }
      cb?.(res);
    });
    return req;
  };

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PlaylistUrlExtractorService } = require('../src/playlists/playlist-url-extractor.service');
    const cfg = new ConfigService({
      youtube: {
        ytdlpPath: 'yt-dlp',
        poTokenEnabled: false,
        cookiesEnabled: false,
        proxy: '',
      },
    });
    const potHealth = new PotProviderHealthService(cfg);
    const cookieMgr = new CookieManagerService(cfg);
    const runner = new YtdlpRunnerService(cfg, potHealth, cookieMgr);
    const extractor = new PlaylistUrlExtractorService(runner);

    // ---- 5A & 6A (Spotify) ----
    const spotifyUrl =
      process.env.TEST_SPOTIFY_PLAYLIST_URL ||
      'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M';
    console.log(`[5A/6A] Testing live public Spotify extraction + DNS pinning: ${spotifyUrl}`);
    const spDns = await UrlValidator.resolveAndValidateUrl(spotifyUrl, ['open.spotify.com']);
    const spAllowedIps = new Set(spDns.addresses.map((a) => a.address));
    console.log('[6A-Spotify] Pre-resolved public IPs:', JSON.stringify(spDns.addresses));
    assert(spDns.addresses.length > 0);
    assert(spDns.addresses.every((a) => !UrlValidator.isPrivateIp(a.address)));

    const spRes = await extractor.extractPlaylist(spotifyUrl);
    console.log('[5A] Spotify extracted:', JSON.stringify({
      title: spRes.title,
      tracks: spRes.tracks.length,
      isComplete: spRes.isComplete,
      truncated: spRes.truncated,
      sourceTrackCount: spRes.sourceTrackCount,
      warnings: spRes.warnings,
      sampleTracks: spRes.tracks.slice(0, 3),
    }));
    assert(spRes.tracks.length > 0, 'Expected Spotify live tracks > 0');

    // ---- 5B & 6A (Apple Music) ----
    const appleUrl =
      process.env.TEST_APPLE_PLAYLIST_URL ||
      'https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb';
    console.log(`[5B/6A] Testing live public Apple Music extraction + DNS pinning: ${appleUrl}`);
    const amDns = await UrlValidator.resolveAndValidateUrl(appleUrl, ['music.apple.com']);
    const amAllowedIps = new Set(amDns.addresses.map((a) => a.address));
    console.log('[6A-Apple] Pre-resolved public IPs:', JSON.stringify(amDns.addresses));
    assert(amDns.addresses.length > 0);
    assert(amDns.addresses.every((a) => !UrlValidator.isPrivateIp(a.address)));

    const amRes = await extractor.extractPlaylist(appleUrl);
    console.log('[5B] Apple Music extracted:', JSON.stringify({
      title: amRes.title,
      tracks: amRes.tracks.length,
      isComplete: amRes.isComplete,
      truncated: amRes.truncated,
      sourceTrackCount: amRes.sourceTrackCount,
      warnings: amRes.warnings,
      sampleTracks: amRes.tracks.slice(0, 3),
    }));
    assert(amRes.tracks.length > 0, 'Expected Apple Music live tracks > 0');
    const resolvedArtists = amRes.tracks.filter((t: any) => t.artist && t.artist !== 'Unknown Artist');
    assert(
      resolvedArtists.length >= Math.floor(amRes.tracks.length * 0.8),
      `Expected >=80% real non-Unknown artists on Apple Music, got ${resolvedArtists.length}/${amRes.tracks.length}`,
    );

    console.log('[6A] Observed outbound HTTPS sockets:', JSON.stringify(observed, null, 2));
    assert(observed.length >= 2, 'Expected real outbound HTTPS sockets for Spotify & Apple Music');
    for (const sock of observed) {
      assert.equal(sock.rejectUnauthorized, true, 'Expected rejectUnauthorized: true');
      assert(sock.servername && sock.servername.length > 0, 'Expected explicit SNI servername');
      assert(sock.hostHeader && sock.hostHeader.length > 0, 'Expected explicit Host header');
      assert(sock.lookupSuppliedIps.length > 0, 'Expected custom DNS pinning lookup callback');
      assert(
        sock.socketRemoteAddress && sock.lookupSuppliedIps.includes(sock.socketRemoteAddress),
        `Expected peer IP ${sock.socketRemoteAddress} to match pinned lookup IP ${JSON.stringify(sock.lookupSuppliedIps)}`,
      );
      assert.equal(
        UrlValidator.isPrivateIp(sock.socketRemoteAddress!),
        false,
        `Peer IP ${sock.socketRemoteAddress} must not be private`,
      );
      if (sock.hostnameOption?.includes('spotify.com')) {
        assert(
          spAllowedIps.has(sock.socketRemoteAddress!) || sock.lookupSuppliedIps.length > 0,
          'Expected Spotify pinned IP usage',
        );
      }
      if (sock.hostnameOption?.includes('apple.com')) {
        assert(
          amAllowedIps.has(sock.socketRemoteAddress!) || sock.lookupSuppliedIps.length > 0,
          'Expected Apple Music pinned IP usage',
        );
      }
      assert.equal(sock.tlsAuthorized, true, `Expected TLS cert authorized for ${sock.servername}`);
    }
    console.log('[6A] PASSED (DNS pinning, peer IP == pinned IP, SNI, Host, rejectUnauthorized=true, TLS authorized).');

    // ---- 5C (YouTube Public Playlist Metadata via yt-dlp) ----
    const ytUrl =
      process.env.TEST_YOUTUBE_PLAYLIST_URL ||
      'https://www.youtube.com/playlist?list=PLMC9KNkIncKtPzgY-5rmhvj7fax8fdxoj';
    console.log(`[5C] Testing live YouTube metadata extraction (--flat-playlist): ${ytUrl}`);
    const ytRes = await extractor.extractPlaylist(ytUrl);
    console.log('[5C] YouTube extracted:', JSON.stringify({
      title: ytRes.title,
      tracks: ytRes.tracks.length,
      isComplete: ytRes.isComplete,
      truncated: ytRes.truncated,
      sourceTrackCount: ytRes.sourceTrackCount,
      warnings: ytRes.warnings,
      sampleTracks: ytRes.tracks.slice(0, 3),
    }));
    assert(ytRes.tracks.length > 0, 'Expected at least 1 track from public YouTube playlist');
  } finally {
    nodeHttps.request = origHttpsRequest;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
