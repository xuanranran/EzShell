import { useSyncExternalStore } from 'react';
import { getLanguage,getAppearance,getResolvedAppearance,subscribeUi } from '../shared/ui-preferences';
export * from '../shared/ui-preferences';
export function useLocale(){return useSyncExternalStore(subscribeUi,getLanguage,()=> 'zh-CN' as const);}
export function useAppearance(){const mode=useSyncExternalStore(subscribeUi,getAppearance,()=> 'auto' as const);const resolved=useSyncExternalStore(subscribeUi,getResolvedAppearance,()=> 'dark' as const);return{mode,resolved};}
