import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Repository } from 'typeorm';
import { promisify } from 'util';
import {
  Album,
  Artist,
  AssetType,
  Genre,
  MediaAsset,
  Track,
  TrackSource,
  TrackSourceStatus,
  TrackSourceType,
  VaultInventoryItem,
  VaultScanCheckpoint,
} from '../database/entities';
import {
  TelegramVaultAdapter,
  TelegramVaultAdapterStatus,
  TelegramVaultChannelInfo,
} from './telegram-vault.adapter';

const execFileAsync = promisify(execFile);

export interface VaultFileItem {
  filename: string;
  sizeBytes: number;
  format: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  isImported: boolean;
  trackId?: string;
}

export interface ExtractedMetadata {
  title: string;
  artist: string;
  album: string;
  genre: string | null;
  releaseYear: number | null;
  trackNumber: number | null;
  discNumber: number | null;
  durationMs: number;
  audioFormat: string;
  bitrateKbps: number | null;
  sha256: string;
  sizeBytes: number;
  hasArtwork: boolean;
  artworkFilename: string | null;
}

export interface VaultStatusDto {
  localVault: {
    vaultDirExists: boolean;
    importedTrackSourceCount: number;
  };
  telegramVault: TelegramVaultAdapterStatus & {
    channelInfo: TelegramVaultChannelInfo | null;
    checkpoint: {
      lastScannedMessageId: number;
      highestSeenMessageId: number;
      totalMessagesScanned: number;
      totalAudioFound: number;
      scanDirection: string;
      lastScanStatus: string;
      lastScanStartedAt: string | null;
      lastScanCompletedAt: string | null;
    } | null;
    inventorySummary: {
      total: number;
      byStatus: Record<string, number>;
    };
  };
  benchmarkGate: {
    largeFlacStabilityPassed: boolean;
    requiredBeforeMilestone: 'M6.9B';
  };
}

@Injectable()
export class VaultService {
  private readonly logger = new Logger(VaultService.name);

  constructor(
    @InjectRepository(Artist)
    private readonly artistRepo: Repository<Artist>,
    @InjectRepository(Album)
    private readonly albumRepo: Repository<Album>,
    @InjectRepository(Genre)
    private readonly genreRepo: Repository<Genre>,
    @InjectRepository(Track)
    private readonly trackRepo: Repository<Track>,
    @InjectRepository(TrackSource)
    private readonly trackSourceRepo: Repository<TrackSource>,
    @InjectRepository(MediaAsset)
    private readonly mediaAssetRepo: Repository<MediaAsset>,
    private readonly configService: ConfigService,
    @Optional()
    @InjectRepository(VaultInventoryItem)
    private readonly vaultInventoryRepo?: Repository<VaultInventoryItem>,
    @Optional()
    @InjectRepository(VaultScanCheckpoint)
    private readonly vaultCheckpointRepo?: Repository<VaultScanCheckpoint>,
    @Optional()
    private readonly telegramVaultAdapter?: TelegramVaultAdapter,
  ) {}

  /**
   * Resolves the primary vault directory.
   */
  public getVaultDir(): string {
    const custom = process.env.VAULT_DIR || this.configService.get<string>('storage.vaultDir');
    if (custom && fs.existsSync(custom)) {
      return custom;
    }

    const containerVault = '/app/data/vault';
    if (fs.existsSync(containerVault)) {
      return containerVault;
    }

    const localDataVault = path.resolve(process.cwd(), 'data/vault');
    if (fs.existsSync(localDataVault)) {
      return localDataVault;
    }

    const fallbackCache = path.resolve(process.cwd(), '../afterhours/cache/audio');
    if (fs.existsSync(fallbackCache)) {
      return fallbackCache;
    }

    return localDataVault;
  }

  /**
   * Resolves the artwork directory.
   */
  public getArtworkDir(): string {
    const containerArtwork = '/app/data/artwork';
    if (fs.existsSync(containerArtwork)) {
      return containerArtwork;
    }

    const localDataArtwork = path.resolve(process.cwd(), 'data/artwork');
    if (fs.existsSync(localDataArtwork)) {
      return localDataArtwork;
    }

    const fallbackArtwork = path.resolve(process.cwd(), '../afterhours/cache/artwork');
    if (fs.existsSync(fallbackArtwork)) {
      return fallbackArtwork;
    }

    return localDataArtwork;
  }

