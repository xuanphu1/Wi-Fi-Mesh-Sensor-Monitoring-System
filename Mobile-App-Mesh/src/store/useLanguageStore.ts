import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

export type AppLang = 'vi' | 'en';

const LANG_KEY = 'msms_app_lang_v1';

interface LanguageState {
  lang: AppLang;
  loaded: boolean;
  setLang: (lang: AppLang) => void;
  toggleLang: () => void;
  loadLang: () => Promise<void>;
}

export const useLanguageStore = create<LanguageState>((set, get) => ({
  lang: 'vi',
  loaded: false,

  setLang: (lang) => {
    set({ lang });
    SecureStore.setItemAsync(LANG_KEY, lang).catch(() => {});
  },

  toggleLang: () => {
    const next: AppLang = get().lang === 'vi' ? 'en' : 'vi';
    get().setLang(next);
  },

  loadLang: async () => {
    try {
      const saved = await SecureStore.getItemAsync(LANG_KEY);
      if (saved === 'vi' || saved === 'en') {
        set({ lang: saved, loaded: true });
        return;
      }
    } catch {
      // ignore storage errors on web/emulator
    }
    set({ loaded: true });
  },
}));

export function useTr() {
  const lang = useLanguageStore((s) => s.lang);
  const setLang = useLanguageStore((s) => s.setLang);
  const toggleLang = useLanguageStore((s) => s.toggleLang);
  const tr = (en: string, vi: string) => (lang === 'vi' ? vi : en);
  return { lang, setLang, toggleLang, tr };
}
