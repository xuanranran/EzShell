import { normalizeLanguage,getLanguage,setLanguage as setCoreLanguage,type Language,type Appearance } from './i18n';
export * from './i18n';
const browser=typeof window!=='undefined';
const read=(key:string)=>{try{return browser?localStorage.getItem(key):null;}catch{return null;}};
setCoreLanguage(normalizeLanguage(read('ui-language'))??'zh-CN');
let appearance:Appearance=['auto','light','dark'].includes(read('ui-appearance')||'')?read('ui-appearance') as Appearance:'auto';
const media=browser?window.matchMedia('(prefers-color-scheme: dark)'):undefined;
const listeners=new Set<()=>void>();
export const subscribeUi=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
export const getAppearance=()=>appearance;
export const getResolvedAppearance=():'dark'|'light'=>appearance==='auto'?(media?.matches?'dark':'light'):appearance;
function publish(){if(browser){document.documentElement.lang=getLanguage();document.documentElement.dataset.uiTheme=getResolvedAppearance();document.documentElement.style.colorScheme=getResolvedAppearance();}for(const listener of listeners)listener();}
export function setLanguage(next:Language){const value=normalizeLanguage(next);if(!value)return;setCoreLanguage(value);try{if(browser)localStorage.setItem('ui-language',value);}catch{}publish();}
export function setAppearance(next:Appearance){if(!['auto','light','dark'].includes(next))return;appearance=next;try{if(browser)localStorage.setItem('ui-appearance',next);}catch{}publish();}
if(browser){media?.addEventListener('change',publish);window.addEventListener('storage',e=>{if(e.key==='ui-language'||e.key==='ui-appearance'){setCoreLanguage(normalizeLanguage(read('ui-language'))??'zh-CN');appearance=['auto','light','dark'].includes(read('ui-appearance')||'')?read('ui-appearance') as Appearance:'auto';publish();}});publish();}
