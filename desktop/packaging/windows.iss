[Setup]
AppId=com.pulse.market
AppName=Pulse
AppVersion={#PulseVersion}
AppPublisher=ChartBench
AppPublisherURL=https://github.com/kadbbs/ChartBench
DefaultDirName={localappdata}\Programs\Pulse
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\..\release\packages
OutputBaseFilename=Pulse-{#PulseVersion}-win-x64
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\Pulse.exe
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; Flags: unchecked

[Files]
Source: "..\..\release\Pulse-win32-x64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\Pulse"; Filename: "{app}\Pulse.exe"
Name: "{userdesktop}\Pulse"; Filename: "{app}\Pulse.exe"; Tasks: desktopicon
