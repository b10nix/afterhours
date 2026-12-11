import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { In, Repository } from 'typeorm';
import { Playlist, PlaylistItem, Track } from '../database/entities';

export interface CreatePlaylistDto {
  title: string;
  description?: string;
  isPublic?: boolean;
  initialTrackId?: string;
  trackIds?: string[];
}

export interface UpdatePlaylistDto {
  title?: string;
  description?: string;
  isPublic?: boolean;
}

const MAX_PLAYLIST_COVER_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_IMAGE_DIMENSION = 8192;
const MAX_IMAGE_PIXELS = 40_000_000;

@Injectable()
export class PlaylistsService {
  constructor(
    @InjectRepository(Playlist)
    private readonly playlistRepo: Repository<Playlist>,
    @InjectRepository(PlaylistItem)
    private readonly playlistItemRepo: Repository<PlaylistItem>,
    @InjectRepository(Track)
    private readonly trackRepo: Repository<Track>,
    private readonly configService?: ConfigService,
  ) {}

  public getPlaylistCoversDir(): string {
    const dataDir =
      this.configService?.get<string>('storage.dataDir') ||
      process.env.DATA_DIR ||
      path.resolve(process.cwd(), 'data');
    return path.resolve(dataDir, 'playlists', 'covers');
  }

  public buildPublicCoverUrl(storageKey: string | null | undefined, sha256?: string | null): string | null {
    if (!storageKey) return null;
    const filename = path.basename(storageKey);
    const version = sha256 ? `?v=${sha256.slice(0, 8)}` : '';
    return `/api/playlists/covers/${encodeURIComponent(filename)}${version}`;
  }

  public async getUserPlaylists(userId: string): Promise<Playlist[]> {
    return this.playlistRepo.find({
      where: { userId },
      relations: ['items', 'items.track'],
      order: { createdAt: 'DESC' },
    });
  }

  public async getPublicPlaylists(page = 1, limit = 20): Promise<{ data: Playlist[]; total: number }> {
    const take = Math.min(Math.max(limit, 1), 50);
    const skip = (Math.max(page, 1) - 1) * take;

    const [data, total] = await this.playlistRepo.findAndCount({
      where: { isPublic: true },
      relations: ['user', 'user.profile', 'items', 'items.track'],
      order: { createdAt: 'DESC' },
      take,
      skip,
    });

    return { data, total };
  }

  public async getPlaylistById(playlistId: string, currentUserId?: string): Promise<Playlist> {
    const playlist = await this.playlistRepo.findOne({
      where: { id: playlistId },
      relations: ['user', 'user.profile', 'items', 'items.track', 'items.track.artist', 'items.track.album'],
      order: { items: { position: 'ASC' } },
    });

    if (!playlist) {
      throw new NotFoundException(`Playlist with ID ${playlistId} not found`);
    }

    if (!playlist.isPublic && playlist.userId !== currentUserId) {
      throw new ForbiddenException('This playlist is private');
    }

    return playlist;
  }

  /**
   * Creates a playlist atomically, optionally seeding initialTrackId or ordered trackIds
   * inside a single transaction so partial states cannot occur.
   */
  public async createPlaylist(userId: string, dto: CreatePlaylistDto): Promise<Playlist> {
    const seedIds: string[] = [];
    if (dto.initialTrackId) seedIds.push(dto.initialTrackId);
    if (Array.isArray(dto.trackIds)) {
      for (const tid of dto.trackIds) {
        if (tid && !seedIds.includes(tid)) {
          seedIds.push(tid);
        }
      }
    }

    if (seedIds.length > 0 && this.playlistRepo.manager?.transaction) {
      const tracks = await this.trackRepo.find({ where: { id: In(seedIds) } });
      const trackMap = new Map(tracks.map((t) => [t.id, t]));
      for (const tid of seedIds) {
        if (!trackMap.has(tid)) {
          throw new NotFoundException(`Track with ID ${tid} not found`);
        }
      }

      return this.playlistRepo.manager.transaction(async (em) => {
        const plRepo = em.getRepository(Playlist);
        const itemRepo = em.getRepository(PlaylistItem);

        const created = await plRepo.save(
          plRepo.create({
            userId,
            title: dto.title.trim(),
            description: dto.description?.trim() || null,
            isPublic: dto.isPublic !== undefined ? dto.isPublic : true,
          }),
        );

        const items = seedIds.map((tid, idx) =>
          itemRepo.create({
            playlistId: created.id,
            trackId: tid,
            position: idx,
            isAvailable: true,
          }),
        );
        await itemRepo.save(items);
        created.items = items;
        return created;
      });
    }

    const playlist = this.playlistRepo.create({
      userId,
      title: dto.title.trim(),
      description: dto.description?.trim() || null,
      isPublic: dto.isPublic !== undefined ? dto.isPublic : true,
    });

    const saved = await this.playlistRepo.save(playlist);

    if (seedIds.length > 0) {
      for (let i = 0; i < seedIds.length; i++) {
        await this.addTrackToPlaylist(saved.id, userId, seedIds[i]);
      }
      return this.getPlaylistById(saved.id, userId);
    }

    return saved;
  }

