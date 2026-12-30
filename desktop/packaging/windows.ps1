$ErrorActionPreference = "Stop"
$version = node -p 'require("./package.json").version'
$compiler = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'
if (!(Test-Path $compiler)) { $compiler = (Get-Command iscc.exe).Source }
& $compiler "/DPulseVersion=$version" desktop/packaging/windows.iss
if ($LASTEXITCODE) { throw "Installer compilation failed" }

$prefix = "release/packages/Pulse-$version-win-x64"
7z a -tzip -mx=5 "$prefix.zip" './release/Pulse-win32-x64'
if ($LASTEXITCODE) { throw "ZIP creation failed" }
7z t "$prefix.zip"
if ($LASTEXITCODE) { throw "ZIP verification failed" }

# Exercise the installer only in the ephemeral hosted runner.
if ($env:GITHUB_ACTIONS -eq 'true') {
    $dest = Join-Path $env:RUNNER_TEMP 'PulseInstallTest'
    $flags = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART')
    $setup = Start-Process (Resolve-Path "$prefix.exe").Path -ArgumentList ($flags + "/DIR=`"$dest`"") -PassThru -Wait
    if ($setup.ExitCode -or !(Test-Path "$dest\resources\app.asar") -or !(Test-Path "$dest\Pulse.exe")) {
        throw "Installation failed"
    }
    $remove = Start-Process "$dest\unins000.exe" -ArgumentList $flags -PassThru -Wait
    if ($remove.ExitCode -or (Test-Path "$dest\Pulse.exe")) { throw "Uninstall failed" }
}
