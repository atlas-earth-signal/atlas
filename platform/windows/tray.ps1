# ------------------
# ATLAS トレイ常駐（Windows）。
# ATLAS.exe がデータフォルダへ展開して起動する。単体では使わない。
# メニュー: コンソール / 設定 / データフォルダ / ログ /
# スタートアップ登録 / 終了。高深刻度イベントの通知ファイル
# （notify フォルダ）も見張ってバルーン通知を出す。
# 本体プロセスが終わったらトレイも静かに終わる。
# ------------------
param(
    [Parameter(Mandatory = $true)][int]$AtlasPid,
    [Parameter(Mandatory = $true)][int]$Port,
    [Parameter(Mandatory = $true)][string]$DataDir,
    [Parameter(Mandatory = $true)][string]$ExePath,
    [string]$IconPath = ""
)

$ErrorActionPreference = "SilentlyContinue"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$consoleUrl = "http://127.0.0.1:$Port/"
$notifyDir = Join-Path $DataDir "notify"
$logDir = Join-Path $DataDir "logs"
New-Item -ItemType Directory -Force -Path $notifyDir | Out-Null

$notifyIcon = New-Object System.Windows.Forms.NotifyIcon
if ($IconPath -and (Test-Path $IconPath)) {
    $notifyIcon.Icon = New-Object System.Drawing.Icon($IconPath)
} else {
    $notifyIcon.Icon = [System.Drawing.SystemIcons]::Information
}
$notifyIcon.Text = "ATLAS - 災害・インフラ情報"
$notifyIcon.Visible = $true

function Open-Console {
    Start-Process $consoleUrl
}

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$itemOpen = $menu.Items.Add("コンソールを開く")
$itemOpen.Add_Click({ Open-Console })

$itemDisplay = $menu.Items.Add("常時表示モードを開く")
$itemDisplay.Add_Click({ Start-Process "$consoleUrl#/display" })

$itemBroadcast = $menu.Items.Add("配信画面を開く (OBS用)")
$itemBroadcast.Add_Click({ Start-Process "$consoleUrl#/broadcast" })

$itemBroadcastWindow = $menu.Items.Add("配信画面を単体ウィンドウで開く")
$itemBroadcastWindow.Add_Click({
    $edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
    if (-not (Test-Path $edge)) {
        $edge = "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
    }
    if (Test-Path $edge) {
        Start-Process $edge -ArgumentList @(
            "--app=$consoleUrl#/broadcast",
            "--window-size=1920,1080",
            "--user-data-dir=$(Join-Path $DataDir 'broadcast-window')",
            "--no-first-run"
        )
    } else {
        Start-Process "$consoleUrl#/broadcast"
    }
})

$itemStudio = $menu.Items.Add("配信スタジオを開く（自動シーン切換え）")
$itemStudio.Add_Click({
    $edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
    if (-not (Test-Path $edge)) {
        $edge = "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
    }
    if (Test-Path $edge) {
        Start-Process $edge -ArgumentList @(
            "--app=$consoleUrl#/studio",
            "--window-size=1100,900",
            "--user-data-dir=$(Join-Path $DataDir 'broadcast-window')",
            "--no-first-run"
        )
    } else {
        Start-Process "$consoleUrl#/studio"
    }
})

$itemConfig = $menu.Items.Add("設定ファイルを開く (atlas.env)")
$itemConfig.Add_Click({
    Start-Process notepad.exe (Join-Path $DataDir "atlas.env")
})

$itemData = $menu.Items.Add("データフォルダを開く")
$itemData.Add_Click({ Start-Process explorer.exe $DataDir })

$itemLog = $menu.Items.Add("ログを開く")
$itemLog.Add_Click({
    $latest = Get-ChildItem $logDir -Filter "atlas-*.log" |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($latest) { Start-Process notepad.exe $latest.FullName }
})

[void]$menu.Items.Add("-")

$itemStartup = New-Object System.Windows.Forms.ToolStripMenuItem
$itemStartup.Text = "Windows ログイン時に自動起動"
$itemStartup.CheckOnClick = $true
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$itemStartup.Checked = $null -ne (Get-ItemProperty -Path $runKey -Name "ATLAS" -ErrorAction SilentlyContinue)
$itemStartup.Add_Click({
    if ($itemStartup.Checked) {
        Start-Process $ExePath -ArgumentList "--install-startup" -WindowStyle Hidden -Wait
    } else {
        Start-Process $ExePath -ArgumentList "--uninstall-startup" -WindowStyle Hidden -Wait
    }
})
[void]$menu.Items.Add($itemStartup)

[void]$menu.Items.Add("-")

$itemUpdate = $menu.Items.Add("アップデートを確認")
$itemUpdate.Add_Click({
    $cli = Join-Path (Split-Path $ExePath) "ATLAS-CLI.exe"
    $target = if (Test-Path $cli) { $cli } else { $ExePath }
    $out = & $target --check-update 2>&1 | Out-String
    $notifyIcon.BalloonTipTitle = "ATLAS アップデート確認"
    $notifyIcon.BalloonTipText = $out.Trim()
    $notifyIcon.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
    $notifyIcon.ShowBalloonTip(10000)
    if ($out -match "新しいバージョン") {
        $answer = [System.Windows.Forms.MessageBox]::Show(
            "$out`n今すぐ更新しますか？",
            "ATLAS アップデート",
            [System.Windows.Forms.MessageBoxButtons]::YesNo)
        if ($answer -eq [System.Windows.Forms.DialogResult]::Yes) {
            Start-Process $target -ArgumentList "--update"
        }
    }
})

$itemUninstall = $menu.Items.Add("ATLAS をアンインストール")
$itemUninstall.Add_Click({
    $unins = Join-Path (Split-Path $ExePath) "unins000.exe"
    if (Test-Path $unins) {
        Start-Process $unins
    } else {
        [System.Windows.Forms.MessageBox]::Show(
            "アンインストーラーが見つかりません（単体exe版では、exeとデータフォルダを削除してください）。",
            "ATLAS")
    }
})

$itemExit = $menu.Items.Add("ATLAS を終了")
$itemExit.Add_Click({
    # 本体側の見張りが stop.request を拾って終了処理に入る。
    Set-Content -Path (Join-Path $DataDir "stop.request") -Value (Get-Date).ToString("o")
    $notifyIcon.Visible = $false
    [System.Windows.Forms.Application]::Exit()
})

$notifyIcon.ContextMenuStrip = $menu
$notifyIcon.Add_DoubleClick({ Open-Console })

# ------------------
# 通知ファイルと本体の生存を2秒ごとに見張る。
# ------------------
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 2000
$timer.Add_Tick({
    $alive = Get-Process -Id $AtlasPid -ErrorAction SilentlyContinue
    if (-not $alive) {
        $notifyIcon.Visible = $false
        [System.Windows.Forms.Application]::Exit()
        return
    }
    foreach ($file in (Get-ChildItem $notifyDir -Filter "*.json" -ErrorAction SilentlyContinue)) {
        try {
            $payload = Get-Content $file.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
            $notifyIcon.BalloonTipTitle = [string]$payload.title
            $notifyIcon.BalloonTipText = [string]$payload.body
            $notifyIcon.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Warning
            $notifyIcon.ShowBalloonTip(10000)
        } catch {
            # 壊れた通知ファイルは黙って捨てる。
        }
        Remove-Item $file.FullName -Force -ErrorAction SilentlyContinue
    }
})
$timer.Start()

[System.Windows.Forms.Application]::Run()
$notifyIcon.Dispose()