  /**
   * Computes SHA-256 of a local file.
   */
  public async computeFileSha256(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (data) => hash.update(data));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', (err) => reject(err));
    });
  }

  /**
   * Normalizes a string for matching and deduplication.
   */
  public normalizeName(name: string): string {
    return name
      .toLowerCase()
      .trim()
      .replace(/\s+/g, ' ');
  }

  /**
   * Extracts audio metadata using ffprobe.
   */
  public async extractMetadata(filePath: string): Promise<ExtractedMetadata> {
    const stat = await fs.promises.stat(filePath);
    const sha256 = await this.computeFileSha256(filePath);
    const ext = path.extname(filePath).replace('.', '').toLowerCase();
    const basename = path.basename(filePath, path.extname(filePath));

    let title = basename;
    let artist = 'Unknown Artist';
    let album = 'Unknown Album';
    let genre: string | null = null;
    let releaseYear: number | null = null;
    let trackNumber: number | null = null;
    let discNumber: number | null = null;
    let durationMs = 0;
    let audioFormat = ext;
    let bitrateKbps: number | null = null;
    let hasArtwork = false;
    let artworkFilename: string | null = null;

    try {
      const ffprobeBin = process.env.FFPROBE_PATH || 'ffprobe';
      const { stdout } = await execFileAsync(ffprobeBin, [
        '-v',
        'quiet',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath,
      ]);

      const probeData = JSON.parse(stdout);
      const format = probeData.format || {};
      const tags = format.tags || {};

      title = tags.title || tags.TITLE || basename;
      artist =
        tags.artist ||
        tags.ARTIST ||
        tags.album_artist ||
        tags.ALBUM_ARTIST ||
        tags.composer ||
        'Unknown Artist';
      album = tags.album || tags.ALBUM || 'Unknown Album';
      genre = tags.genre || tags.GENRE || null;

      if (tags.date || tags.DATE) {
        const rawDate = String(tags.date || tags.DATE).trim();
        const parsedYear = parseInt(rawDate.slice(0, 4), 10);
        if (!isNaN(parsedYear)) {
          releaseYear = parsedYear;
        }
      }

      if (tags.track || tags.TRACK) {
        const trackStr = String(tags.track || tags.TRACK).split('/')[0].trim();
        const parsedTrack = parseInt(trackStr, 10);
        if (!isNaN(parsedTrack)) {
          trackNumber = parsedTrack;
        }
      }

      if (tags.disc || tags.DISC) {
        const discStr = String(tags.disc || tags.DISC).split('/')[0].trim();
        const parsedDisc = parseInt(discStr, 10);
        if (!isNaN(parsedDisc)) {
          discNumber = parsedDisc;
        }
      }

      if (format.duration) {
        durationMs = Math.round(Number(format.duration) * 1000);
      }

      if (format.bit_rate) {
        bitrateKbps = Math.round(Number(format.bit_rate) / 1000);
      }

      if (format.format_name) {
        audioFormat = format.format_name.split(',')[0].trim();
      }

      // Check streams for attached cover art (video stream with attached_pic)
      if (Array.isArray(probeData.streams)) {
        for (const stream of probeData.streams) {
          if (stream.disposition?.attached_pic === 1 || stream.codec_type === 'video') {
            hasArtwork = true;
            break;
          }
        }
      }
    } catch (probeErr: any) {
      this.logger.warn(`ffprobe failed for ${filePath}: ${probeErr?.message || probeErr}`);
    }

    // Check if artwork file exists in artwork directory matching sha256 or basename
    const artworkDir = this.getArtworkDir();
    if (fs.existsSync(artworkDir)) {
      try {
        const artworkFiles = fs.readdirSync(artworkDir);
        const match = artworkFiles.find((f) =>
          f.includes(sha256.slice(0, 16)) ||
          f.includes(basename.slice(0, 16)),
        );
        if (match) {
          artworkFilename = match;
          hasArtwork = true;
        }
      } catch {
        // Ignore read error
      }
    }

    return {
      title,
      artist,
      album,
      genre,
      releaseYear,
      trackNumber,
      discNumber,
      durationMs,
      audioFormat,
      bitrateKbps,
      sha256,
      sizeBytes: stat.size,
      hasArtwork,
      artworkFilename,
    };
  }

  /**
   * Returns sanitized local & Telegram Vault status, inventory counts, and checkpoint state.
   * Never exposes secrets, raw session strings, or host filesystem paths.
   */
  public async getVaultStatus(): Promise<VaultStatusDto> {
    const vaultDirExists = fs.existsSync(this.getVaultDir());
    const importedTrackSourceCount = await this.trackSourceRepo.count({
      where: { provider: 'telegram_vault' },
    });

    const adapterStatus: TelegramVaultAdapterStatus = this.telegramVaultAdapter
      ? this.telegramVaultAdapter.getStatus()
      : {
          isConfigured: false,
          sessionMode: 'user_mtproto',
          connectionState: 'unconfigured',
          hasApiId: false,
          hasApiHash: false,
          hasChatId: false,
          hasDedicatedUserSession: false,
          chatId: null,
          account: null,
          lastError: null,
          lastConnectedAt: null,
        };

    const channelInfo =
      this.telegramVaultAdapter && this.telegramVaultAdapter.isConnected()
        ? await this.telegramVaultAdapter.getChannelInfo()
        : null;

    let checkpoint: VaultStatusDto['telegramVault']['checkpoint'] = null;
    if (this.vaultCheckpointRepo && adapterStatus.chatId) {
      const row = await this.vaultCheckpointRepo.findOne({
        where: { chatId: adapterStatus.chatId },
      });
      if (row) {
        checkpoint = {
          lastScannedMessageId: row.lastScannedMessageId,
          highestSeenMessageId: row.highestSeenMessageId,
          totalMessagesScanned: row.totalMessagesScanned,
          totalAudioFound: row.totalAudioFound,
          scanDirection: row.scanDirection,
          lastScanStatus: row.lastScanStatus,
          lastScanStartedAt: row.lastScanStartedAt?.toISOString() ?? null,
          lastScanCompletedAt: row.lastScanCompletedAt?.toISOString() ?? null,
        };
      }
    }

    const byStatus: Record<string, number> = {};
    let totalInventory = 0;
    if (this.vaultInventoryRepo) {
      const grouped = await this.vaultInventoryRepo
        .createQueryBuilder('item')
        .select('item.scanStatus', 'scanStatus')
        .addSelect('COUNT(*)', 'cnt')
        .groupBy('item.scanStatus')
        .getRawMany<{ scanStatus: string; cnt: string }>();

      for (const row of grouped) {
        const count = Number(row.cnt) || 0;
        byStatus[row.scanStatus] = count;
        totalInventory += count;
      }
    }

    return {
      localVault: {
        vaultDirExists,
        importedTrackSourceCount,
      },
      telegramVault: {
        ...adapterStatus,
        channelInfo,
        checkpoint,
        inventorySummary: {
          total: totalInventory,
          byStatus,
        },
      },
      benchmarkGate: {
        largeFlacStabilityPassed: false,
        requiredBeforeMilestone: 'M6.9B',
      },
    };
  }

  /**
   * Lists audio files in the Vault directory and checks their catalog status.
   */
  public async listVaultFiles(): Promise<VaultFileItem[]> {
    const vaultDir = this.getVaultDir();
    if (!fs.existsSync(vaultDir)) {
      return [];
    }

    const supportedExts = new Set(['.flac', '.mp3', '.m4a', '.aac', '.ogg', '.opus', '.wav']);
    const entries = await fs.promises.readdir(vaultDir, { withFileTypes: true });
    const audioFiles = entries.filter(
      (e) => e.isFile() && supportedExts.has(path.extname(e.name).toLowerCase()),
    );

    const results: VaultFileItem[] = [];

    for (const entry of audioFiles) {
      const fullPath = path.join(vaultDir, entry.name);
      try {
        const stat = await fs.promises.stat(fullPath);
        const ext = path.extname(entry.name).toLowerCase();

        // Check if already imported by checking TrackSource with this externalId or MediaAsset
        const existingSource = await this.trackSourceRepo.findOne({
          where: [
            { externalId: entry.name },
            { mediaAsset: { storageKey: fullPath } },
          ],
          relations: ['track'],
        });

        // Quick probe or fallback
        const meta = await this.extractMetadata(fullPath);

        results.push({
          filename: entry.name,
          sizeBytes: stat.size,
          format: ext.replace('.', ''),
          title: meta.title,
          artist: meta.artist,
          album: meta.album,
          durationMs: meta.durationMs,
          isImported: !!existingSource,
          trackId: existingSource?.trackId,
        });
      } catch (err: any) {
        this.logger.warn(`Could not inspect file ${entry.name}: ${err?.message}`);
      }
    }

    return results;
  }

  /**
   * Imports selected files into the music catalog.
   */
  public async importFiles(filenames: string[]): Promise<Track[]> {
    const vaultDir = this.getVaultDir();
    const importedTracks: Track[] = [];

    for (const filename of filenames) {
      // Path traversal security check
      if (filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
        throw new BadRequestException(`Invalid filename: ${filename}`);
      }

      const filePath = path.join(vaultDir, filename);
      if (!fs.existsSync(filePath)) {
        throw new NotFoundException(`File not found in vault: ${filename}`);
      }

      const metadata = await this.extractMetadata(filePath);

      // 1. Find or create Artist
      const artistNormalized = this.normalizeName(metadata.artist);
      let artist = await this.artistRepo.findOne({
        where: { nameNormalized: artistNormalized },
      });
      if (!artist) {
        artist = this.artistRepo.create({
          name: metadata.artist,
          nameNormalized: artistNormalized,
          bio: null,
          artworkUrl: null,
        });
        artist = await this.artistRepo.save(artist);
      }

      // 2. Find or create Album
      const albumNormalized = this.normalizeName(metadata.album);
      let album = await this.albumRepo.findOne({
        where: { titleNormalized: albumNormalized, artistId: artist.id },
      });
      if (!album) {
        album = this.albumRepo.create({
          title: metadata.album,
          titleNormalized: albumNormalized,
          artistId: artist.id,
          releaseYear: metadata.releaseYear,
          coverUrl: metadata.artworkFilename ? `/api/static/artwork/${metadata.artworkFilename}` : null,
        });
        album = await this.albumRepo.save(album);
      }

      // 3. Find or create Genre
      if (metadata.genre) {
        const genreNormalized = this.normalizeName(metadata.genre);
        let genre = await this.genreRepo.findOne({
          where: { nameNormalized: genreNormalized },
        });
        if (!genre) {
          try {
            genre = this.genreRepo.create({
              name: metadata.genre,
              nameNormalized: genreNormalized,
            });
            await this.genreRepo.save(genre);
          } catch {
            // Ignore duplicate insert collision
          }
        }
      }

      // 4. Create or reuse MediaAsset
      let mediaAsset = await this.mediaAssetRepo.findOne({
        where: { sha256: metadata.sha256 },
      });
      if (!mediaAsset) {
        mediaAsset = this.mediaAssetRepo.create({
          assetType: metadata.audioFormat === 'flac' ? AssetType.Flac : AssetType.StandardAudio,
          storageBackend: 'local_disk',
          storageKey: filePath,
          codec: metadata.audioFormat,
          durationMs: metadata.durationMs,
          fileSizeBytes: metadata.sizeBytes.toString(),
          sha256: metadata.sha256,
          verifiedAt: new Date(),
        });
        mediaAsset = await this.mediaAssetRepo.save(mediaAsset);
      }

      // 5. Check if Track already exists for this media asset or filename
      let trackSource = await this.trackSourceRepo.findOne({
        where: [
          { mediaAssetId: mediaAsset.id },
          { externalId: filename },
        ],
        relations: ['track'],
      });

      let track: Track;
      if (trackSource && trackSource.track) {
        track = trackSource.track;
        // Update metadata if needed
        track.artistId = artist.id;
        track.artistName = artist.name;
        track.albumId = album.id;
        track.albumTitle = album.title;
        track.durationMs = metadata.durationMs;
        track.audioFormat = metadata.audioFormat;
        track.bitrateKbps = metadata.bitrateKbps;
        track = await this.trackRepo.save(track);
      } else {
        track = this.trackRepo.create({
          title: metadata.title,
          artistId: artist.id,
          artistName: artist.name,
          albumId: album.id,
          albumTitle: album.title,
          durationMs: metadata.durationMs,
          trackNumber: metadata.trackNumber,
          discNumber: metadata.discNumber,
          audioFormat: metadata.audioFormat,
          bitrateKbps: metadata.bitrateKbps,
          coverUrl: album.coverUrl,
          metadataStatus: 'verified',
        });
        track = await this.trackRepo.save(track);

        trackSource = this.trackSourceRepo.create({
          trackId: track.id,
          sourceType: metadata.audioFormat === 'flac' ? TrackSourceType.LocalFlac : TrackSourceType.External,
          provider: 'telegram_vault',
          externalId: filename,
          mediaAssetId: mediaAsset.id,
          priority: 1,
          status: TrackSourceStatus.Active,
          lastVerifiedAt: new Date(),
        });
        await this.trackSourceRepo.save(trackSource);
      }

      importedTracks.push(track);
      this.logger.log(`Imported track "${track.title}" by "${artist.name}" (${filename})`);
    }

    return importedTracks;
  }
}
