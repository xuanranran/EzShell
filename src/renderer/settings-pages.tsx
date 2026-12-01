import { type ReactNode } from 'react'
import { Palette,SquareTerminal,MousePointer2,ShieldCheck,Archive,Sun,Moon,Monitor } from 'lucide-react'
import { t,languages,setLanguage,setAppearance,useAppearance,useLocale,type Appearance,type Language } from './ui-preferences'

export type SettingsSection='appearance'|'terminal'|'interaction'|'connections'|'maintenance'
const sections=[{id:'appearance',label:'外观与语言',icon:Palette},{id:'terminal',label:'终端',icon:SquareTerminal},{id:'interaction',label:'交互操作',icon:MousePointer2},{id:'connections',label:'连接与安全',icon:ShieldCheck},{id:'maintenance',label:'维护与备份',icon:Archive}] as const
export function SettingsPages({page,setPage,terminal,interaction,connections,maintenance}:{page:SettingsSection;setPage:(page:SettingsSection)=>void;terminal:ReactNode;interaction:ReactNode;connections:ReactNode;maintenance:ReactNode}){
  const language=useLocale(),{mode}=useAppearance()
  return <div className="workbench-settings-body">
    <nav className="settings-categories" aria-label={t('工作台设置')} role="tablist" aria-orientation="vertical" onKeyDown={event=>{const direction=event.key==='ArrowDown'||event.key==='ArrowRight'?1:event.key==='ArrowUp'||event.key==='ArrowLeft'?-1:0;if(direction||event.key==='Home'||event.key==='End'){event.preventDefault();const index=event.key==='Home'?0:event.key==='End'?sections.length-1:(sections.findIndex(s=>s.id===page)+direction+sections.length)%sections.length;setPage(sections[index].id);document.getElementById('settings-tab-'+sections[index].id)?.focus();}}}>{sections.map(item=><button key={item.id} role="tab" tabIndex={page===item.id?0:-1} aria-selected={page===item.id} aria-controls={'settings-'+item.id} id={'settings-tab-'+item.id} className={page===item.id?'selected':''} onClick={()=>setPage(item.id)}><item.icon size={17}/><span>{t(item.label)}</span></button>)}</nav>
    <section className="settings-panel" role="tabpanel" id={'settings-'+page} aria-labelledby={'settings-tab-'+page}>
      {page==='appearance'?<><h3>{t('界面外观')}</h3><div className="appearance-options" role="group" aria-label={t('界面外观')}>{([{value:'auto',label:'自动',icon:Monitor},{value:'light',label:'浅色',icon:Sun},{value:'dark',label:'深色',icon:Moon}] as const).map(item=><button key={item.value} className={mode===item.value?'selected':''} aria-pressed={mode===item.value} onClick={()=>setAppearance(item.value as Appearance)}><item.icon size={21}/><strong>{t(item.label)}</strong></button>)}</div><p className="settings-description">{t('自动模式会跟随系统外观切换。')}</p><label className="settings-language">{t('语言')}<select value={language} onChange={e=>setLanguage(e.target.value as Language)}>{languages.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></label><p className="settings-description">{t('更改后立即生效，无需重启。')}</p></>:page==='terminal'?terminal:page==='interaction'?interaction:page==='connections'?connections:maintenance}
    </section>
  </div>
}
