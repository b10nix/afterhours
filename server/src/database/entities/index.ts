export * from './user.entity';
export * from './auth-identity.entity';
export * from './profile.entity';
export * from './artist-credit.types';
export * from './artist.entity';
export * from './album.entity';
export * from './album-track.entity';
export * from './album-artist.entity';
export * from './canonical-track-artist.entity';
export * from './genre.entity';
export * from './track.entity';
export * from './track-source.entity';
export * from './media-asset.entity';
export * from './room.entity';
export * from './room-member.entity';
export * from './room-join-request.entity';
export * from './room-playback.entity';
export * from './room-queue-item.entity';
export * from './playlist.entity';
export * from './playlist-item.entity';
export * from './track-lyrics.entity';
export * from './system-setting.entity';
export * from './system-setting-revision.entity';
export * from './background-job.entity';
export * from './audit-log.entity';
export * from './user-session.entity';
export * from './ws-ticket.entity';
export * from './personal-playback.entity';
export * from './vault-inventory-item.entity';
export * from './vault-scan-checkpoint.entity';
export * from './hot-cache-entry.entity';
export * from './storage-migration-job.entity';
export * from './storage-migration-item.entity';
export * from './admin-web-credential.entity';
export * from './admin-web-session.entity';
export * from './canonical-track.entity';
export * from './track-asset.entity';
export * from './database-backup.entity';
export * from './eq-preset.entity';
export * from './user-eq-preset.entity';
export * from './user-eq-favorite.entity';
export * from './user-eq-preference.entity';
export * from './listening-history.entity';

import { User } from './user.entity';
import { AuthIdentity } from './auth-identity.entity';
import { Profile } from './profile.entity';
import { Artist } from './artist.entity';
import { Album } from './album.entity';
import { AlbumTrack } from './album-track.entity';
import { AlbumArtist } from './album-artist.entity';
import { CanonicalTrackArtist } from './canonical-track-artist.entity';
import { Genre } from './genre.entity';
import { Track } from './track.entity';
import { TrackSource } from './track-source.entity';
import { MediaAsset } from './media-asset.entity';
import { Room } from './room.entity';
import { RoomMember } from './room-member.entity';
import { RoomJoinRequest } from './room-join-request.entity';
import { RoomPlayback } from './room-playback.entity';
import { RoomQueueItem } from './room-queue-item.entity';
import { Playlist } from './playlist.entity';
import { PlaylistItem } from './playlist-item.entity';
import { TrackLyrics } from './track-lyrics.entity';
import { SystemSetting } from './system-setting.entity';
import { SystemSettingRevision } from './system-setting-revision.entity';
import { BackgroundJob } from './background-job.entity';
import { AuditLog } from './audit-log.entity';
import { UserSession } from './user-session.entity';
import { WsTicket } from './ws-ticket.entity';
import { PersonalPlayback } from './personal-playback.entity';
import { VaultInventoryItem } from './vault-inventory-item.entity';
import { VaultScanCheckpoint } from './vault-scan-checkpoint.entity';
import { HotCacheEntry } from './hot-cache-entry.entity';
import { StorageMigrationJob } from './storage-migration-job.entity';
import { StorageMigrationItem } from './storage-migration-item.entity';
import { AdminWebCredential } from './admin-web-credential.entity';
import { AdminWebSession } from './admin-web-session.entity';
import { CanonicalTrack } from './canonical-track.entity';
import { TrackAsset } from './track-asset.entity';
import { DatabaseBackup } from './database-backup.entity';
import { EqPreset } from './eq-preset.entity';
import { UserEqPreset } from './user-eq-preset.entity';
import { UserEqFavorite } from './user-eq-favorite.entity';
import { UserEqPreference } from './user-eq-preference.entity';
import { ListeningHistory } from './listening-history.entity';

export const DOMAIN_ENTITIES = [
  User,
  AuthIdentity,
  Profile,
  Artist,
  Album,
  Genre,
  Track,
  TrackSource,
  MediaAsset,
  Room,
  RoomMember,
  RoomJoinRequest,
  RoomPlayback,
  RoomQueueItem,
  Playlist,
  PlaylistItem,
  TrackLyrics,
  SystemSetting,
  SystemSettingRevision,
  BackgroundJob,
  AuditLog,
  UserSession,
  WsTicket,
  PersonalPlayback,
  VaultInventoryItem,
  VaultScanCheckpoint,
  HotCacheEntry,
  StorageMigrationJob,
  StorageMigrationItem,
  AdminWebCredential,
  AdminWebSession,
  CanonicalTrack,
  TrackAsset,
  AlbumTrack,
  AlbumArtist,
  CanonicalTrackArtist,
  DatabaseBackup,
  EqPreset,
  UserEqPreset,
  UserEqFavorite,
  UserEqPreference,
  ListeningHistory,
];
