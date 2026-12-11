import { uiCatalog } from './ui-catalog';
import { extraCatalog } from './ui-catalog-extra';
import { regionalTraditionalCatalog } from './regional-traditional';
export const languages=[
  {id:'zh-CN',label:'简体中文'}, {id:'zh-TW',label:'繁體中文（台灣）'}, {id:'zh-HK',label:'繁體中文（香港）'},
  {id:'en',label:'English'}, {id:'ja',label:'日本語'}, {id:'ko',label:'한국어'}, {id:'fr',label:'Français'}, {id:'de',label:'Deutsch'}, {id:'es',label:'Español'}, {id:'ru',label:'Русский'},
] as const;
export type Language=typeof languages[number]['id'];
export type Appearance='auto'|'light'|'dark';
let language:Language='zh-CN';
export const getLanguage=()=>language;
export function normalizeLanguage(input:unknown):Language|undefined {
  const value=input==='zh-Hant'?'zh-TW':input==='yue-Hant-HK'?'zh-HK':input;
  return languages.find(item=>item.id===value)?.id;
}
export function setLanguage(next:string){const value=normalizeLanguage(next);if(value)language=value;}
const aliases:Record<string,string>={'登入':'登录','一键登入':'一键登录','令牌登入':'令牌登录','使用令牌登入':'令牌登录','GitHub 令牌登录':'令牌登录','GitHub 个人访问令牌':'个人访问令牌','GitHub App 标识':'应用标识','主机名或 IP 地址':'主机名或 IP','上次代理延迟':'代理延迟','上次 SSH 响应':'SSH 响应','SSH 请求响应时间':'SSH 响应','当前 SSH 连接路径':'实际 SSH 连接','上次 SSH 连接路径':'实际 SSH 连接','保存中…':'正在保存…','当前连接会话':'当前会话','关闭窗口':'关闭','关闭提示':'关闭','关闭编辑器':'关闭','关闭查找':'关闭','关闭传输提示':'关闭','新建连接文件夹':'新建目录','远程文件列表':'远程文件','远程目录树':'远程目录','远端目录':'远程目录','筛选本地文件':'筛选文件','筛选当前目录':'筛选文件','显示隐藏的文件和目录':'显示隐藏文件','导入已有连接':'导入连接','重新检测':'重新检查','手动覆盖同步':'手动覆盖','系统信息、进程、网络连接和路由追踪':'系统与网络','网络连接监控':'网络监控','文本编辑工具':'远程文本编辑器','终端文件管理器':'文件','终端配色预览':'终端配色','管理连接会话':'会话','查看传输任务':'传输任务','常用与历史命令':'常用命令','历史与常用命令':'常用命令','添加快捷命令':'快捷命令','编辑快捷命令':'快捷命令','删除快捷命令':'删除','删除这条连接？':'确认删除？','身份认证':'认证方式'};
const indexes:Record<string,number>={en:0,ja:1,ko:2,fr:3,de:4,es:5,ru:6};
export function t(source:string,params?:readonly unknown[]):string;
export function t<T>(source:T):T;
export function t(source:unknown,params?:readonly unknown[]):any {
  if(typeof source!=='string')return source;
  const key=source.replace(/\s+/g,' ').trim();let text=source;
  if(language!=='zh-CN'){
    const canonical=aliases[key]||key;
    const row=uiCatalog[canonical]||extraCatalog[canonical];
    if(language==='zh-TW')text=regionalTraditionalCatalog[key]?.[0]||regionalTraditionalCatalog[canonical]?.[0]||source;
    else if(language==='zh-HK')text=regionalTraditionalCatalog[key]?.[1]||regionalTraditionalCatalog[canonical]?.[1]||source;
    else if(row)text=row[indexes[language]]||row[0]||source;
  }
  return params?text.replace(/\{(\d+)\}/g,(_all,index)=>String(params[Number(index)]??'')):text;
}