  public async findImportedPlaylistByJobId(
    importJobId: string,
    userId: string,
  ): Promise<Playlist | null> {
    const cleanJobId = (importJobId || '').trim();
    if (!cleanJobId) return null;
    const found = await this.playlistRepo.findOne({
      where: { importJobId: cleanJobId, userId },
      relations: ['items'],
    });
    if (!found) return null;
    found.items = (found.items || []).slice().sort((a, b) => a.position - b.position);
    return found;
  }

  private async reconcileExistingImportedPlaylist(
    existing: Playlist,
    items: Array<{
      trackId: string | null;
      titleOverride?: string | null;
      artistOverride?: string | null;
      isAvailable: boolean;
    }>,
    itemRepo: Repository<PlaylistItem>,
  ): Promise<Playlist> {
    const existingItems = await itemRepo.find({
      where: { playlistId: existing.id },
      order: { position: 'ASC' },
    });
    const byPos = new Map<number, PlaylistItem>();
    for (const item of existingItems) {
      byPos.set(item.position, item);
    }

    const missingRows: PlaylistItem[] = [];
    for (let idx = 0; idx < items.length; idx++) {
      if (!byPos.has(idx)) {
        const entry = items[idx];
        missingRows.push(
          itemRepo.create({
            playlistId: existing.id,
            trackId: entry.trackId ?? null,
            position: idx,
            titleOverride: entry.titleOverride ?? null,
            artistOverride: entry.artistOverride ?? null,
            isAvailable: entry.isAvailable,
          }),
        );
      }
    }

    if (missingRows.length > 0) {
      await itemRepo.save(missingRows);
      const refreshed = await itemRepo.find({
        where: { playlistId: existing.id },
        order: { position: 'ASC' },
      });
      existing.items = refreshed.length >= existingItems.length ? refreshed : [...existingItems, ...missingRows].sort((a, b) => a.position - b.position);
    } else {
      existing.items = existingItems;
    }

    return existing;
  }

