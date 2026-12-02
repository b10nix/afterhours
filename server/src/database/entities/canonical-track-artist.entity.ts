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
import { Artist } from './artist.entity';
import { ArtistCreditRole } from './artist-credit.types';
import { CanonicalTrack } from './canonical-track.entity';

@Entity('canonical_track_artists')
@Unique('UQ_canonical_track_artists_track_artist_role', [
  'canonicalTrackId',
  'artistId',
  'role',
])
@Index('IDX_canonical_track_artists_track_id', ['canonicalTrackId'])
@Index('IDX_canonical_track_artists_artist_id', ['artistId'])
export class CanonicalTrackArtist {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'canonical_track_id' })
  canonicalTrackId!: string;

  @ManyToOne(() => CanonicalTrack, (ct) => ct.artistCredits, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'canonical_track_id' })
  canonicalTrack!: CanonicalTrack;

  @Column({ type: 'uuid', name: 'artist_id' })
  artistId!: string;

  @ManyToOne(() => Artist, (artist) => artist.canonicalTrackCredits, { onDelete: 'CASCADE' })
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
