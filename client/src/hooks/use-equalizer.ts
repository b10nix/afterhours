import { useCallback, useEffect, useRef, useState } from 'react';
import {
  eqApi,
  type PublicEqPresetDto,
  type UserEqFavoriteDto,
  type UserEqPresetDto,
} from '../api/eq.api';
import { audioEffects } from '../audio/audio-effects';
import { useAuthStore } from '../stores/auth.store';
import {
  EQ_BAND_FREQUENCIES,
  EQ_PRESETS,
  type AudioEffectsState,
  type EqBandConfig,
  type EqMode,
} from '../types/eq.types';

export function useEqualizer() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [state, setState] = useState<AudioEffectsState>(() => audioEffects.getState());
  const [publicPresets, setPublicPresets] = useState<PublicEqPresetDto[]>([]);
  const [userPresets, setUserPresets] = useState<UserEqPresetDto[]>([]);
  const [favorites, setFavorites] = useState<UserEqFavoriteDto[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const hydratedRef = useRef(false);

  useEffect(() => {
    const unsubscribe = audioEffects.subscribe((nextState) => {
      setState(nextState);
    });
    return unsubscribe;
  }, []);

  const refreshCatalog = useCallback(async () => {
    setCatalogLoading(true);
    try {
      const pub = await eqApi.listPublicPresets();
      setPublicPresets(pub);

      if (isAuthenticated) {
        const [myPresets, myFavs] = await Promise.all([
          eqApi.listMyPresets(),
          eqApi.listMyFavorites(),
        ]);
        setUserPresets(myPresets);
        setFavorites(myFavs);
      }
    } catch {
      // Keep local presets/state functional even if offline
    } finally {
      setCatalogLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    void refreshCatalog();
  }, [refreshCatalog]);

  useEffect(() => {
    if (!isAuthenticated || hydratedRef.current) return;
    hydratedRef.current = true;
    void (async () => {
      try {
        const pref = await eqApi.getMyPreferences();
        if (pref && Array.isArray(pref.bandsJson) && pref.bandsJson.length > 0) {
          audioEffects.applyProfile({
            eqEnabled: pref.eqEnabled,
            mode: pref.mode,
            activePresetType: pref.activePresetType ?? 'custom',
            activePresetId: pref.activePresetId ?? 'custom',
            activePresetName: pref.activeSnapshotJson?.name ?? 'Custom',
            preampDb: pref.preampDb,
            autoHeadroom: pref.autoHeadroom,
            bands: pref.bandsJson,
          });
        }
      } catch {
        // Fallback to localStorage state
      }
    })();
  }, [isAuthenticated]);

  const persistCurrentToServer = useCallback(
    async (overridePresetType?: 'public' | 'user' | 'custom', overridePresetId?: string | null) => {
      if (!isAuthenticated) return;
      const cur = audioEffects.getState();
      try {
        await eqApi.updateMyPreferences({
          eqEnabled: cur.eqEnabled,
          mode: cur.mode,
          activePresetType: overridePresetType ?? cur.activePresetType,
          activePresetId:
            overridePresetId !== undefined
              ? overridePresetId
              : cur.activePresetId === 'custom' || cur.activePresetId === 'flat'
                ? null
                : cur.activePresetId,
          preampDb: cur.preampDb,
          autoHeadroom: cur.autoHeadroom,
          bands: cur.bands,
        });
      } catch {
        // Local DSP remains responsive even if network save fails
      }
    },
    [isAuthenticated],
  );

  const setPreset = useCallback((presetId: string) => {
    audioEffects.setPreset(presetId);
  }, []);

  const selectPublicPreset = useCallback(
    async (preset: PublicEqPresetDto) => {
      audioEffects.applyProfile({
        eqEnabled: true,
        mode: preset.mode,
        activePresetType: 'public',
        activePresetId: preset.id,
        activePresetName: preset.name,
        preampDb: preset.preampDb,
        bands: preset.bandsJson,
      });
      await persistCurrentToServer('public', preset.id);
    },
    [persistCurrentToServer],
  );

  const selectUserPreset = useCallback(
    async (preset: UserEqPresetDto) => {
      audioEffects.applyProfile({
        eqEnabled: true,
        mode: preset.mode,
        activePresetType: 'user',
        activePresetId: preset.id,
        activePresetName: preset.name,
        preampDb: preset.preampDb,
        bands: preset.bandsJson,
      });
      await persistCurrentToServer('user', preset.id);
    },
    [persistCurrentToServer],
  );

  const saveAsCustomPreset = useCallback(
    async (name: string) => {
      const cur = audioEffects.getState();
      const created = await eqApi.createMyPreset({
        name,
        mode: cur.mode,
        preampDb: cur.preampDb,
        bands: cur.bands,
        sourcePublicPresetId:
          cur.activePresetType === 'public' && /^[0-9a-f-]{36}$/i.test(cur.activePresetId)
            ? cur.activePresetId
            : null,
      });
      setUserPresets((prev) => [created, ...prev]);
      audioEffects.applyProfile({
        activePresetType: 'user',
        activePresetId: created.id,
        activePresetName: created.name,
      });
      await persistCurrentToServer('user', created.id);
      return created;
    },
    [persistCurrentToServer],
  );

  const deleteCustomPreset = useCallback(async (id: string) => {
    await eqApi.deleteMyPreset(id);
    setUserPresets((prev) => prev.filter((p) => p.id !== id));
    setFavorites((prev) => prev.filter((f) => !(f.presetType === 'user' && f.presetId === id)));
  }, []);

  const toggleFavorite = useCallback(
    async (presetType: 'public' | 'user', presetId: string) => {
      const res = await eqApi.toggleFavorite(presetType, presetId);
      setFavorites((prev) => {
        if (res.favorited) {
          return [
            { id: `fav-${presetId}`, presetType, presetId, createdAt: new Date().toISOString() },
            ...prev,
          ];
        }
        return prev.filter((f) => !(f.presetType === presetType && f.presetId === presetId));
      });
      return res.favorited;
    },
    [],
  );

  const setBandGain = useCallback((index: number, gainDb: number) => {
    audioEffects.setBandGain(index, gainDb);
  }, []);

  const updateBand = useCallback((index: number, patch: Partial<EqBandConfig>) => {
    audioEffects.updateBand(index, patch);
  }, []);

  const addParametricBand = useCallback(() => {
    audioEffects.addParametricBand();
  }, []);

  const removeParametricBand = useCallback((index: number) => {
    audioEffects.removeParametricBand(index);
  }, []);

  const setMode = useCallback((mode: EqMode) => {
    audioEffects.setMode(mode);
  }, []);

  const setPreampDb = useCallback((preampDb: number) => {
    audioEffects.setPreampDb(preampDb);
  }, []);

  const setAutoHeadroom = useCallback((enabled: boolean) => {
    audioEffects.setAutoHeadroom(enabled);
  }, []);

  const setCustomGains = useCallback((gains: [number, number, number, number, number]) => {
    audioEffects.setCustomGains(gains);
  }, []);

  const setEQEnabled = useCallback((enabled: boolean) => {
    audioEffects.setEQEnabled(enabled);
  }, []);

  const setBassBoost = useCallback((enabled: boolean) => {
    audioEffects.setBassBoost(enabled);
  }, []);

  const setNormalization = useCallback((enabled: boolean) => {
    audioEffects.setNormalization(enabled);
  }, []);

  const setMono = useCallback((enabled: boolean) => {
    audioEffects.setMono(enabled);
  }, []);

  const resetToFlat = useCallback(() => {
    audioEffects.resetToFlat();
  }, []);

  const getAnalyserNode = useCallback(() => {
    return audioEffects.getAnalyser();
  }, []);

  return {
    ...state,
    frequencies: EQ_BAND_FREQUENCIES,
    presets: EQ_PRESETS,
    publicPresets,
    userPresets,
    favorites,
    catalogLoading,
    refreshCatalog,
    persistCurrentToServer,
    setPreset,
    selectPublicPreset,
    selectUserPreset,
    saveAsCustomPreset,
    deleteCustomPreset,
    toggleFavorite,
    setBandGain,
    updateBand,
    addParametricBand,
    removeParametricBand,
    setMode,
    setPreampDb,
    setAutoHeadroom,
    setCustomGains,
    setEQEnabled,
    setBassBoost,
    setNormalization,
    setMono,
    resetToFlat,
    getAnalyserNode,
  };
}