  /**
   * Creates an imported playlist idempotently using PostgreSQL `import_job_id`
   * uniqueness, preserving exact track order, duplicate track occurrences, and
   * unmatched/unresolved items with original metadata.
   */
  public async createImportedPlaylist(
    userId: string,
    params: {
      title: string;
      description?: string;
      coverUrl?: string | null;
      isPublic?: boolean;
      importJobId?: string | null;
      items: Array<{
        trackId: string | null;
        titleOverride?: string | null;
        artistOverride?: string | null;
        isAvailable: boolean;
      }>;
    },
  ): Promise<Playlist> {
    const cleanTitle = (params.title || 'Imported Playlist').trim().slice(0, 100);
    const cleanDescription = params.description?.trim()
      ? params.description.trim().slice(0, 500)
      : null;
    const isPublic = params.isPublic !== undefined ? params.isPublic : true;
    const cleanImportJobId = params.importJobId?.trim() || null;

    const persistWithRepositories = async (
      plRepo: Repository<Playlist>,
      itemRepo: Repository<PlaylistItem>,
    ) => {
      if (cleanImportJobId) {
        const alreadyCommitted = await plRepo.findOne({
          where: { importJobId: cleanImportJobId, userId },
          relations: ['items'],
        });
        if (alreadyCommitted) {
          return this.reconcileExistingImportedPlaylist(alreadyCommitted, params.items, itemRepo);
        }
      }

      let created: Playlist;
      try {
        created = await plRepo.save(
          plRepo.create({
            userId,
            importJobId: cleanImportJobId,
            title: cleanTitle,
            description: cleanDescription,
            coverUrl: params.coverUrl || null,
            isPublic,
          }),
        );
      } catch (err: any) {
        if (
          cleanImportJobId &&
          (err?.code === '23505' ||
            String(err?.message || '').toLowerCase().includes('unique'))
        ) {
          const raced = await plRepo.findOne({
            where: { importJobId: cleanImportJobId, userId },
            relations: ['items'],
          });
          if (raced) {
            return this.reconcileExistingImportedPlaylist(raced, params.items, itemRepo);
          }
        }
        throw err;
      }

      if (params.items.length > 0) {
        const rows = params.items.map((entry, idx) =>
          itemRepo.create({
            playlistId: created.id,
            trackId: entry.trackId ?? null,
            position: idx,
            titleOverride: entry.titleOverride ?? null,
            artistOverride: entry.artistOverride ?? null,
            isAvailable: entry.isAvailable,
          }),
        );
        await itemRepo.save(rows);
        created.items = rows;
      } else {
        created.items = [];
      }

      return created;
    };

    if (this.playlistRepo.manager?.transaction) {
      return this.playlistRepo.manager.transaction(async (em) =>
        persistWithRepositories(em.getRepository(Playlist), em.getRepository(PlaylistItem)),
      );
    }

    return persistWithRepositories(this.playlistRepo, this.playlistItemRepo);
  }

  /**
   * Updates an imported playlist item slot by its immutable PlaylistItem.id
   * so user reordering or deletions cannot cause wrong-row overwrites on retry.
   */
  public async updateImportedPlaylistItem(
    playlistId: string,
    userId: string,
    itemId: string,
    update: {
      trackId: string | null;
      titleOverride?: string | null;
      artistOverride?: string | null;
      isAvailable: boolean;
    },
  ): Promise<boolean> {
    if (!itemId) return false;
    const playlist = await this.getPlaylistById(playlistId, userId);
    if (playlist.userId !== userId) {
      throw new ForbiddenException('You can only update your own playlists');
    }
    const existing = await this.playlistItemRepo.findOne({
      where: { id: itemId, playlistId },
    });
    if (!existing) return false;

    existing.trackId = update.trackId;
    existing.titleOverride = update.titleOverride ?? null;
    existing.artistOverride = update.artistOverride ?? null;
    existing.isAvailable = update.isAvailable;
    await this.playlistItemRepo.save(existing);
    return true;
  }

  public async updatePlaylist(
    playlistId: string,
    userId: string,
    dto: UpdatePlaylistDto,
  ): Promise<Playlist> {
    const playlist = await this.getPlaylistById(playlistId, userId);

    if (playlist.userId !== userId) {
      throw new ForbiddenException('You can only update your own playlists');
    }

    if (dto.title !== undefined) playlist.title = dto.title.trim();
    if (dto.description !== undefined) {
      const d = dto.description.trim();
      playlist.description = d.length === 0 ? null : d;
    }
    if (dto.isPublic !== undefined) playlist.isPublic = dto.isPublic;

    return this.playlistRepo.save(playlist);
  }

  public async deletePlaylist(playlistId: string, userId: string): Promise<void> {
    const playlist = await this.getPlaylistById(playlistId, userId);

    if (playlist.userId !== userId) {
      throw new ForbiddenException('You can only delete your own playlists');
    }

    const oldKey = playlist.coverStorageKey;
    await this.playlistRepo.remove(playlist);
    if (oldKey) {
      await this.deleteCoverFileIfUnreferenced(oldKey);
    }
  }

  public async addTrackToPlaylist(
    playlistId: string,
    userId: string,
    trackId: string,
  ): Promise<PlaylistItem> {
    const playlist = await this.getPlaylistById(playlistId, userId);

    if (playlist.userId !== userId) {
      throw new ForbiddenException('You can only add tracks to your own playlists');
    }

    const track = await this.trackRepo.findOne({ where: { id: trackId } });
    if (!track) {
      throw new NotFoundException(`Track with ID ${trackId} not found`);
    }

    const existing = await this.playlistItemRepo.findOne({
      where: { playlistId, trackId },
    });
    if (existing) {
      throw new ConflictException('Track is already in this playlist.');
    }

    const lastItem = await this.playlistItemRepo.findOne({
      where: { playlistId },
      order: { position: 'DESC' },
    });
    const nextPosition = lastItem ? lastItem.position + 1 : 0;

    const item = this.playlistItemRepo.create({
      playlistId,
      trackId,
      position: nextPosition,
      isAvailable: true,
    });

    const saved = await this.playlistItemRepo.save(item);
    saved.track = track;
    return saved;
  }

