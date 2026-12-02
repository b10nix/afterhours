import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Album, Artist, Genre, Track } from '../database/entities';
import { detectTrackLyricsFormat } from '../lyrics/lyrics.service';

@Injectable()
export class CatalogService {
  constructor(
    @InjectRepository(Track)
    private readonly trackRepo: Repository<Track>,
    @InjectRepository(Artist)
    private readonly artistRepo: Repository<Artist>,
    @InjectRepository(Album)
    private readonly albumRepo: Repository<Album>,
    @InjectRepository(Genre)
    private readonly genreRepo: Repository<Genre>,
  ) {}

  public async getTracks(page = 1, limit = 50): Promise<{ data: Track[]; total: number; page: number; limit: number }> {
    const take = Math.min(Math.max(limit, 1), 100);
    const skip = (Math.max(page, 1) - 1) * take;

    const [data, total] = await this.trackRepo.findAndCount({
      relations: ['artist', 'album', 'lyrics'],
      order: { createdAt: 'DESC' },
      take,
      skip,
    });

    const enriched = data.map((track) => {
      const lyricsFormat = detectTrackLyricsFormat(track.lyrics);
      if (lyricsFormat) {
        (track as Track & { lyricsFormat?: string }).lyricsFormat = lyricsFormat;
      }
      return track;
    });

    return { data: enriched, total, page, limit: take };
  }

  public async getTrackById(id: string): Promise<Track> {
    const track = await this.trackRepo.findOne({
      where: { id },
      relations: ['artist', 'album', 'sources', 'lyrics'],
    });

    if (!track) {
      throw new NotFoundException(`Track with ID ${id} not found`);
    }

    return track;
  }

  public async getArtists(page = 1, limit = 50): Promise<{ data: Artist[]; total: number; page: number; limit: number }> {
    const take = Math.min(Math.max(limit, 1), 100);
    const skip = (Math.max(page, 1) - 1) * take;

    const [data, total] = await this.artistRepo.findAndCount({
      order: { name: 'ASC' },
      take,
      skip,
    });

    return { data, total, page, limit: take };
  }

  public async getArtistById(id: string): Promise<Artist> {
    const artist = await this.artistRepo.findOne({
      where: { id },
      relations: ['albums', 'tracks', 'tracks.album'],
    });

    if (!artist) {
      throw new NotFoundException(`Artist with ID ${id} not found`);
    }

    return artist;
  }

  public async getAlbums(page = 1, limit = 50): Promise<{ data: Album[]; total: number; page: number; limit: number }> {
    const take = Math.min(Math.max(limit, 1), 100);
    const skip = (Math.max(page, 1) - 1) * take;

    const [data, total] = await this.albumRepo.findAndCount({
      relations: ['artist'],
      order: { title: 'ASC' },
      take,
      skip,
    });

    return { data, total, page, limit: take };
  }

  public async getAlbumById(id: string): Promise<Album> {
    const album = await this.albumRepo.findOne({
      where: { id },
      relations: ['artist', 'tracks', 'tracks.artist'],
    });

    if (!album) {
      throw new NotFoundException(`Album with ID ${id} not found`);
    }

    // Sort tracks by trackNumber ASC
    if (album.tracks) {
      album.tracks.sort((a, b) => (a.trackNumber || 0) - (b.trackNumber || 0));
    }

    return album;
  }

  public async getGenres(): Promise<Genre[]> {
    return this.genreRepo.find({
      order: { name: 'ASC' },
    });
  }
}
