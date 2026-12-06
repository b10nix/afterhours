import { createBrowserRouter, Navigate } from 'react-router-dom';
import { RootLayout } from './components/layout/RootLayout';
import { DiscoverPage } from './pages/DiscoverPage';
import { LibraryPage } from './pages/LibraryPage';
import { SearchPage } from './pages/SearchPage';
import { RoomsListPage } from './pages/RoomsListPage';
import { RoomPage } from './pages/RoomPage';
import { JoinJamPage } from './pages/JoinJamPage';
import { PlaylistPage } from './pages/PlaylistPage';
import { ProfilePage } from './pages/ProfilePage';
import { SettingsPage } from './pages/SettingsPage';
import { ArtistPage } from './pages/ArtistPage';
import { AlbumPage } from './pages/AlbumPage';
import { VaultImportPage } from './pages/VaultImportPage';
import { AdminPage } from './pages/AdminPage';
import { AdminLoginPage } from './pages/AdminLoginPage';
import { AdminGuard } from './components/admin/AdminGuard';

/**
 * Authoritative Application Router
 * Invite-only Private Jam & Personal Playback
 */

export const router = createBrowserRouter([
  {
    path: '/',
    element: <RootLayout />,
    children: [
      {
        index: true,
        element: <DiscoverPage />,
      },
      {
        path: 'discover',
        element: <DiscoverPage />,
      },
      {
        path: 'library',
        element: <LibraryPage />,
      },
      {
        path: 'search',
        element: <SearchPage />,
      },
      {
        path: 'artists/:id',
        element: <ArtistPage />,
      },
      {
        path: 'artist/:id',
        element: <ArtistPage />,
      },
      {
        path: 'albums/:id',
        element: <AlbumPage />,
      },
      {
        path: 'album/:id',
        element: <AlbumPage />,
      },
      {
        path: 'admin/login',
        element: <AdminLoginPage />,
      },
      {
        path: 'admin',
        element: (
          <AdminGuard>
            <AdminPage />
          </AdminGuard>
        ),
      },
      {
        path: 'admin/vault',
        element: (
          <AdminGuard>
            <VaultImportPage />
          </AdminGuard>
        ),
      },
      {
        path: 'jam',
        element: <RoomsListPage />,
      },
      {
        path: 'jam/:id',
        element: <RoomPage />,
      },
      {
        path: 'twin',
        element: <RoomsListPage />,
      },
      {
        path: 'twin/:id',
        element: <RoomPage />,
      },
      {
        path: 'join/:inviteCode',
        element: <JoinJamPage />,
      },
      {
        path: 'rooms',
        element: <Navigate to="/jam" replace />,
      },
      {
        path: 'rooms/:id',
        element: <RoomPage />,
      },
      {
        path: 'playlist/:id',
        element: <PlaylistPage />,
      },
      {
        path: 'profile',
        element: <ProfilePage />,
      },
      {
        path: 'settings',
        element: <SettingsPage />,
      },
      {
        path: '*',
        element: <Navigate to="/discover" replace />,
      },
    ],
  },
]);