  public async removeTrackFromPlaylist(
    playlistId: string,
    userId: string,
    itemId: string,
  ): Promise<void> {
    const playlist = await this.getPlaylistById(playlistId, userId);

    if (playlist.userId !== userId) {
      throw new ForbiddenException('You can only modify your own playlists');
    }

    const item = await this.playlistItemRepo.findOne({
      where: { id: itemId, playlistId },
    });
    if (!item) {
      throw new NotFoundException(`Item with ID ${itemId} not found in playlist`);
    }

    await this.playlistItemRepo.remove(item);
    await this.compactPositions(playlistId);
  }

  public async reorderPlaylistTracks(
    playlistId: string,
    userId: string,
    itemId: string,
    targetPosition: number,
  ): Promise<PlaylistItem[]> {
    const playlist = await this.getPlaylistById(playlistId, userId);

    if (playlist.userId !== userId) {
      throw new ForbiddenException('You can only modify your own playlists');
    }

    const items = await this.playlistItemRepo.find({
      where: { playlistId },
      order: { position: 'ASC' },
      relations: ['track'],
    });

    const currentIndex = items.findIndex((i) => i.id === itemId);
    if (currentIndex === -1) {
      throw new NotFoundException(`Playlist item ${itemId} not found`);
    }

    const [moved] = items.splice(currentIndex, 1);
    const clampedTarget = Math.max(0, Math.min(targetPosition, items.length));
    items.splice(clampedTarget, 0, moved);

    for (let pos = 0; pos < items.length; pos++) {
      items[pos].position = pos;
    }

    await this.playlistItemRepo.save(items);
    return items;
  }

  /**
   * Validates magic bytes (JPEG, PNG, WebP), enforces 5 MB limit, and inspects
   * actual image dimensions to guard against corrupted headers or decompression bombs.
   */
  public validateAndDecodeCoverBuffer(
    buf: Buffer,
  ): { mimeType: string; ext: string; width: number; height: number } {
    if (!buf || buf.length === 0 || buf.length > MAX_PLAYLIST_COVER_BYTES) {
      throw new BadRequestException('Cover image must be between 1 byte and 5 MB.');
    }

    let mimeType: string | null = null;
    let ext: string | null = null;
    let width = 0;
    let height = 0;

    // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR
    if (
      buf.length >= 24 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    ) {
      mimeType = 'image/png';
      ext = '.png';
      width = buf.readUInt32BE(16);
      height = buf.readUInt32BE(20);
    }
    // JPEG: FF D8 FF -> scan SOF0..SOF3 markers for dimensions
    else if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      mimeType = 'image/jpeg';
      ext = '.jpg';
      let offset = 2;
      while (offset + 9 < buf.length) {
        if (buf[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const marker = buf[offset + 1];
        if (marker === 0xd9 || marker === 0xda) break;
        if (marker >= 0xc0 && marker <= 0xc3) {
          height = buf.readUInt16BE(offset + 5);
          width = buf.readUInt16BE(offset + 7);
          break;
        }
        const segLen = buf.readUInt16BE(offset + 2);
        if (segLen < 2) break;
        offset += 2 + segLen;
      }
    }
    // WebP: RIFF....WEBP
    else if (
      buf.length >= 30 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      mimeType = 'image/webp';
      ext = '.webp';
      const chunkHeader = buf.subarray(12, 16).toString('ascii');
      if (chunkHeader === 'VP8X' && buf.length >= 30) {
        width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      } else if (chunkHeader === 'VP8 ' && buf.length >= 30) {
        width = buf.readUInt16LE(26) & 0x3fff;
        height = buf.readUInt16LE(28) & 0x3fff;
      } else if (chunkHeader === 'VP8L' && buf.length >= 25) {
        const b1 = buf[21], b2 = buf[22], b3 = buf[23], b4 = buf[24];
        width = 1 + (((b2 & 0x3f) << 8) | b1);
        height = 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6));
      }
    }

