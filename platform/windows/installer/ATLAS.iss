; ------------------
; ATLAS インストーラー（Inno Setup 6）。
; 先に npm run build:exe で dist-exe\ATLAS.exe / ATLAS-CLI.exe を作り、
; platform\windows\build-installer.bat でコンパイルする。
; 管理者権限なしのユーザー単位インストールが既定。
; データ（DB・設定・ログ）は %LOCALAPPDATA%\ATLAS に置かれ、
; アンインストールしても消えない。
; ------------------

#ifndef MyAppVersion
#define MyAppVersion "0.1.0"
#endif
#define MyAppName "ATLAS"
#define MyAppPublisher "atlas-earth-signal"
#define MyAppExeName "ATLAS.exe"
#define MyAppCliName "ATLAS-CLI.exe"

[Setup]
AppId={{9A9FE221-66A7-47AF-965C-B4F8410556DE}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppComments=災害・インフラ情報集約（非公式。避難判断には公式発表を確認してください）
DefaultDirName={localappdata}\Programs\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
LicenseFile=..\..\..\LICENSE
OutputDir=..\..\..\dist-exe
OutputBaseFilename=ATLAS-Setup-{#MyAppVersion}
SetupIconFile=..\assets\atlas.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
VersionInfoVersion={#MyAppVersion}
VersionInfoCompany={#MyAppPublisher}
VersionInfoDescription={#MyAppName} セットアップ
VersionInfoProductName={#MyAppName}
VersionInfoProductVersion={#MyAppVersion}
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "japanese"; MessagesFile: "compiler:Languages\Japanese.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "デスクトップにアイコンを作成する"; GroupDescription: "追加タスク:"
Name: "startup"; Description: "Windows ログイン時にバックグラウンドで自動起動する"; GroupDescription: "追加タスク:"; Flags: unchecked

[Files]
Source: "..\..\..\dist-exe\{#MyAppExeName}"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\..\dist-exe\{#MyAppCliName}"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\assets\atlas.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\..\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\..\docs\windows-exe.md"; DestDir: "{app}"; DestName: "README-windows.md"; Flags: ignoreversion

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\atlas.ico"
Name: "{group}\{#MyAppName} コンソール (CLI)"; Filename: "{app}\{#MyAppCliName}"; Parameters: "--foreground"
Name: "{group}\{#MyAppName} をアンインストール"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\atlas.ico"; Tasks: desktopicon
Name: "{userstartup}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Parameters: "--background"; IconFilename: "{app}\atlas.ico"; Tasks: startup

[Registry]
; アプリ内・トレイからの自動起動登録（HKCU Run）は
; アンインストール時に一緒に外す。値が無ければ何もしない。
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "ATLAS"; Flags: uninsdeletevalue dontcreatekey

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "ATLAS を起動してコンソールを開く"; Flags: nowait postinstall skipifsilent

[Code]
// ------------------
// アンインストール前に起動中の ATLAS を止める。
// データフォルダ（%LOCALAPPDATA%\ATLAS）は残す。
// ------------------
function InitializeUninstall(): Boolean;
var
  ResultCode: Integer;
begin
  Exec(ExpandConstant('{app}\{#MyAppCliName}'), '--stop', '',
    SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Result := True;
end;

// ------------------
// アンインストール完了後、データフォルダ
// （設定・DB・ログ・配信画面プロファイル）も消すか確認する。
// 既定は残す（再インストールで引き継げる）。
// サイレント時は確認せず残す。
// ------------------
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DataDir: String;
begin
  if CurUninstallStep = usPostUninstall then
  begin
    DataDir := ExpandConstant('{localappdata}\ATLAS');
    if DirExists(DataDir) and not UninstallSilent then
    begin
      if MsgBox(
        'データフォルダ（設定・データベース・ログ）も削除しますか？' + #13#10 +
        DataDir + #13#10#13#10 +
        '「いいえ」の場合は残り、再インストール時に引き継げます。',
        mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        DelTree(DataDir, True, True, True);
    end;
  end;
end;
