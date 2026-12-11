import { traditionalCatalog } from './ui-traditional'

// Apply regional terminology only to catalog text, never to user content,
// file paths, commands, hostnames, or other untranslated values.
const commonTerms: readonly (readonly [string, string])[] = [
  ['應用程序', '應用程式'], ['操作系統', '作業系統'], ['文件夾', '資料夾'], ['文件', '檔案'],
  ['服務器', '伺服器'], ['設置', '設定'], ['保存', '儲存'], ['默認', '預設'], ['加載', '載入'],
  ['刷新', '重新整理'], ['鼠標', '滑鼠'], ['粘貼', '貼上'], ['拷貝', '複製'], ['窗口', '視窗'],
  ['界面', '介面'], ['內存', '記憶體'], ['緩存', '快取'], ['線程', '執行緒'], ['進程', '處理程序'],
  ['信息', '資訊'], ['數據', '資料'], ['密鑰', '金鑰'], ['設備', '裝置'], ['支持', '支援'],
  ['創建', '建立'], ['登錄', '登入'], ['本地', '本機'], ['連接', '連線'], ['端口', '連接埠'],
  ['文本', '文字'], ['工作臺', '工作台'], ['檢測', '偵測'], ['口令', '密碼'], ['新建', '新增'],
]
const taiwanTerms: readonly (readonly [string, string])[] = [
  ['用戶名', '使用者名稱'], ['用戶', '使用者'], ['賬戶', '帳戶'], ['賬號', '帳號'], ['網絡', '網路'], ['局域網', '區域網路'],
  ['軟件', '軟體'], ['硬件', '硬體'], ['互聯網', '網際網路'], ['裏', '裡'],
]
const hongKongTerms: readonly (readonly [string, string])[] = [
  ['使用者名稱', '用戶名稱'], ['用戶名', '用戶名稱'], ['使用者', '用戶'], ['賬戶', '帳戶'], ['賬號', '帳戶'], ['帳號', '帳戶'], ['網路', '網絡'], ['局域網', '區域網絡'],
  ['軟體', '軟件'], ['硬體', '硬件'], ['網際網路', '互聯網'], ['裡', '裏'],
]
function replaceTerms(text: string, terms: readonly (readonly [string, string])[]) {
  for (const [from, to] of terms) text = from === '連接' ? text.replace(/連接(?!埠)/g, to) : text.replaceAll(from, to)
  return text
}

export const regionalTraditionalCatalog: Record<string, readonly [string, string]> = Object.fromEntries(
  Object.entries(traditionalCatalog).map(([source, [taiwan]]) => {
    // The former Hong Kong column mixed Cantonese and simplified characters.
    // Use the written traditional entry as the base for both regional variants.
    return [source, [replaceTerms(replaceTerms(taiwan, commonTerms), taiwanTerms),
      replaceTerms(replaceTerms(taiwan, commonTerms), hongKongTerms)]]
  }),
)

Object.assign(regionalTraditionalCatalog, {
  '服务器': ['伺服器', '伺服器'],
  '网络': ['網路', '網絡'],
  '用户': ['使用者', '用戶'],
})
