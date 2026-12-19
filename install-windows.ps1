# Reonucleus — One-click Windows Installer & Portable Builder
# Installs missing build prerequisites (Rust, Node.js, VS C++ Build Tools) via winget,
# compiles the standalone portable reonucleus.exe, and adds a Start Menu shortcut.
$ErrorActionPreference = "Stop"

Write-Host "==> Checking prerequisites..." -ForegroundColor Cyan

function Ensure-WingetPackage($Cmd, $WingetId, $ExtraArgs = @()) {
    if (-not (Get-Command $Cmd -ErrorAction SilentlyContinue)) {
        Write-Host "Installing $WingetId via winget..." -ForegroundColor Yellow
        winget install --id $WingetId --exact --silent --accept-package-agreements --accept-source-agreements @ExtraArgs
    } else {
        Write-Host "  [ok] $Cmd found" -ForegroundColor Green
    }
}

Ensure-WingetPackage "rustc" "Rustlang.Rustup"
Ensure-WingetPackage "node" "OpenJS.NodeJS.LTS"

# Ensure MSVC linker (cl.exe) is installed
$vsWhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$hasMsvc = (Test-Path $vsWhere) -and (& $vsWhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath)
if (-not $hasMsvc) {
    Write-Host "Installing Visual Studio C++ Build Tools..." -ForegroundColor Yellow
    winget install --id Microsoft.VisualStudio.2022.BuildTools --exact --accept-package-agreements --accept-source-agreements `
        --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
} else {
    Write-Host "  [ok] MSVC Build Tools found" -ForegroundColor Green
}

# Refresh PATH for current session
$env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "User") + ";$env:USERPROFILE\.cargo\bin"

$RepoDir = $PSScriptRoot
Write-Host "==> Building Reonucleus frontend..." -ForegroundColor Cyan
Push-Location $RepoDir
if (Test-Path (Join-Path $RepoDir "package-lock.json")) {
    npm ci
} else {
    npm install
}
npm run build

Write-Host "==> Compiling portable Rust binary (release)..." -ForegroundColor Cyan
Push-Location (Join-Path $RepoDir "src-tauri")
cargo build --release
Pop-Location
Pop-Location

$InstallDir = Join-Path $env:LOCALAPPDATA "Reonucleus"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$ExePath = Join-Path $InstallDir "reonucleus.exe"
Copy-Item (Join-Path $RepoDir "src-tauri\target\release\warp-term.exe") $ExePath -Force

# Add to user PATH if not present
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath -notlike "*$InstallDir*") {
    [Environment]::SetEnvironmentVariable("Path", "$userPath;$InstallDir", "User")
}

# Create Start Menu shortcut
$ShortcutPath = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Reonucleus.lnk"
$Wsh = New-Object -ComObject WScript.Shell
$Sc = $Wsh.CreateShortcut($ShortcutPath)
$Sc.TargetPath = $ExePath
$Sc.Description = "Reonucleus — Fast Rust + Tauri smart terminal"
$Sc.Save()

Write-Host ""
Write-Host "Done! Installed portable binary to: $ExePath" -ForegroundColor Green
Write-Host "Launch from Start Menu ('Reonucleus') or run 'reonucleus' in a new terminal." -ForegroundColor Green
