// Offline translations; English, Japanese, Korean, French, German, Spanish, Russian.
const rows = `
编辑 Termius 连接|Edit Termius connection|Termius 接続を編集|Termius 연결 편집|Modifier la connexion Termius|Termius-Verbindung bearbeiten|Editar conexión de Termius|Изменить подключение Termius
编辑 {0}|Edit {0}|{0} を編集|{0} 편집|Modifier {0}|{0} bearbeiten|Editar {0}|Изменить {0}
连接已保存并同步到 Termius。|Connection saved and synced to Termius.|接続を保存し、Termius に同期しました。|연결이 저장되고 Termius에 동기화되었습니다.|Connexion enregistrée et synchronisée avec Termius.|Verbindung gespeichert und mit Termius synchronisiert.|Conexión guardada y sincronizada con Termius.|Подключение сохранено и синхронизировано с Termius.
保存后同步到 Termius，同账号其他设备刷新后可见。|Changes sync to Termius after saving and appear on other devices after refresh.|保存後に Termius に同期され、同じアカウントの他の端末で更新すると表示されます。|저장 후 Termius에 동기화되며 같은 계정의 다른 기기에서 새로 고치면 표시됩니다.|Après enregistrement, les modifications sont synchronisées avec Termius et visibles sur les autres appareils après actualisation.|Nach dem Speichern wird mit Termius synchronisiert. Andere Geräte sehen die Änderungen nach dem Aktualisieren.|Los cambios se sincronizan con Termius al guardar y aparecen en otros dispositivos tras actualizar.|После сохранения изменения синхронизируются с Termius и появляются на других устройствах после обновления.
保留原认证|Keep existing authentication|現在の認証を維持|기존 인증 유지|Conserver l’authentification|Bisherige Authentifizierung beibehalten|Conservar autenticación|Сохранить текущую аутентификацию
保留云端已有密码和密钥，不回显密码。|Keep the existing cloud password and key without revealing the password.|クラウドの既存のパスワードと鍵を保持し、パスワードは表示しません。|클라우드의 기존 비밀번호와 키를 유지하며 비밀번호는 표시하지 않습니다.|Conserver le mot de passe et la clé existants sans afficher le mot de passe.|Bestehendes Passwort und Schlüssel beibehalten, ohne das Passwort anzuzeigen.|Conservar la contraseña y clave existentes sin mostrar la contraseña.|Сохранить пароль и ключ в облаке, не отображая пароль.
仅此连接移除已保存的密码和密钥，连接时使用本机 SSH Agent。|Remove the saved password and key only for this connection and use the local SSH Agent.|この接続のみ保存済みのパスワードと鍵を解除し、ローカルの SSH Agent を使用します。|이 연결의 저장된 비밀번호와 키만 제거하고 로컬 SSH Agent를 사용합니다.|Retirer le mot de passe et la clé de cette connexion uniquement et utiliser l’agent SSH local.|Nur für diese Verbindung gespeichertes Passwort und Schlüssel entfernen und den lokalen SSH-Agent verwenden.|Eliminar la contraseña y clave solo de esta conexión y usar el agente SSH local.|Удалить сохранённые пароль и ключ только для этого подключения и использовать локальный SSH Agent.
凭据将加密同步到 Termius 个人 Vault。|Credentials sync encrypted to your personal Termius Vault.|認証情報は暗号化して Termius の個人 Vault に同期されます。|인증 정보는 암호화되어 Termius 개인 Vault에 동기화됩니다.|Les identifiants sont synchronisés chiffrés avec votre Vault personnel Termius.|Zugangsdaten werden verschlüsselt mit Ihrem persönlichen Termius-Vault synchronisiert.|Las credenciales se sincronizan cifradas con su Vault personal de Termius.|Данные аутентификации синхронизируются в зашифрованном виде с личным Vault Termius.
连接有未保存的修改，是否放弃？|Discard unsaved connection changes?|未保存の接続設定を破棄しますか？|저장하지 않은 연결 변경 사항을 버릴까요?|Abandonner les modifications non enregistrées ?|Ungespeicherte Verbindungsänderungen verwerfen?|¿Descartar los cambios sin guardar de la conexión?|Отменить несохранённые изменения подключения?
重新读取|Reload|再読み込み|다시 읽기|Recharger|Neu laden|Volver a cargar|Перечитать
保存并同步|Save and sync|保存して同期|저장 및 동기화|Enregistrer et synchroniser|Speichern und synchronisieren|Guardar y sincronizar|Сохранить и синхронизировать
此 Termius 连接已不存在，请刷新后确认。|This Termius connection no longer exists. Refresh to check.|この Termius 接続は存在しません。更新して確認してください。|이 Termius 연결이 더 이상 존재하지 않습니다. 새로 고쳐 확인하세요.|Cette connexion Termius n’existe plus. Actualisez pour vérifier.|Diese Termius-Verbindung existiert nicht mehr. Bitte aktualisieren.|Esta conexión de Termius ya no existe. Actualice para comprobar.|Это подключение Termius больше не существует. Обновите данные для проверки.
该 Termius 连接或关联凭据已被别处修改，请重新读取后再编辑。|This Termius connection or its credentials changed elsewhere. Reload before editing.|この接続または認証情報が他の端末で変更されました。再読み込みしてください。|연결 또는 인증 정보가 다른 곳에서 변경되었습니다. 다시 읽은 후 편집하세요.|Cette connexion ou ses identifiants ont été modifiés ailleurs. Rechargez avant de modifier.|Diese Verbindung oder ihre Zugangsdaten wurden anderswo geändert. Vor dem Bearbeiten neu laden.|Esta conexión o sus credenciales cambiaron en otro lugar. Vuelva a cargar antes de editar.|Подключение или его данные аутентификации изменены на другом устройстве. Перечитайте их перед изменением.
Termius 保存结果暂无法确认，请保留修改并重新读取云端状态后核对，勿重复提交。|Cannot confirm the save result. Keep your changes and reload the cloud state to check before resubmitting.|保存結果を確認できません。変更内容を保持し、クラウドを再読み込みして確認してください。重複送信しないでください。|저장 결과를 확인할 수 없습니다. 변경 사항을 보관하고 클라우드 상태를 다시 읽어 확인한 후 제출하세요.|Impossible de confirmer l’enregistrement. Conservez vos modifications et rechargez l’état du cloud avant de renvoyer.|Speicherergebnis nicht bestätigt. Änderungen behalten und Cloud-Stand vor erneutem Senden prüfen.|No se puede confirmar el guardado. Conserve los cambios y recargue el estado de la nube antes de volver a enviar.|Не удалось подтвердить сохранение. Сохраните изменения и проверьте состояние в облаке перед повторной отправкой.
Termius 同步未确认成功，修改仍保留在编辑窗口，请重新读取云端状态后核对。|Sync is unconfirmed. Your changes remain in the editor. Reload the cloud state to check.|同期を確認できません。変更は編集画面に保持されています。クラウドを再読み込みして確認してください。|동기화 성공을 확인할 수 없습니다. 변경 사항은 편집기에 유지됩니다. 클라우드 상태를 다시 읽어 확인하세요.|Synchronisation non confirmée. Vos modifications restent dans l’éditeur. Rechargez l’état du cloud pour vérifier.|Synchronisierung nicht bestätigt. Änderungen bleiben im Editor. Cloud-Stand zur Prüfung neu laden.|Sincronización sin confirmar. Los cambios siguen en el editor. Recargue el estado de la nube para comprobar.|Синхронизация не подтверждена. Изменения остаются в редакторе. Перечитайте состояние в облаке.
Termius 返回的连接与本次修改不一致，请重新读取后核对。|The returned connection does not match your changes. Reload to check.|返された接続が変更内容と一致しません。再読み込みして確認してください。|반환된 연결이 변경 내용과 일치하지 않습니다. 다시 읽어 확인하세요.|La connexion renvoyée ne correspond pas aux modifications. Rechargez pour vérifier.|Die zurückgegebene Verbindung entspricht nicht den Änderungen. Zur Prüfung neu laden.|La conexión recibida no coincide con sus cambios. Vuelva a cargar para comprobar.|Полученное подключение не соответствует изменениям. Перечитайте для проверки.
编码|Encoding|文字コード|인코딩|Encodage|Zeichenkodierung|Codificación|Кодировка
无法无损识别文本编码，请下载后检查文件编码或内容。|Cannot identify the text encoding losslessly. Download the file to check its encoding or contents.|文字コードを無損失で判別できません。ダウンロードして文字コードや内容を確認してください。|텍스트 인코딩을 손실 없이 식별할 수 없습니다. 파일을 다운로드하여 인코딩이나 내용을 확인하세요.|Impossible d’identifier l’encodage sans perte. Téléchargez le fichier pour vérifier son encodage ou son contenu.|Die Textkodierung konnte nicht verlustfrei erkannt werden. Laden Sie die Datei herunter und prüfen Sie Kodierung oder Inhalt.|No se puede identificar la codificación sin pérdidas. Descargue el archivo para revisar su codificación o contenido.|Не удалось определить кодировку без потерь. Скачайте файл и проверьте его кодировку или содержимое.
所选编码与文件 BOM 不一致，请使用文件原编码。|The selected encoding does not match the file BOM. Use the original encoding.|選択した文字コードがファイルの BOM と一致しません。元の文字コードを使用してください。|선택한 인코딩이 파일 BOM과 일치하지 않습니다. 원래 인코딩을 사용하세요.|L’encodage sélectionné ne correspond pas au BOM. Utilisez l’encodage d’origine.|Die gewählte Kodierung stimmt nicht mit der BOM überein. Verwenden Sie die ursprüngliche Kodierung.|La codificación elegida no coincide con el BOM. Use la codificación original.|Выбранная кодировка не соответствует BOM файла. Используйте исходную кодировку.
新增字符无法用文件原编码保存。请移除不兼容字符，或下载后转换为 UTF-8；远程文件未修改。|New characters cannot be saved in the original encoding. Remove them or download and convert to UTF-8. The remote file was not changed.|追加した文字を元の文字コードで保存できません。該当文字を削除するか、ダウンロードして UTF-8 に変換してください。リモートファイルは変更されていません。|추가한 문자를 원래 인코딩으로 저장할 수 없습니다. 해당 문자를 제거하거나 다운로드 후 UTF-8로 변환하세요. 원격 파일은 변경되지 않았습니다.|Les nouveaux caractères ne peuvent pas être enregistrés dans l’encodage d’origine. Retirez-les ou téléchargez et convertissez en UTF-8. Le fichier distant est inchangé.|Neue Zeichen lassen sich nicht in der ursprünglichen Kodierung speichern. Entfernen Sie sie oder laden Sie die Datei herunter und konvertieren Sie sie in UTF-8. Die entfernte Datei wurde nicht geändert.|Los caracteres nuevos no se pueden guardar en la codificación original. Elimínelos o descargue y convierta a UTF-8. El archivo remoto no se ha modificado.|Новые символы нельзя сохранить в исходной кодировке. Удалите их или скачайте файл и преобразуйте в UTF-8. Удалённый файл не изменён.
请等待当前编辑操作完成。|Wait for the current editor operation to finish.|現在の編集操作が完了するまでお待ちください。|현재 편집 작업이 완료될 때까지 기다려 주세요.|Attendez la fin de l’opération en cours.|Warten Sie, bis der aktuelle Bearbeitungsvorgang abgeschlossen ist.|Espere a que termine la operación actual del editor.|Дождитесь завершения текущей операции редактора.
读取编码|Read encoding|読み込み時の文字コード|읽기 인코딩|Encodage de lecture|Lesekodierung|Codificación de lectura|Кодировка чтения
自动识别|Detect automatically|自動判別|자동 감지|Détection automatique|Automatisch erkennen|Detectar automáticamente|Определить автоматически
正在读取…|Reading…|読み込み中…|읽는 중…|Lecture…|Wird gelesen…|Leyendo…|Чтение…
重新打开文件|Reopen file|ファイルを開き直す|파일 다시 열기|Rouvrir le fichier|Datei erneut öffnen|Volver a abrir archivo|Открыть файл заново
放弃修改并重新打开|Discard changes and reopen|変更を破棄して開き直す|변경 사항을 버리고 다시 열기|Abandonner et rouvrir|Änderungen verwerfen und erneut öffnen|Descartar cambios y volver a abrir|Отменить изменения и открыть заново
切换读取编码会放弃未保存的修改。|Changing the read encoding discards unsaved changes.|文字コードを変更すると、未保存の変更は破棄されます。|읽기 인코딩을 변경하면 저장하지 않은 변경 사항이 삭제됩니다.|Changer l’encodage de lecture abandonne les modifications non enregistrées.|Beim Ändern der Lesekodierung gehen ungespeicherte Änderungen verloren.|Cambiar la codificación de lectura descarta los cambios sin guardar.|Изменение кодировки чтения отменит несохранённые изменения.
按编码重新打开，不转换文件；保存时保留原编码。|Reopen using this encoding without converting the file. Saves preserve the original encoding.|文字コードを指定して開き直します。ファイルは変換せず、保存時も元の文字コードを維持します。|파일을 변환하지 않고 선택한 인코딩으로 다시 엽니다. 저장 시 원래 인코딩을 유지합니다.|Rouvrir avec cet encodage sans convertir le fichier. L’encodage d’origine est conservé à l’enregistrement.|Mit dieser Kodierung erneut öffnen, ohne die Datei zu konvertieren. Beim Speichern bleibt die ursprüngliche Kodierung erhalten.|Volver a abrir con esta codificación sin convertir el archivo. Al guardar se conserva la codificación original.|Открыть заново в этой кодировке без преобразования файла. При сохранении исходная кодировка сохраняется.
登录并同步|Sign in and sync|ログインして同期|로그인 및 동기화|Se connecter et synchroniser|Anmelden und synchronisieren|Acceder y sincronizar|Войти и синхронизировать
内置配色|Built-in palettes|内蔵配色|기본 색상|Palettes intégrées|Integrierte Paletten|Paletas integradas|Встроенные палитры
本机 FinalShell|Local FinalShell|ローカル FinalShell|로컬 FinalShell|FinalShell local|Lokales FinalShell|FinalShell local|Локальный FinalShell
粘贴选中文本|Paste selection|選択テキストを貼り付け|선택 텍스트 붙여넣기|Coller la sélection|Auswahl einfügen|Pegar selección|Вставить выделенное
弹出菜单|Context menu|コンテキストメニュー|컨텍스트 메뉴|Menu contextuel|Kontextmenü|Menú contextual|Контекстное меню
石墨黑|Graphite|グラファイト|그래파이트|Graphite|Graphit|Grafito|Графит
纸白|Paper|ペーパー|페이퍼|Papier|Papier|Papel|Бумага
经典纯黑 · FinalShell 风格|Classic black · FinalShell|クラシック黒 · FinalShell|클래식 블랙 · FinalShell|Noir classique · FinalShell|Klassisches Schwarz · FinalShell|Negro clásico · FinalShell|Классический чёрный · FinalShell
午夜蓝 · Termius 风格|Midnight blue · Termius|ミッドナイトブルー · Termius|미드나이트 블루 · Termius|Bleu nuit · Termius|Mitternachtsblau · Termius|Azul medianoche · Termius|Полночный синий · Termius
连接 SSH 后显示主机指标。|Connect via SSH to view metrics.|SSH 接続後に指標を表示します。|SSH 연결 후 지표를 표시합니다.|Connectez-vous en SSH pour afficher les mesures.|Für Messwerte per SSH verbinden.|Conéctate por SSH para ver métricas.|Подключитесь по SSH для просмотра показателей.
连接 SSH 后浏览文件、传输和编辑。|Connect via SSH to browse, transfer and edit files.|SSH 接続後にファイルを操作できます。|SSH 연결 후 파일을 탐색하고 전송하세요.|Connectez-vous en SSH pour gérer les fichiers.|Für Dateizugriff per SSH verbinden.|Conéctate por SSH para gestionar archivos.|Подключитесь по SSH для работы с файлами.
暂无快速连接记录。|No recent connections.|最近の接続はありません。|최근 연결이 없습니다.|Aucune connexion récente.|Keine letzten Verbindungen.|No hay conexiones recientes.|Нет недавних подключений.
你的连接，只属于你|Your connections are yours|自分だけの接続|나만의 연결|Vos connexions vous appartiennent|Ihre Verbindungen gehören Ihnen|Tus conexiones son tuyas|Ваши подключения принадлежат вам
主机资料和已核对的指纹保存在本机。密码、私钥和终端历史不会写入连接资料。|Host details and verified fingerprints stay on this device. Connection profiles contain no passwords, private keys or terminal history.|ホスト情報と確認済み指紋を端末に保存。接続情報にパスワード、秘密鍵、端末履歴は含まれません。|호스트 정보와 확인한 지문은 기기에 저장됩니다. 연결 정보에 비밀번호, 개인 키, 터미널 기록은 포함되지 않습니다.|Les hôtes et empreintes vérifiées restent sur l’appareil. Les profils ne contiennent aucun mot de passe, clé privée ou historique.|Hostdaten und geprüfte Fingerabdrücke bleiben lokal. Profile enthalten keine Passwörter, privaten Schlüssel oder Terminalverläufe.|Los datos y huellas verificados se guardan localmente. Los perfiles no contienen contraseñas, claves privadas ni historial.|Хосты и проверенные отпечатки сохраняются локально. Профили не содержат паролей, закрытых ключей и истории терминала.
默认关闭，首次请先手动同步|Off by default; sync manually first|既定はオフ。最初に手動同期してください|기본 꺼짐. 먼저 수동 동기화하세요|Désactivée par défaut, synchronisez d’abord manuellement|Standardmäßig aus, zuerst manuell synchronisieren|Desactivada por defecto, sincroniza manualmente primero|По умолчанию выключено; сначала синхронизируйте вручную
当前为手动同步，可按需开启|Manual sync; enable automatic sync if needed|現在は手動同期です|현재 수동 동기화입니다|Synchronisation manuelle actuellement|Derzeit manuelle Synchronisierung|Sincronización manual actualmente|Сейчас включена ручная синхронизация
解锁只验证密码，不上传或下载配置。|Unlocking does not transfer configuration.|解除では設定を転送しません。|잠금 해제 시 설정을 전송하지 않습니다.|Le déverrouillage ne transfère aucune configuration.|Entsperren überträgt keine Konfiguration.|Desbloquear no transfiere configuración.|Разблокировка не передаёт конфигурацию.
仅检查仓库与授权，不上传或下载配置。|Only check repository access; no configuration transfer.|権限確認のみ。設定は転送しません。|저장소 접근만 확인하며 설정을 전송하지 않습니다.|Vérifier uniquement l’accès, sans transfert.|Nur Zugriff prüfen, keine Konfiguration übertragen.|Solo comprobar acceso, sin transferir configuración.|Только проверка доступа, без передачи конфигурации.
设置至少 12 个字符的密码，其他设备使用同一密码。|Use at least 12 characters and the same password on other devices.|12文字以上の同じパスワードを各端末で使用。|12자 이상의 동일한 비밀번호를 모든 기기에서 사용하세요.|Utilisez au moins 12 caractères et le même mot de passe sur les autres appareils.|Mindestens 12 Zeichen; auf allen Geräten dasselbe Passwort verwenden.|Usa al menos 12 caracteres y la misma contraseña en otros dispositivos.|Не менее 12 символов; один пароль на всех устройствах.
GitHub 登入无法找回此密码。|GitHub sign-in cannot recover this password.|GitHub ではこのパスワードを復元できません。|GitHub 로그인으로 이 비밀번호를 복구할 수 없습니다.|GitHub ne permet pas de récupérer ce mot de passe.|GitHub kann dieses Passwort nicht wiederherstellen.|GitHub no puede recuperar esta contraseña.|GitHub не позволяет восстановить этот пароль.
数据加密后保存在你自己的私有仓库中。|Encrypted data is stored in your private repository.|暗号化データを自分の非公開リポジトリに保存。|암호화된 데이터를 비공개 저장소에 저장합니다.|Les données chiffrées sont stockées dans votre dépôt privé.|Verschlüsselte Daten liegen in Ihrem privaten Repository.|Los datos cifrados se guardan en tu repositorio privado.|Зашифрованные данные хранятся в вашем приватном репозитории.
同名项目已存在时会停止操作。|Stops if an item with the same name exists.|同名の項目がある場合は停止します。|같은 이름이 있으면 작업을 중지합니다.|L’opération s’arrête si le nom existe déjà.|Abbruch, wenn der Name bereits existiert.|Se detiene si el nombre ya existe.|Операция останавливается, если имя уже существует.
仅删除空文件夹，非空目录会停止操作。|Only empty folders can be deleted.|空のフォルダーのみ削除できます。|빈 폴더만 삭제할 수 있습니다.|Seuls les dossiers vides peuvent être supprimés.|Nur leere Ordner können gelöscht werden.|Solo se eliminan carpetas vacías.|Удаляются только пустые папки.
关闭后将丢弃本次修改。|Closing will discard your changes.|閉じると変更は破棄されます。|닫으면 변경 사항이 삭제됩니다.|La fermeture abandonnera les modifications.|Beim Schließen werden Änderungen verworfen.|Al cerrar se descartarán los cambios.|При закрытии изменения будут потеряны.
该操作无法从应用内撤销。|This cannot be undone in the app.|アプリ内では取り消せません。|앱에서 되돌릴 수 없습니다.|Cette action est irréversible dans l’application.|In der App nicht rückgängig zu machen.|No se puede deshacer en la aplicación.|Это действие нельзя отменить в приложении.
快速连接|Quick connect|クイック接続|빠른 연결|Connexion rapide|Schnellverbindung|Conexión rápida|Быстрое подключение
连接管理器|Connection manager|接続マネージャー|연결 관리자|Gestionnaire de connexions|Verbindungsverwaltung|Gestor de conexiones|Менеджер подключений
连接管理|Connections|接続管理|연결 관리|Connexions|Verbindungen|Conexiones|Подключения
新建连接|New connection|新規接続|새 연결|Nouvelle connexion|Neue Verbindung|Nueva conexión|Новое подключение
编辑连接|Edit connection|接続を編集|연결 편집|Modifier la connexion|Verbindung bearbeiten|Editar conexión|Изменить подключение
删除连接|Delete connection|接続を削除|연결 삭제|Supprimer la connexion|Verbindung löschen|Eliminar conexión|Удалить подключение
连接名称|Connection name|接続名|연결 이름|Nom de connexion|Verbindungsname|Nombre de conexión|Имя подключения
连接分组|Connection group|接続グループ|연결 그룹|Groupe de connexions|Verbindungsgruppe|Grupo de conexiones|Группа подключений
工作空间|Workspace|ワークスペース|작업 공간|Espace de travail|Arbeitsbereich|Espacio de trabajo|Рабочее пространство
主机名或 IP|Hostname or IP|ホスト名または IP|호스트 이름 또는 IP|Hôte ou IP|Hostname oder IP|Servidor o IP|Имя хоста или IP
会话|Sessions|セッション|세션|Sessions|Sitzungen|Sesiones|Сеансы
当前会话|Current session|現在のセッション|현재 세션|Session actuelle|Aktuelle Sitzung|Sesión actual|Текущий сеанс
关闭会话|Close session|セッションを閉じる|세션 닫기|Fermer la session|Sitzung schließen|Cerrar sesión|Закрыть сеанс
新增会话|New session|新規セッション|새 세션|Nouvelle session|Neue Sitzung|Nueva sesión|Новый сеанс
暂无会话|No sessions|セッションなし|세션 없음|Aucune session|Keine Sitzungen|Sin sesiones|Нет сеансов
最多 8 个会话|Up to 8 sessions|最大8セッション|최대 8개 세션|8 sessions maximum|Bis zu 8 Sitzungen|Hasta 8 sesiones|До 8 сеансов
同时连接|Concurrent sessions|同時接続|동시 연결|Connexions simultanées|Gleichzeitige Verbindungen|Conexiones simultáneas|Одновременные подключения
返回会话|Back to session|セッションに戻る|세션으로 돌아가기|Retour à la session|Zurück zur Sitzung|Volver a la sesión|Вернуться к сеансу
默认文件夹|Default folder|既定のフォルダー|기본 폴더|Dossier par défaut|Standardordner|Carpeta predeterminada|Папка по умолчанию
连接属性|Connection properties|接続のプロパティ|연결 속성|Propriétés de connexion|Verbindungseigenschaften|Propiedades de conexión|Свойства подключения
主机监控|Host monitoring|ホスト監視|호스트 모니터링|Surveillance des hôtes|Hostüberwachung|Supervisión del servidor|Мониторинг хоста
主机详情|Host details|ホストの詳細|호스트 세부 정보|Détails de l’hôte|Hostdetails|Detalles del servidor|Сведения о хосте
系统|System|システム|시스템|Système|System|Sistema|Система
磁盘|Disks|ディスク|디스크|Disques|Datenträger|Discos|Диски
负载|Load|負荷|부하|Charge|Last|Carga|Нагрузка
运行|Uptime|稼働時間|가동 시간|Durée de fonctionnement|Betriebszeit|Tiempo activo|Время работы
交换|Swap|スワップ|스왑|Mémoire d’échange|Auslagerung|Intercambio|Подкачка
内存与交换|Memory & swap|メモリとスワップ|메모리 및 스왑|Mémoire et échange|Speicher und Auslagerung|Memoria e intercambio|Память и подкачка
可用 / 总量|Available / total|利用可能 / 合計|사용 가능 / 전체|Disponible / total|Verfügbar / gesamt|Disponible / total|Доступно / всего
文件系统|File system|ファイルシステム|파일 시스템|Système de fichiers|Dateisystem|Sistema de archivos|Файловая система
网络接口|Network interface|ネットワークインターフェース|네트워크 인터페이스|Interface réseau|Netzwerkschnittstelle|Interfaz de red|Сетевой интерфейс
网络监控|Network monitor|ネットワーク監視|네트워크 모니터|Surveillance réseau|Netzwerküberwachung|Monitor de red|Мониторинг сети
路由追踪|Traceroute|経路追跡|경로 추적|Traçage de route|Routenverfolgung|Trazado de ruta|Трассировка маршрута
路由视图|Route view|経路ビュー|경로 보기|Vue du routage|Routenansicht|Vista de rutas|Просмотр маршрутов
路由目标|Route target|追跡先|추적 대상|Cible du traçage|Routenziel|Destino de ruta|Цель трассировки
直连探测|Direct probe|直接測定|직접 탐색|Sondage direct|Direkte Prüfung|Sondeo directo|Прямая проверка
实际 SSH 连接|Actual SSH connection|実際の SSH 接続|실제 SSH 연결|Connexion SSH réelle|Tatsächliche SSH-Verbindung|Conexión SSH real|Фактическое SSH-подключение
代理延迟|Proxy latency|プロキシ遅延|프록시 지연|Latence du proxy|Proxy-Latenz|Latencia del proxy|Задержка прокси
SSH 响应|SSH response|SSH 応答|SSH 응답|Réponse SSH|SSH-Antwort|Respuesta SSH|Отклик SSH
进程管理|Process manager|プロセス管理|프로세스 관리|Gestion des processus|Prozessverwaltung|Gestor de procesos|Управление процессами
进程列表|Process list|プロセス一覧|프로세스 목록|Liste des processus|Prozessliste|Lista de procesos|Список процессов
进程详情|Process details|プロセスの詳細|프로세스 세부 정보|Détails du processus|Prozessdetails|Detalles del proceso|Сведения о процессе
终止进程|Terminate process|プロセスを終了|프로세스 종료|Terminer le processus|Prozess beenden|Terminar proceso|Завершить процесс
终止|Terminate|終了|종료|Terminer|Beenden|Terminar|Завершить
用户|User|ユーザー|사용자|Utilisateur|Benutzer|Usuario|Пользователь
上级目录|Parent directory|親ディレクトリ|상위 디렉터리|Dossier parent|Übergeordneter Ordner|Carpeta superior|Родительская папка
使用此目录|Use this directory|このディレクトリを使用|이 디렉터리 사용|Utiliser ce dossier|Diesen Ordner verwenden|Usar esta carpeta|Использовать эту папку
目录为空。|This directory is empty.|ディレクトリは空です。|디렉터리가 비어 있습니다.|Ce dossier est vide.|Dieser Ordner ist leer.|Esta carpeta está vacía.|Папка пуста.
新建目录|New directory|新規ディレクトリ|새 디렉터리|Nouveau dossier|Neuer Ordner|Nueva carpeta|Новая папка
文件夹名称|Folder name|フォルダー名|폴더 이름|Nom du dossier|Ordnername|Nombre de carpeta|Имя папки
新名称|New name|新しい名前|새 이름|Nouveau nom|Neuer Name|Nombre nuevo|Новое имя
删除文件|Delete file|ファイルを削除|파일 삭제|Supprimer le fichier|Datei löschen|Eliminar archivo|Удалить файл
删除空文件夹|Delete empty folder|空のフォルダーを削除|빈 폴더 삭제|Supprimer le dossier vide|Leeren Ordner löschen|Eliminar carpeta vacía|Удалить пустую папку
确认删除？|Confirm deletion?|削除しますか？|삭제하시겠습니까?|Confirmer la suppression ?|Löschen bestätigen?|¿Confirmar eliminación?|Подтвердить удаление?
显示隐藏文件|Show hidden files|隠しファイルを表示|숨김 파일 표시|Afficher les fichiers cachés|Versteckte Dateien anzeigen|Mostrar archivos ocultos|Показать скрытые файлы
跟随终端目录|Follow terminal directory|端末のディレクトリに追従|터미널 디렉터리 따라가기|Suivre le dossier du terminal|Terminalordner folgen|Seguir carpeta del terminal|Следовать папке терминала
远程文件|Remote files|リモートファイル|원격 파일|Fichiers distants|Entfernte Dateien|Archivos remotos|Удалённые файлы
本地|Local|ローカル|로컬|Local|Lokal|Local|Локально
本地目录|Local directory|ローカルディレクトリ|로컬 디렉터리|Dossier local|Lokaler Ordner|Carpeta local|Локальная папка
远程目录|Remote directory|リモートディレクトリ|원격 디렉터리|Dossier distant|Entfernter Ordner|Carpeta remota|Удалённая папка
下载到本机|Download to device|端末にダウンロード|기기로 다운로드|Télécharger sur l’appareil|Auf Gerät herunterladen|Descargar al dispositivo|Скачать на устройство
下载选中项|Download selected|選択項目をダウンロード|선택 항목 다운로드|Télécharger la sélection|Auswahl herunterladen|Descargar selección|Скачать выбранное
上传文件|Upload file|ファイルをアップロード|파일 업로드|Envoyer un fichier|Datei hochladen|Subir archivo|Отправить файл
传输任务|Transfers|転送タスク|전송 작업|Transferts|Übertragungen|Transferencias|Передачи
传输记录|Transfer history|転送履歴|전송 기록|Historique des transferts|Übertragungsverlauf|Historial de transferencias|История передач
取消传输|Cancel transfer|転送をキャンセル|전송 취소|Annuler le transfert|Übertragung abbrechen|Cancelar transferencia|Отменить передачу
暂无传输任务|No transfers|転送タスクなし|전송 작업 없음|Aucun transfert|Keine Übertragungen|Sin transferencias|Нет передач
清除已结束|Clear finished|完了済みを消去|완료된 항목 지우기|Effacer les transferts terminés|Abgeschlossene entfernen|Borrar finalizadas|Очистить завершённые
失败|Failed|失敗|실패|Échec|Fehlgeschlagen|Fallido|Ошибка
已完成|Completed|完了|완료됨|Terminé|Abgeschlossen|Completado|Завершено
正在传输…|Transferring…|転送中…|전송 중…|Transfert…|Übertragung…|Transfiriendo…|Передача…
正在上传…|Uploading…|アップロード中…|업로드 중…|Envoi…|Hochladen…|Subiendo…|Отправка…
预览文本|Preview text|テキストをプレビュー|텍스트 미리 보기|Aperçu du texte|Textvorschau|Vista previa del texto|Предпросмотр текста
远程文本编辑器|Remote text editor|リモートテキストエディター|원격 텍스트 편집기|Éditeur de texte distant|Entfernter Texteditor|Editor de texto remoto|Удалённый текстовый редактор
外部编辑器|External editor|外部エディター|외부 편집기|Éditeur externe|Externer Editor|Editor externo|Внешний редактор
保存到远端|Save to server|サーバーに保存|서버에 저장|Enregistrer sur le serveur|Auf Server speichern|Guardar en servidor|Сохранить на сервере
写回远端|Write back to server|サーバーに書き戻す|서버에 다시 쓰기|Réécrire sur le serveur|Auf Server zurückschreiben|Escribir en servidor|Записать на сервер
未保存|Unsaved|未保存|저장 안 됨|Non enregistré|Ungespeichert|Sin guardar|Не сохранено
有未保存的修改|Unsaved changes|未保存の変更|저장하지 않은 변경 사항|Modifications non enregistrées|Ungespeicherte Änderungen|Cambios sin guardar|Есть несохранённые изменения
丢弃并关闭|Discard and close|破棄して閉じる|버리고 닫기|Abandonner et fermer|Verwerfen und schließen|Descartar y cerrar|Не сохранять и закрыть
正在保存…|Saving…|保存中…|저장 중…|Enregistrement…|Speichern…|Guardando…|Сохранение…
新建标签页|New tab|新しいタブ|새 탭|Nouvel onglet|Neuer Tab|Nueva pestaña|Новая вкладка
本地终端|Local terminal|ローカル端末|로컬 터미널|Terminal local|Lokales Terminal|Terminal local|Локальный терминал
远程终端 Shell|Remote shell|リモートシェル|원격 셸|Shell distant|Entfernte Shell|Shell remoto|Удалённая оболочка
服务器默认|Server default|サーバーの既定|서버 기본값|Par défaut du serveur|Serverstandard|Predeterminado del servidor|По умолчанию на сервере
终端工具|Terminal tools|端末ツール|터미널 도구|Outils du terminal|Terminalwerkzeuge|Herramientas del terminal|Инструменты терминала
终端快捷键|Terminal shortcuts|端末ショートカット|터미널 단축키|Raccourcis du terminal|Terminal-Tastenkürzel|Atajos del terminal|Сочетания клавиш терминала
终端全屏|Fullscreen terminal|全画面端末|전체 화면 터미널|Terminal plein écran|Terminal im Vollbild|Terminal a pantalla completa|Полноэкранный терминал
退出全屏|Exit fullscreen|全画面を終了|전체 화면 종료|Quitter le plein écran|Vollbild verlassen|Salir de pantalla completa|Выйти из полноэкранного режима
清空终端显示|Clear terminal|端末画面を消去|터미널 지우기|Effacer le terminal|Terminal leeren|Limpiar terminal|Очистить терминал
粘贴到终端|Paste into terminal|端末に貼り付け|터미널에 붙여넣기|Coller dans le terminal|In Terminal einfügen|Pegar en terminal|Вставить в терминал
快捷命令|Snippets|スニペット|명령 스니펫|Extraits de commandes|Befehlsvorlagen|Fragmentos de comandos|Шаблоны команд
常用命令|Saved commands|保存したコマンド|저장된 명령|Commandes enregistrées|Gespeicherte Befehle|Comandos guardados|Сохранённые команды
执行命令|Run command|コマンドを実行|명령 실행|Exécuter la commande|Befehl ausführen|Ejecutar comando|Выполнить команду
执行历史|Command history|実行履歴|명령 기록|Historique des commandes|Befehlsverlauf|Historial de comandos|История команд
发送后清空|Clear after sending|送信後に消去|전송 후 지우기|Effacer après envoi|Nach Senden leeren|Borrar tras enviar|Очищать после отправки
发送后返回终端|Return to terminal after sending|送信後に端末へ戻る|전송 후 터미널로 돌아가기|Revenir au terminal après envoi|Nach Senden zum Terminal|Volver al terminal tras enviar|Вернуться в терминал после отправки
外观与终端|Appearance & terminal|外観と端末|모양 및 터미널|Apparence et terminal|Darstellung und Terminal|Apariencia y terminal|Оформление и терминал
新建|New|新規|새로 만들기|Nouveau|Neu|Nuevo|Создать
无|None|なし|없음|Aucun|Keine|Ninguno|Нет
可选|Optional|任意|선택 사항|Facultatif|Optional|Opcional|Необязательно
确认|Confirm|確認|확인|Confirmer|Bestätigen|Confirmar|Подтвердить
修改|Edit|編集|수정|Modifier|Bearbeiten|Modificar|Изменить
全选|Select all|すべて選択|모두 선택|Tout sélectionner|Alles auswählen|Seleccionar todo|Выбрать всё
放弃|Discard|破棄|버리기|Abandonner|Verwerfen|Descartar|Не сохранять
展开|Expand|展開|펼치기|Développer|Erweitern|Expandir|Развернуть
折叠|Collapse|折りたたむ|접기|Réduire|Einklappen|Contraer|Свернуть
恢复默认|Restore defaults|既定値に戻す|기본값 복원|Valeurs par défaut|Standard wiederherstellen|Restaurar valores|Восстановить по умолчанию
筛选|Filter|絞り込み|필터|Filtrer|Filtern|Filtrar|Фильтр
筛选文件|Filter files|ファイルを絞り込み|파일 필터|Filtrer les fichiers|Dateien filtern|Filtrar archivos|Фильтр файлов
筛选进程|Filter processes|プロセスを絞り込み|프로세스 필터|Filtrer les processus|Prozesse filtern|Filtrar procesos|Фильтр процессов
筛选当前内容|Filter contents|内容を絞り込み|내용 필터|Filtrer le contenu|Inhalt filtern|Filtrar contenido|Фильтр содержимого
没有匹配|No matches|一致なし|일치 항목 없음|Aucun résultat|Keine Treffer|Sin coincidencias|Нет совпадений
这里还是空的|Nothing here yet|まだ項目がありません|아직 비어 있습니다|Rien pour le moment|Noch keine Einträge|Todavía no hay nada|Пока пусто
恢复|Restore|復元|복원|Restaurer|Wiederherstellen|Restaurar|Восстановить
刷新目录|Refresh directory|ディレクトリを更新|디렉터리 새로고침|Actualiser le dossier|Ordner aktualisieren|Actualizar carpeta|Обновить папку
显示密码|Show password|パスワードを表示|비밀번호 표시|Afficher le mot de passe|Passwort anzeigen|Mostrar contraseña|Показать пароль
隐藏密码|Hide password|パスワードを隠す|비밀번호 숨기기|Masquer le mot de passe|Passwort ausblenden|Ocultar contraseña|Скрыть пароль
显示值|Show value|値を表示|값 표시|Afficher la valeur|Wert anzeigen|Mostrar valor|Показать значение
隐藏值|Hide value|値を隠す|값 숨기기|Masquer la valeur|Wert ausblenden|Ocultar valor|Скрыть значение
高级设置|Advanced settings|詳細設定|고급 설정|Paramètres avancés|Erweiterte Einstellungen|Ajustes avanzados|Дополнительные настройки
身份认证|Authentication|認証|인증|Authentification|Authentifizierung|Autenticación|Аутентификация
密码登录|Password authentication|パスワード認証|비밀번호 인증|Authentification par mot de passe|Passwortanmeldung|Autenticación con contraseña|Вход по паролю
私钥登录|Private key authentication|秘密鍵認証|개인 키 인증|Authentification par clé privée|Anmeldung mit privatem Schlüssel|Autenticación con clave privada|Вход по закрытому ключу
密钥名称|Key name|鍵の名前|키 이름|Nom de la clé|Schlüsselname|Nombre de clave|Имя ключа
导入密钥|Import key|鍵をインポート|키 가져오기|Importer une clé|Schlüssel importieren|Importar clave|Импорт ключа
生成密钥|Generate key|鍵を生成|키 생성|Générer une clé|Schlüssel erzeugen|Generar clave|Создать ключ
复制公钥|Copy public key|公開鍵をコピー|공개 키 복사|Copier la clé publique|Öffentlichen Schlüssel kopieren|Copiar clave pública|Копировать открытый ключ
本地端口|Local port|ローカルポート|로컬 포트|Port local|Lokaler Port|Puerto local|Локальный порт
目标主机|Target host|接続先ホスト|대상 호스트|Hôte cible|Zielhost|Servidor destino|Целевой хост
目标端口|Target port|接続先ポート|대상 포트|Port cible|Zielport|Puerto destino|Целевой порт
转发|Forwarding|転送|포워딩|Redirection|Weiterleitung|Reenvío|Перенаправление
添加转发|Add forwarding|転送を追加|포워딩 추가|Ajouter une redirection|Weiterleitung hinzufügen|Añadir reenvío|Добавить перенаправление
移除转发|Remove forwarding|転送を削除|포워딩 제거|Supprimer la redirection|Weiterleitung entfernen|Eliminar reenvío|Удалить перенаправление
自动分配|Automatic|自動割り当て|자동 할당|Automatique|Automatisch|Automático|Автоматически
协议|Protocol|プロトコル|프로토콜|Protocole|Protokoll|Protocolo|Протокол
跳板|Jump host|踏み台|점프 호스트|Hôte de rebond|Sprunghost|Servidor de salto|Промежуточный хост
添加代理|Add proxy|プロキシを追加|프록시 추가|Ajouter un proxy|Proxy hinzufügen|Añadir proxy|Добавить прокси
编辑代理|Edit proxy|プロキシを編集|프록시 편집|Modifier le proxy|Proxy bearbeiten|Editar proxy|Изменить прокси
保存代理|Save proxy|プロキシを保存|프록시 저장|Enregistrer le proxy|Proxy speichern|Guardar proxy|Сохранить прокси
移除代理|Remove proxy|プロキシを削除|프록시 제거|Supprimer le proxy|Proxy entfernen|Eliminar proxy|Удалить прокси
认证用户名|Authentication username|認証ユーザー名|인증 사용자 이름|Utilisateur d’authentification|Anmeldename|Usuario de autenticación|Имя для аутентификации
认证密码|Authentication password|認証パスワード|인증 비밀번호|Mot de passe d’authentification|Anmeldepasswort|Contraseña de autenticación|Пароль аутентификации
GitHub 总同步|GitHub sync|GitHub 同期|GitHub 동기화|Synchronisation GitHub|GitHub-Synchronisierung|Sincronización GitHub|Синхронизация GitHub
GitHub 私密同步|GitHub private sync|GitHub プライベート同期|GitHub 비공개 동기화|Synchronisation privée GitHub|Private GitHub-Synchronisierung|Sincronización privada de GitHub|Приватная синхронизация GitHub
GitHub 账号|GitHub account|GitHub アカウント|GitHub 계정|Compte GitHub|GitHub-Konto|Cuenta GitHub|Аккаунт GitHub
一键创建令牌|Create token|トークンを作成|토큰 생성|Créer un jeton|Token erstellen|Crear token|Создать токен
个人访问令牌|Personal access token|個人アクセストークン|개인 액세스 토큰|Jeton d’accès personnel|Persönliches Zugriffstoken|Token de acceso personal|Личный токен доступа
账号同步|Account sync|アカウント同期|계정 동기화|Synchronisation des comptes|Kontosynchronisierung|Sincronización de cuentas|Синхронизация аккаунтов
账号密码|Account password|アカウントのパスワード|계정 비밀번호|Mot de passe du compte|Kontopasswort|Contraseña de la cuenta|Пароль аккаунта
管理与同步|Manage & sync|管理と同期|관리 및 동기화|Gérer et synchroniser|Verwalten und synchronisieren|Gestionar y sincronizar|Управление и синхронизация
保险库已解锁|Vault unlocked|保管庫のロック解除済み|보관함 잠금 해제됨|Coffre déverrouillé|Tresor entsperrt|Bóveda desbloqueada|Хранилище разблокировано
保险库已锁定|Vault locked|保管庫ロック中|보관함 잠김|Coffre verrouillé|Tresor gesperrt|Bóveda bloqueada|Хранилище заблокировано
锁定保险库|Lock vault|保管庫をロック|보관함 잠금|Verrouiller le coffre|Tresor sperren|Bloquear bóveda|Заблокировать хранилище
确认同步密码|Confirm sync password|同期パスワードを確認|동기화 비밀번호 확인|Confirmer le mot de passe de synchronisation|Synchronisierungspasswort bestätigen|Confirmar contraseña de sincronización|Повторите пароль синхронизации
确认密码|Confirm password|パスワードを確認|비밀번호 확인|Confirmer le mot de passe|Passwort bestätigen|Confirmar contraseña|Подтвердите пароль
手动覆盖|Manual replacement|手動で置換|수동 덮어쓰기|Remplacement manuel|Manuelles Ersetzen|Reemplazo manual|Ручная замена
同步冲突|Sync conflicts|同期の競合|동기화 충돌|Conflits de synchronisation|Synchronisierungskonflikte|Conflictos de sincronización|Конфликты синхронизации
查看私有仓库|View private repository|非公開リポジトリを表示|비공개 저장소 보기|Voir le dépôt privé|Privates Repository anzeigen|Ver repositorio privado|Открыть приватный репозиторий
查看本机备份|View local backups|ローカルバックアップを表示|로컬 백업 보기|Voir les sauvegardes locales|Lokale Sicherungen anzeigen|Ver copias locales|Показать локальные резервные копии
打开备份|Open backup|バックアップを開く|백업 열기|Ouvrir la sauvegarde|Sicherung öffnen|Abrir copia de seguridad|Открыть резервную копию
重新检查|Check again|再確認|다시 확인|Vérifier à nouveau|Erneut prüfen|Comprobar de nuevo|Проверить снова
管理令牌|Manage tokens|トークンを管理|토큰 관리|Gérer les jetons|Token verwalten|Gestionar tokens|Управление токенами
专用 GitHub 应用配置|GitHub App configuration|GitHub App 設定|GitHub 앱 설정|Configuration de l’application GitHub|GitHub-App-Konfiguration|Configuración de GitHub App|Настройка приложения GitHub
应用标识|App identifier|アプリ識別子|앱 식별자|Identifiant d’application|App-Kennung|Identificador de aplicación|Идентификатор приложения
保存应用配置|Save app configuration|アプリ設定を保存|앱 설정 저장|Enregistrer la configuration|App-Konfiguration speichern|Guardar configuración|Сохранить настройки приложения
创建私有仓库|Create private repository|非公開リポジトリを作成|비공개 저장소 생성|Créer un dépôt privé|Privates Repository erstellen|Crear repositorio privado|Создать приватный репозиторий
退出登入|Sign out|ログアウト|로그아웃|Se déconnecter|Abmelden|Cerrar sesión|Выйти
已登入|Signed in|ログイン済み|로그인됨|Connecté|Angemeldet|Sesión iniciada|Выполнен вход
未登入|Signed out|未ログイン|로그아웃됨|Déconnecté|Abgemeldet|Sin sesión|Вход не выполнен
正在同步…|Syncing…|同期中…|동기화 중…|Synchronisation…|Synchronisierung…|Sincronizando…|Синхронизация…
正在读取…|Loading…|読み込み中…|불러오는 중…|Chargement…|Laden…|Cargando…|Загрузка…
正在导入…|Importing…|インポート中…|가져오는 중…|Importation…|Importieren…|Importando…|Импорт…
导入连接|Import connections|接続をインポート|연결 가져오기|Importer des connexions|Verbindungen importieren|Importar conexiones|Импорт подключений
导入文件|Import file|ファイルをインポート|파일 가져오기|Importer un fichier|Datei importieren|Importar archivo|Импорт файла
导入本机 FinalShell|Import local FinalShell|ローカル FinalShell をインポート|로컬 FinalShell 가져오기|Importer FinalShell local|Lokales FinalShell importieren|Importar FinalShell local|Импорт локального FinalShell
应用更新|App updates|アプリの更新|앱 업데이트|Mises à jour|App-Updates|Actualizaciones|Обновления приложения
有新版本|Update available|更新があります|업데이트 가능|Mise à jour disponible|Update verfügbar|Actualización disponible|Доступно обновление
更新日志|Release notes|更新履歴|업데이트 내역|Notes de version|Versionshinweise|Notas de versión|История изменений
完整更新日志|Full release notes|更新履歴の全文|전체 업데이트 내역|Notes de version complètes|Vollständige Versionshinweise|Notas completas de versión|Полная история изменений
更新内容|What’s new|更新内容|새로운 기능|Nouveautés|Neuigkeiten|Novedades|Что нового
立即更新|Update now|今すぐ更新|지금 업데이트|Mettre à jour|Jetzt aktualisieren|Actualizar ahora|Обновить сейчас
稍后|Later|後で|나중에|Plus tard|Später|Más tarde|Позже
跳过此版本|Skip this version|このバージョンをスキップ|이 버전 건너뛰기|Ignorer cette version|Diese Version überspringen|Omitir esta versión|Пропустить версию
正在检查更新…|Checking for updates…|更新を確認中…|업데이트 확인 중…|Recherche de mises à jour…|Updates werden gesucht…|Buscando actualizaciones…|Проверка обновлений…
速度测试|Speed test|速度テスト|속도 테스트|Test de vitesse|Geschwindigkeitstest|Prueba de velocidad|Тест скорости
开始测速|Start speed test|測定開始|속도 측정 시작|Démarrer le test|Test starten|Iniciar prueba|Начать тест
重新测速|Test again|再測定|다시 측정|Tester à nouveau|Erneut testen|Probar de nuevo|Повторить тест
开始追踪|Start trace|追跡開始|추적 시작|Lancer le traçage|Verfolgung starten|Iniciar trazado|Начать трассировку
测速中…|Testing speed…|速度測定中…|속도 측정 중…|Test en cours…|Geschwindigkeitstest…|Midiendo velocidad…|Проверка скорости…
确认服务器身份|Verify server identity|サーバーの身元を確認|서버 신원 확인|Vérifier l’identité du serveur|Serveridentität prüfen|Verificar identidad del servidor|Проверить подлинность сервера
主机指纹发生变化|Host key has changed|ホスト鍵が変更されました|호스트 키가 변경되었습니다|L’empreinte de l’hôte a changé|Hostschlüssel wurde geändert|La huella del servidor ha cambiado|Ключ хоста изменился
信任并连接|Trust and connect|信頼して接続|신뢰하고 연결|Faire confiance et connecter|Vertrauen und verbinden|Confiar y conectar|Доверять и подключиться
已信任的主机|Trusted hosts|信頼済みホスト|신뢰할 수 있는 호스트|Hôtes de confiance|Vertrauenswürdige Hosts|Servidores de confianza|Доверенные хосты
原指纹|Previous fingerprint|以前の指紋|이전 지문|Empreinte précédente|Vorheriger Fingerabdruck|Huella anterior|Предыдущий отпечаток
`;
export const extraCatalog:Record<string,readonly string[]> = Object.fromEntries(rows.trim().split('\n').map(line=>{const [key,...values]=line.split('|');return[key,values];}));
