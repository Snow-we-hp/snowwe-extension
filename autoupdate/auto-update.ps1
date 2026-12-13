# 自動更新の本体（Windows）。タスクスケジューラが1時間ごとに裏で呼ぶ。
# 拡張機能のフォルダを origin/main と同じにする（メンバーはこのフォルダを編集しない前提。update と同じ扱い）。
# 結果はログに1行残す: %LOCALAPPDATA%\snowwe\update.log
# 拡張機能のフォルダは、このファイルの1つ上（autoupdate の親）。タスクの起動コマンドを短くするため引数にしない
param([string]$ExtDir = (Split-Path -Parent $PSScriptRoot))
$env:GIT_TERMINAL_PROMPT = '0'
# Git for Windows は、消せないフォルダ（旧 project1 の scout など）があると「Should I try again? (y/n)」と聞いて止まる。
# 聞かずに「n」（消さずに続ける）にする
$env:GIT_ASK_YESNO = 'false'
$logDir = Join-Path $env:LOCALAPPDATA 'snowwe'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'update.log'
function Log($msg) { Add-Content -Encoding UTF8 -Path $log -Value ("{0} {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg) }
# 拡張機能が「自動更新が動いているか」を見られるよう、動くたびにフォルダへ時刻と結果を書き残す（autoupdate-status.json）
function Status($result, $message) {
  try {
    $o = @{ at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); result = $result; message = $message; os = 'windows' } | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText((Join-Path $ExtDir 'autoupdate-status.json'), $o, (New-Object System.Text.UTF8Encoding($false)))
  } catch {}
}
function Version { ([regex]::Match((Get-Content -Raw -Encoding UTF8 (Join-Path $ExtDir 'manifest.json')), '"version":\s*"([0-9.]+)"')).Groups[1].Value }

# 前の入れ方（schtasks /SC HOURLY）のタスクは、電池のときに動かず、スリープ中に過ぎた回も取り戻さない。
# このファイルは更新で新しくなるので、動いたついでに自分のタスクを「電池でも動く・過ぎた回はすぐ動く」に直す
# （メンバーに入れ直してもらわなくても、1回動けば以後は直る）
try {
  $task = Get-ScheduledTask -TaskName 'Snow-we 自動更新' -ErrorAction Stop
  $st = $task.Settings
  if ($st.DisallowStartIfOnBatteries -or $st.StopIfGoingOnBatteries -or -not $st.StartWhenAvailable) {
    $st.DisallowStartIfOnBatteries = $false
    $st.StopIfGoingOnBatteries = $false
    $st.StartWhenAvailable = $true
    Set-ScheduledTask -TaskName 'Snow-we 自動更新' -Settings $st -ErrorAction Stop | Out-Null
    $fixedTask = $true
  }
  # 前の入れ方は powershell を直接呼ぶので、動くたびに黒い画面が一瞬出る。
  # 画面を出さない run-hidden.vbs（wscript）を通す形に直す。ここは画面を出さずに動いた次の回から効く
  $launcher = Join-Path $ExtDir 'autoupdate\run-hidden.vbs'
  $wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
  $act = $task.Actions | Select-Object -First 1
  if ($act -and $act.Execute -match 'powershell' -and (Test-Path $launcher) -and (Test-Path $wscript)) {
    $newAction = New-ScheduledTaskAction -Execute $wscript -Argument "//B //Nologo `"$launcher`""
    Set-ScheduledTask -TaskName 'Snow-we 自動更新' -Action $newAction -ErrorAction Stop | Out-Null
    $hiddenTask = $true
  }
} catch {}

if ((Test-Path $log) -and ((Get-Content $log).Count -gt 1000)) { (Get-Content $log -Tail 500) | Set-Content -Encoding UTF8 $log }
if ($fixedTask) { Log 'OK 自動更新のタスクを、電池でも動く・過ぎた回はすぐ動く設定に直しました' }
if ($hiddenTask) { Log 'OK 自動更新のタスクを、画面を出さずに動く形に直しました' }
if (-not (Test-Path (Join-Path $ExtDir '.git'))) { Log "NG フォルダがありません: $ExtDir"; exit 0 }
$origin = git -C $ExtDir remote get-url origin 2>$null
if ($origin -notmatch '(taichi536|Snow-we-hp)/snowwe-extension') { Log "NG 取得先が違うため何もしません: $origin"; Status ng "取得先が違う"; exit 0 }
$branch = git -C $ExtDir rev-parse --abbrev-ref HEAD 2>$null
if ($branch -ne 'main') { Log "NG ブランチが main ではないため何もしません: $branch"; Status ng "ブランチが main ではない"; exit 0 }

git -C $ExtDir fetch -q origin main 2>$null
if ($LASTEXITCODE -ne 0) { Log 'NG 取得できませんでした（ネットワーク）'; Status ng 'ネットワークで取得できない'; exit 0 }
$local = git -C $ExtDir rev-parse HEAD
$remote = git -C $ExtDir rev-parse origin/main
$dirty = git -C $ExtDir status --porcelain --untracked-files=no
if ($local -eq $remote -and -not $dirty) { Log ("OK 最新です (v{0})" -f (Version)); Status ok "最新"; exit 0 }
$before = Version
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $ExtDir '.git\index.lock')
git -C $ExtDir reset -q --hard origin/main 2>$null
if ($LASTEXITCODE -eq 0) { Log ("UPDATED v{0} → v{1}" -f $before, (Version)); Status ok ("更新しました v{0} → v{1}" -f $before, (Version)) } else { Log 'NG 更新に失敗しました'; Status ng '更新に失敗' }
exit 0
