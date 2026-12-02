import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface FavoritesState {
  favoriteIds: string[];
  isFavorite: (id?: string | null) => boolean;
  toggleFavorite: (id?: string | null) => boolean;
}

export const useFavoritesStore = create<FavoritesState>()(
  persist(
    (set, get) => ({
      favoriteIds: [],
      isFavorite: (id) => {
        if (!id) return false;
        return get().favoriteIds.includes(id);
      },
      toggleFavorite: (id) => {
        if (!id) return false;
        const exists = get().favoriteIds.includes(id);
        const next = exists
          ? get().favoriteIds.filter((item) => item !== id)
          : [...get().favoriteIds, id];
        set({ favoriteIds: next });
        return !exists;
      },
    }),
    {
      name: 'afterhours-favorites',
    },
  ),
);
