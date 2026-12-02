import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { Album } from './album.entity';
import { Artist } from './artist.entity';
import { ArtistCreditRole } from './artist-credit.types';

@Entity('album_artists')
@Unique('UQ_album_artists_album_artist_role', ['albumId', 'artistId', 'role'])
@Index('IDX_album_artists_album_id', ['albumId'])
@Index('IDX_album_artists_artist_id', ['artistId'])
export class AlbumArtist {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'album_id' })
  albumId!: string;

  @ManyToOne(() => Album, (album) => album.artistCredits, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'album_id' })
  album!: Album;

  @Column({ type: 'uuid', name: 'artist_id' })
  artistId!: string;

  @ManyToOne(() => Artist, (artist) => artist.albumCredits, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'artist_id' })
  artist!: Artist;

  @Column({
    type: 'varchar',
    length: 32,
    default: ArtistCreditRole.Primary,
  })
  role!: ArtistCreditRole;

  @Column({ type: 'int', default: 0 })
  position!: number;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;
}
