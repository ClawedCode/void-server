# Void Server - Update Script for Windows
#
# A thin wrapper around the safe updater (scripts/update.js), which the in-app Update button uses too.
#   Git checkout: preflight (clean tree, branch, remote, no major or breaking release), fast-forward
#   only, install when package files changed, migrations, client build, PM2 restart, health check.
#   Local changes are never stashed: the update refuses a dirty working tree.
#   Release archive (no .git): downloads the latest release, runs the same version checks on it,
#   copies it over (keeping data\ and .env), then runs the install/migrate/build/restart/health steps.
# Docker containers are no longer taken down: they are only updated (docker compose up -d) when
# docker-compose.yml changed, and the output says so.
#
# Arguments are passed to scripts/update.js; run .\update.ps1 --help to list them.
# Exit codes: 0 updated or up to date, 1 failed, 2 bad arguments, 3 refused (nothing changed).

$ErrorActionPreference = "Stop"

$RepoUrl = "https://github.com/ClawedCode/void-server"

function Write-Header {
    param([string]$Message)
    Write-Host ""
    Write-Host "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" -ForegroundColor Blue
    Write-Host "  $Message" -ForegroundColor Blue
    Write-Host "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" -ForegroundColor Blue
    Write-Host ""
}

function Write-Step {
    param([string]$Message)
    Write-Host "▶ " -ForegroundColor Green -NoNewline
    Write-Host $Message
}

function Write-Success {
    param([string]$Message)
    Write-Host "✔ " -ForegroundColor Green -NoNewline
    Write-Host $Message
}

function Write-Warn {
    param([string]$Message)
    Write-Host "⚠ " -ForegroundColor Yellow -NoNewline
    Write-Host $Message
}

function Write-ErrorMsg {
    param([string]$Message)
    Write-Host "✖ " -ForegroundColor Red -NoNewline
    Write-Host $Message
}

function Exit-WithReport {
    param([int]$Code)
    switch ($Code) {
        0 { Write-Header "Update Complete" }
        2 { }
        3 { Write-Warn "Update refused; nothing was changed. See the message above." }
        default { Write-ErrorMsg "Update failed. See the message above and data\update\update.log." }
    }
    exit $Code
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ScriptDir

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-ErrorMsg "Node.js is required (https://nodejs.org/)"
    exit 1
}

Write-Header "Void Server Update"

if (Test-Path ".git") {
    node scripts/update.js @args
    Exit-WithReport $LASTEXITCODE
}

# Release archive install (no .git): fetch the latest release, check it, copy it in.
Write-Step "Detected archive installation (no .git directory)"
Write-Step "Looking up the latest release..."

try {
    $releaseInfo = Invoke-RestMethod -Uri "https://api.github.com/repos/ClawedCode/void-server/releases/latest"
    $latestTag = $releaseInfo.tag_name
} catch {
    Write-ErrorMsg "Could not fetch the latest release version"
    exit 1
}
Write-Success "Latest version: $latestTag"

$tempDir = New-Item -ItemType Directory -Path ([System.IO.Path]::GetTempPath()) -Name "void-update-$(Get-Random)"
try {
    $zipUrl = "$RepoUrl/archive/refs/tags/$latestTag.zip"
    $zipPath = Join-Path $tempDir "release.zip"

    Write-Step "Downloading $zipUrl..."
    Invoke-WebRequest -Uri $zipUrl -OutFile $zipPath
    Expand-Archive -Path $zipPath -DestinationPath $tempDir -Force

    $extractedDir = Get-ChildItem -Path $tempDir -Directory | Where-Object { $_.Name -like "void-server-*" } | Select-Object -First 1
    if (-not $extractedDir) {
        Write-ErrorMsg "Could not find the extracted release directory"
        exit 1
    }

    # Same version checks as a git update: majors and breaking releases need a manual update.
    node scripts/update.js --check-archive $extractedDir.FullName
    if ($LASTEXITCODE -ne 0) { Exit-WithReport $LASTEXITCODE }

    $fromVersion = node -p "require('./package.json').version"
    $composeFlag = @()
    $newCompose = Join-Path $extractedDir.FullName "docker-compose.yml"
    if ((Get-FileHash "docker-compose.yml").Hash -ne (Get-FileHash $newCompose).Hash) {
        $composeFlag = @("--compose-changed")
    }

    Write-Step "Copying the release over this install (data\ and .env are kept)..."
    Get-ChildItem -Path $extractedDir.FullName -Force | ForEach-Object {
        if ($_.Name -ne "data" -and $_.Name -ne ".env") {
            Copy-Item -Path $_.FullName -Destination $ScriptDir -Recurse -Force
        }
    }
    Write-Success "Files updated to $latestTag"
} finally {
    Remove-Item -Recurse -Force $tempDir -ErrorAction SilentlyContinue
}

node scripts/update.js --from-archive --from-version $fromVersion @composeFlag @args
Exit-WithReport $LASTEXITCODE