    if (!mimeType || !ext) {
      throw new BadRequestException('Unsupported cover format. Allowed formats: JPEG, PNG, WebP.');
    }

    if (
      width < 1 ||
      height < 1 ||
      width > MAX_IMAGE_DIMENSION ||
      height > MAX_IMAGE_DIMENSION ||
      width * height > MAX_IMAGE_PIXELS
    ) {
      throw new BadRequestException('Invalid or unsafe image dimensions.');
    }

    return { mimeType, ext, width, height };
  }

  public async uploadPlaylistCover(
    playlistId: string,
    userId: string,
    payload: { dataBase64: string; mimeType?: string; filename?: string },
  ): Promise<Playlist> {
    const playlist = await this.getPlaylistById(playlistId, userId);
    if (playlist.userId !== userId) {
      throw new ForbiddenException('You can only modify your own playlists');
    }

    const cleanB64 = String(payload.dataBase64 || '').replace(
      /^data:image\/[a-zA-Z0-9+.-]+;base64,/,
      '',
    );
    if (!cleanB64) {
      throw new BadRequestException('Cover image payload is empty.');
    }

    const buf = Buffer.from(cleanB64, 'base64');
    const validated = this.validateAndDecodeCoverBuffer(buf);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

    const coversDir = this.getPlaylistCoversDir();
    await fs.promises.mkdir(coversDir, { recursive: true });

    const finalFilename = `${playlist.id}_${sha256.slice(0, 8)}${validated.ext}`;
    const storageKey = `playlists/covers/${finalFilename}`;
    const finalPath = path.join(coversDir, finalFilename);
    const tempPath = path.join(coversDir, `tmp_${playlist.id}_${Date.now()}${validated.ext}`);

    await fs.promises.writeFile(tempPath, buf);
    try {
      await fs.promises.rename(tempPath, finalPath);
    } catch (err) {
      await fs.promises.unlink(tempPath).catch(() => {});
      throw err;
    }

    const oldStorageKey = playlist.coverStorageKey;
    playlist.coverStorageKey = storageKey;
    playlist.coverUrl = this.buildPublicCoverUrl(storageKey, sha256);
    playlist.coverMimeType = validated.mimeType;
    playlist.coverSizeBytes = buf.length;
    playlist.coverSha256 = sha256;

    const saved = await this.playlistRepo.save(playlist);

    if (oldStorageKey && oldStorageKey !== storageKey) {
      await this.deleteCoverFileIfUnreferenced(oldStorageKey);
    }

    return saved;
  }

  public async removePlaylistCover(playlistId: string, userId: string): Promise<Playlist> {
    const playlist = await this.getPlaylistById(playlistId, userId);
    if (playlist.userId !== userId) {
      throw new ForbiddenException('You can only modify your own playlists');
    }

    const oldStorageKey = playlist.coverStorageKey;
    playlist.coverUrl = null;
    playlist.coverStorageKey = null;
    playlist.coverMimeType = null;
    playlist.coverSizeBytes = null;
    playlist.coverSha256 = null;

    const saved = await this.playlistRepo.save(playlist);
    if (oldStorageKey) {
      await this.deleteCoverFileIfUnreferenced(oldStorageKey);
    }
    return saved;
  }

  private async deleteCoverFileIfUnreferenced(storageKey: string): Promise<void> {
    try {
      const refCount = await this.playlistRepo.count({
        where: { coverStorageKey: storageKey },
      });
      if (refCount > 0) return;
      const filename = path.basename(storageKey);
      const absPath = path.join(this.getPlaylistCoversDir(), filename);
      await fs.promises.unlink(absPath).catch(() => {});
    } catch {
      // Non-fatal cleanup
    }
  }

  private async compactPositions(playlistId: string): Promise<void> {
    const items = await this.playlistItemRepo.find({
      where: { playlistId },
      order: { position: 'ASC' },
    });

    let updated = false;
    for (let i = 0; i < items.length; i++) {
      if (items[i].position !== i) {
        items[i].position = i;
        updated = true;
      }
    }

    if (updated) {
      await this.playlistItemRepo.save(items);
    }
  }
}
