import 'reflect-metadata';
import { getMetadataArgsStorage } from 'typeorm';
import {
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
  AlbumTrack,
  AlbumArtist,
  CanonicalTrackArtist,
  ListeningHistory,
} from './index';
import { InitialFoundationSchema1700000000000 } from '../migrations/1700000000000-InitialFoundationSchema';
import { AddAuthSessionsAndWsTickets1700000000001 } from '../migrations/1700000000001-AddAuthSessionsAndWsTickets';
import { CreatePersonalPlayback1700000000004 } from '../migrations/1700000000004-CreatePersonalPlayback';
import { AlbumArtistCatalogSystem1700000000019 } from '../migrations/1700000000019-AlbumArtistCatalogSystem';
import { TwinSecurityInviteLengthAndApprovals1700000000023 } from '../migrations/1700000000023-TwinSecurityInviteLengthAndApprovals';
import { PlaylistImportIdempotency1700000000024 } from '../migrations/1700000000024-PlaylistImportIdempotency';
import { CreateListeningHistory1700000000025 } from '../migrations/1700000000025-CreateListeningHistory';

describe('TypeORM Domain Entities & Metadata', () => {
  const metadata = getMetadataArgsStorage();

  const registeredEntities = [
    { target: User, tableName: 'users' },
    { target: AuthIdentity, tableName: 'auth_identities' },
    { target: Profile, tableName: 'profiles' },
    { target: Artist, tableName: 'artists' },
    { target: Album, tableName: 'albums' },
    { target: Genre, tableName: 'genres' },
    { target: Track, tableName: 'tracks' },
    { target: TrackSource, tableName: 'track_sources' },
    { target: MediaAsset, tableName: 'media_assets' },
    { target: Room, tableName: 'rooms' },
    { target: RoomMember, tableName: 'room_members' },
    { target: RoomPlayback, tableName: 'room_playbacks' },
    { target: RoomQueueItem, tableName: 'room_queue_items' },
    { target: Playlist, tableName: 'playlists' },
    { target: PlaylistItem, tableName: 'playlist_items' },
    { target: TrackLyrics, tableName: 'track_lyrics' },
    { target: SystemSetting, tableName: 'system_settings' },
    { target: SystemSettingRevision, tableName: 'system_setting_revisions' },
    { target: BackgroundJob, tableName: 'background_jobs' },
    { target: AuditLog, tableName: 'audit_logs' },
    { target: UserSession, tableName: 'user_sessions' },
    { target: WsTicket, tableName: 'ws_tickets' },
    { target: PersonalPlayback, tableName: 'personal_playbacks' },
  ];

  it('should have all domain entities registered', () => {
    expect(registeredEntities).toHaveLength(23);

    const tables = metadata.tables;
    for (const { target, tableName } of registeredEntities) {
      const tableMeta = tables.find((t) => t.target === target);
      expect(tableMeta).toBeDefined();
      expect(tableMeta?.name).toBe(tableName);
    }
  });

  it('should use UUID primary keys across domain entities', () => {
    const generatedColumns = metadata.generations;

    // Entities with auto-generated UUID primary key 'id'
    const entitiesWithGeneratedUuid = registeredEntities.filter(
      (e) => e.target !== RoomPlayback && e.target !== PersonalPlayback,
    );
    for (const { target } of entitiesWithGeneratedUuid) {
      const pkMeta = generatedColumns.find((g) => g.target === target && g.propertyName === 'id');
      expect(pkMeta).toBeDefined();
      expect(pkMeta?.strategy).toBe('uuid');
    }

    // RoomPlayback uses 1:1 primary column 'roomId' (UUID FK to rooms.id)
    const columns = metadata.columns;
    const roomPlaybackPk = columns.find(
      (c) => c.target === RoomPlayback && c.propertyName === 'roomId' && c.options.primary === true,
    );
    expect(roomPlaybackPk).toBeDefined();
    expect(roomPlaybackPk?.options.type).toBe('uuid');

    // PersonalPlayback uses 1:1 primary column 'userId' (UUID FK to users.id)
    const personalPlaybackPk = columns.find(
      (c) => c.target === PersonalPlayback && c.propertyName === 'userId' && c.options.primary === true,
    );
    expect(personalPlaybackPk).toBeDefined();
    expect(personalPlaybackPk?.options.type).toBe('uuid');
  });

  it('should configure relationships between User, AuthIdentity, and Profile correctly', () => {
    const relations = metadata.relations;

    // User has authIdentities and profile
    const userIdentitiesRelation = relations.find(
      (r) => r.target === User && r.propertyName === 'authIdentities',
    );
    expect(userIdentitiesRelation).toBeDefined();
    expect(userIdentitiesRelation?.relationType).toBe('one-to-many');

    const userProfileRelation = relations.find(
      (r) => r.target === User && r.propertyName === 'profile',
    );
    expect(userProfileRelation).toBeDefined();
    expect(userProfileRelation?.relationType).toBe('one-to-one');

    // AuthIdentity belongs to User
    const identityUserRelation = relations.find(
      (r) => r.target === AuthIdentity && r.propertyName === 'user',
    );
    expect(identityUserRelation).toBeDefined();
    expect(identityUserRelation?.relationType).toBe('many-to-one');
  });

  it('should configure Room with immutable owner and mutable host relationships', () => {
    const relations = metadata.relations;

    const roomOwnerRelation = relations.find(
      (r) => r.target === Room && r.propertyName === 'owner',
    );
    expect(roomOwnerRelation).toBeDefined();
    expect(roomOwnerRelation?.relationType).toBe('many-to-one');

    const roomHostRelation = relations.find(
      (r) => r.target === Room && r.propertyName === 'host',
    );
    expect(roomHostRelation).toBeDefined();
    expect(roomHostRelation?.relationType).toBe('many-to-one');
  });

  it('should verify migrations exist with up and down methods', () => {
    const migration1 = new InitialFoundationSchema1700000000000();
    expect(migration1.name).toBe('InitialFoundationSchema1700000000000');
    expect(typeof migration1.up).toBe('function');
    expect(typeof migration1.down).toBe('function');

    const migration2 = new AddAuthSessionsAndWsTickets1700000000001();
    expect(migration2.name).toBe('AddAuthSessionsAndWsTickets1700000000001');
    expect(typeof migration2.up).toBe('function');
    expect(typeof migration2.down).toBe('function');

    const migration4 = new CreatePersonalPlayback1700000000004();
    expect(migration4.name).toBe('CreatePersonalPlayback1700000000004');
    expect(typeof migration4.up).toBe('function');
    expect(typeof migration4.down).toBe('function');

    const migration19 = new AlbumArtistCatalogSystem1700000000019();
    expect(migration19.name).toBe('AlbumArtistCatalogSystem1700000000019');
    expect(typeof migration19.up).toBe('function');
    expect(typeof migration19.down).toBe('function');

    const migration23 = new TwinSecurityInviteLengthAndApprovals1700000000023();
    expect(migration23.name).toBe('TwinSecurityInviteLengthAndApprovals1700000000023');
    expect(typeof migration23.up).toBe('function');
    expect(typeof migration23.down).toBe('function');

    const migration24 = new PlaylistImportIdempotency1700000000024();
    expect(migration24.name).toBe('PlaylistImportIdempotency1700000000024');
    expect(typeof migration24.up).toBe('function');
    expect(typeof migration24.down).toBe('function');

    const migration25 = new CreateListeningHistory1700000000025();
    expect(migration25.name).toBe('CreateListeningHistory1700000000025');
    expect(typeof migration25.up).toBe('function');
    expect(typeof migration25.down).toBe('function');

    const tables = metadata.tables.map((t) => ({ target: t.target, name: t.name }));
    expect(tables).toContainEqual({ target: RoomJoinRequest, name: 'room_join_requests' });
    expect(tables).toContainEqual({ target: ListeningHistory, name: 'listening_history' });
  });

  it('registers M8.1 AlbumTrack, AlbumArtist, and CanonicalTrackArtist with DB uniqueness constraints', () => {
    const tables = metadata.tables.map((t) => ({ target: t.target, name: t.name }));
    expect(tables).toContainEqual({ target: AlbumTrack, name: 'album_tracks' });
    expect(tables).toContainEqual({ target: AlbumArtist, name: 'album_artists' });
    expect(tables).toContainEqual({ target: CanonicalTrackArtist, name: 'canonical_track_artists' });

    const uniques = metadata.uniques.map((u) => u.name);
    expect(uniques).toContain('UQ_artists_provider_artist');
    expect(uniques).toContain('UQ_albums_provider_album');
    expect(uniques).toContain('UQ_album_tracks_album_disc_pos');
    expect(uniques).toContain('UQ_album_artists_album_artist_role');
    expect(uniques).toContain('UQ_canonical_track_artists_track_artist_role');
  });
});
