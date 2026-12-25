# Backbencher (bb) installer — https://backbencher.cc/install.ps1
# Run in PowerShell: irm https://backbencher.cc/install.ps1 | iex
#
# Two install channels, in this order:
#   1. npm — `npm install -g @backbencher/brain`. PRIMARY path: the package is
#      published for every release, so the binary and the package always agree.
#   2. GitHub release binary — only when npm is unavailable, or when the caller
#      asks for it with BB_INSTALL_CHANNEL=release. The asset must exist for
#      this architecture AND be covered by the release checksums.txt; an
#      unverified binary is never installed silently.
#
# Pinning: set VERSION to install that exact release. Unset = current release.
# Force a channel with BB_INSTALL_CHANNEL=npm|release. Set BB_ALLOW_UNVERIFIED=1
# only if you deliberately accept a binary the release did not checksum.
# Every failure names the exact URL or command that was tried.

$ErrorActionPreference = "Stop"

$VersionPinned = [bool]$env:VERSION
$Version = if ($env:VERSION) { $env:VERSION } else { "" }
$Repo = "backbencher-hq/backbencher-brain"
$NpmPackage = "@backbencher/brain"
$Channel = if ($env:BB_INSTALL_CHANNEL) { $env:BB_INSTALL_CHANNEL } else { "auto" }
$InstallDir = "$HOME\.local\bin"
$TempDir = [System.IO.Path]::GetTempPath()
$OS = "windows"

function Fail($Message, [string[]]$Hints) {
    Write-Host ""
    Write-Host "install.ps1: $Message" -ForegroundColor Red
    foreach ($Hint in $Hints) { Write-Host "  $Hint" -ForegroundColor Yellow }
    throw $Message
}

# Detect architecture
$ProcArch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
if ($ProcArch -eq "AMD64") {
    $ArchName = "x64"
} elseif ($ProcArch -eq "ARM64") {
    $ArchName = "arm64"
} else {
    Fail "unsupported architecture: $ProcArch" @(
        "Prebuilt binaries cover x64 and ARM64.",
        "Install from npm instead: npm install -g $NpmPackage"
    )
}

$BinaryName = "bb-$OS-$ArchName.exe"

Write-Host "Installing Backbencher (bb) for $OS-$ArchName..." -ForegroundColor Cyan

# Find an npm that this PowerShell session can actually run.
#
# WHY THIS EXISTS (measured 2026-12-24): a Windows user with npm working in cmd
# ran `irm ... | iex` in PowerShell, got "npm is not on PATH; using a GitHub
# release binary instead", and was then told there is no prebuilt windows-x64
# binary — a failure that should never be reached, because npm IS installed.
# Node installers (nvm-windows, fnm, Volta, Scoop, the MSI) do not always put
# npm on the PATH PowerShell inherits, and a cmd session and a PowerShell
# session can disagree. So: look where npm is, not only on PATH.
function Find-Npm {
    if ($env:BB_NPM) {
        if (Test-Path $env:BB_NPM) { return $env:BB_NPM }
        Fail "BB_NPM='$env:BB_NPM' was set but does not exist" @(
            "Unset BB_NPM, or set it to the full path of npm.cmd"
        )
    }
    $cmd = Get-Command npm -ErrorAction SilentlyContinue | Where-Object { $_.CommandType -eq "Application" } | Select-Object -First 1
    if ($cmd) { return $cmd.Source }
    $candidates = @()
    if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles "nodejs\npm.cmd") }
    if (${env:ProgramFiles(x86)}) { $candidates += (Join-Path ${env:ProgramFiles(x86)} "nodejs\npm.cmd") }
    if ($env:APPDATA) { $candidates += (Join-Path $env:APPDATA "npm\npm.cmd") }
    if ($env:APPDATA) { $candidates += (Join-Path $env:APPDATA "nvm\npm.cmd") }
    if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA "Programs\nodejs\npm.cmd") }
    if ($env:NVM_HOME) { $candidates += (Join-Path $env:NVM_HOME "npm.cmd") }
    if ($env:NVM_SYMLINK) { $candidates += (Join-Path $env:NVM_SYMLINK "npm.cmd") }
    if ($env:USERPROFILE) {
        $candidates += (Join-Path $env:USERPROFILE "scoop\shims\npm.cmd")
        $candidates += (Join-Path $env:USERPROFILE ".volta\bin\npm.cmd")
    }
    foreach ($c in $candidates) {
        if ($c -and (Test-Path $c)) { return $c }
    }
    try {
        $where = & where.exe npm 2>$null
        if ($LASTEXITCODE -eq 0 -and $where) { return ($where | Select-Object -First 1).Trim() }
    } catch { }
    return $null
}

# Does this tag actually publish the standalone binary for this OS/arch?
# Checked BEFORE claiming "falling back to a release binary": no release has
# ever shipped one, and on Windows the old message sent a user to a 404 with a
# red stack trace when the real answer was "npm is required".
function Test-ReleaseHasBinary {
    try {
        $Api = if ($VersionPinned) {
            "https://api.github.com/repos/$Repo/releases/tags/v$Version"
        } else {
            "https://api.github.com/repos/$Repo/releases/latest"
        }
        $Release = Invoke-RestMethod -Uri $Api -UseBasicParsing
        return [bool]($Release.assets | Where-Object { $_.name -eq $BinaryName })
    } catch { return $false }
}

function Install-ViaNpm([string]$Npm = "npm") {
    $Spec = if ($VersionPinned) { "$NpmPackage@$Version" } else { "$NpmPackage@latest" }
    Write-Host "Installing $Spec with npm..." -ForegroundColor Cyan
    & $Npm install -g $Spec 2>&1 | Out-Host
    return ($LASTEXITCODE -eq 0)
}

function Install-ViaRelease {
    if ($VersionPinned) {
        $Tag = "v$Version"
    } else {
        $Api = "https://api.github.com/repos/$Repo/releases/latest"
        try {
            $Release = Invoke-RestMethod -Uri $Api -UseBasicParsing
        } catch {
            Fail "no published GitHub release found for $Repo ($Api)" @(
                "Install from npm instead: npm install -g $NpmPackage@latest",
                "Or build from source: https://github.com/$Repo#from-source"
            )
        }
        $Tag = $Release.tag_name
        if (-not $Tag) {
            Fail "could not read a release tag from $Api" @(
                "Install from npm instead: npm install -g $NpmPackage@latest"
            )
        }
    }

    $Url = "https://github.com/$Repo/releases/download/$Tag/$BinaryName"
    $ChecksumsUrl = "https://github.com/$Repo/releases/download/$Tag/checksums.txt"
    $BinaryPath = Join-Path $TempDir $BinaryName

    try {
        Invoke-WebRequest -Uri $Url -OutFile $BinaryPath -UseBasicParsing
    } catch {
        $NpmHint = if ($VersionPinned) { "Install from npm instead: npm install -g $NpmPackage@$Version" } else { "Install from npm instead: npm install -g $NpmPackage@latest" }
        Fail "no prebuilt $OS-$ArchName binary at $Url" @(
            $NpmHint,
            "Or build from source: https://github.com/$Repo#from-source"
        )
    }

    $ChecksumsPath = Join-Path $TempDir "checksums.txt"
    $ChecksumsAvailable = $true
    try {
        Invoke-WebRequest -Uri $ChecksumsUrl -OutFile $ChecksumsPath -UseBasicParsing
    } catch {
        $ChecksumsAvailable = $false
    }

    if (-not $ChecksumsAvailable) {
        if ($env:BB_ALLOW_UNVERIFIED -eq "1") {
            Write-Host "WARNING: $Tag publishes no checksums.txt - installing an UNVERIFIED binary (BB_ALLOW_UNVERIFIED=1)." -ForegroundColor Yellow
        } else {
            Fail "release $Tag has no checksums.txt ($ChecksumsUrl); refusing to install an unverified binary" @(
                "Install from npm instead: npm install -g $NpmPackage",
                "Override deliberately with `$env:BB_ALLOW_UNVERIFIED = 1"
            )
        }
    } else {
        $Line = (Get-Content $ChecksumsPath | Where-Object { (($_ -split '\s+')[-1]) -eq $BinaryName }) | Select-Object -First 1
        if (-not $Line) {
            Fail "checksums.txt in $Tag has no entry for $BinaryName; refusing to install an unverified binary" @(
                "Released checksums: $ChecksumsUrl",
                "Install from npm instead: npm install -g $NpmPackage"
            )
        }
        $Expected = (($Line -split '\s+')[0]).ToLower()
        $Actual = (Get-FileHash -Algorithm SHA256 -Path $BinaryPath).Hash.ToLower()
        if ($Expected -ne $Actual) {
            Remove-Item $BinaryPath -ErrorAction SilentlyContinue
            Fail "checksum verification failed for $Url" @(
                "expected sha256 $Expected",
                "got      sha256 $Actual"
            )
        }
        Write-Host "Checksum verified (sha256 $Expected)." -ForegroundColor Green
    }

    if (-not (Test-Path $InstallDir)) {
        New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    }
    $FinalPath = Join-Path $InstallDir "bb.exe"
    Copy-Item -Path $BinaryPath -Destination $FinalPath -Force
    Remove-Item $BinaryPath -ErrorAction SilentlyContinue
    return $FinalPath
}

$InstalledVia = ""
$FinalPath = ""

switch ($Channel) {
    "npm" {
        $NpmCmd = Find-Npm
        if (-not $NpmCmd) {
            Fail "BB_INSTALL_CHANNEL=npm but npm was not found (not on PATH or in a common install location)" @(
                "Install Node.js >= 18 (https://nodejs.org) and re-run.",
                "If npm is already installed, add its directory to PATH or set `$env:BB_NPM = 'C:\path\to\npm.cmd'"
            )
        }
        if (-not (Install-ViaNpm $NpmCmd)) {
            Fail "npm install -g $NpmPackage failed (see npm output above)" @(
                "Try the exact command in a new terminal: npm install -g $NpmPackage@latest"
            )
        }
        $InstalledVia = "npm"
    }
    "release" {
        $FinalPath = Install-ViaRelease
        $InstalledVia = "release"
    }
    { $_ -in @("auto", "") } {
        $NpmCmd = Find-Npm
        if ($NpmCmd) {
            if (Install-ViaNpm $NpmCmd) {
                $InstalledVia = "npm"
            } elseif (Test-ReleaseHasBinary) {
                Write-Host "npm install failed; falling back to a GitHub release binary." -ForegroundColor Yellow
                $FinalPath = Install-ViaRelease
                $InstalledVia = "release"
            } else {
                Fail "npm install -g $NpmPackage failed (see npm output above)" @(
                    "Try the exact command in a new terminal: npm install -g $NpmPackage@latest",
                    "If a proxy or registry is blocking npm, fix it and re-run this installer"
                )
            }
        } elseif (Test-ReleaseHasBinary) {
            Write-Host "npm is not on PATH; using a GitHub release binary instead." -ForegroundColor Yellow
            $FinalPath = Install-ViaRelease
            $InstalledVia = "release"
        } else {
            Fail "npm was not found on PATH or in a common install location, and no prebuilt $OS-$ArchName binary is published for this release" @(
                "npm is the supported install path: install Node.js >= 18 from https://nodejs.org",
                "Then open a NEW terminal and run: npm install -g $NpmPackage@latest",
                "If npm is already installed (it works in cmd), set `$env:BB_NPM = 'C:\path\to\npm.cmd'` or add Node's directory to PATH",
                "Or run the install from cmd: npm install -g $NpmPackage@latest"
            )
        }
    }
    default {
        Fail "unknown BB_INSTALL_CHANNEL='$Channel'" @(
            "Accepted values: auto (default), npm, release."
        )
    }
}

Write-Host ""

# Optional: register the bb_* tool permissions in an opencode config.
# Opt-in (BB_WRITE_OPENCODE_CONFIG=1) for the same reason as install.sh: this
# script used to create or overwrite another application's config unprompted.
if ($env:BB_WRITE_OPENCODE_CONFIG -eq "1") {
  # The Windows location. The previous "$HOME\.config\opencode" is the
  # Unix path, so on PowerShell this wrote a config no opencode install reads.
  $ConfigDir = Join-Path $env:USERPROFILE ".config\opencode"
  $ConfigFile = "$ConfigDir\opencode.json"
  if (!(Test-Path $ConfigDir)) { New-Item -ItemType Directory -Path $ConfigDir -Force | Out-Null }
  if (!(Test-Path $ConfigFile)) {
    $DefaultConfig = @'
{
  "permission": {
    "bb_search": "allow",
    "bb_ask": "allow",
    "bb_analyze": "allow",
    "bb_graph": "allow",
    "bb_impact": "allow",
    "bb_visualize": "allow",
    "bb_patterns": "allow",
    "bb_security": "allow",
    "bb_doc": "allow",
    "bb_cross_language": "allow",
    "bb_migrate": "allow",
    "bb_health": "allow",
    "bb_index": "allow",
    "bb_edit": "allow",
    "bb_annotate": "allow",
    "bb_annotations": "allow"
  }
}
'@
    Set-Content -Path $ConfigFile -Value $DefaultConfig
    Write-Host "Granted bb_* tool permissions in $ConfigFile"
  } else {
    Write-Host "Note: $ConfigFile already exists - left unchanged. Add the bb_* permissions yourself if you want them."
  }
} else {
  Write-Host "Tip: set BB_WRITE_OPENCODE_CONFIG=1 to grant bb_* tool permissions in opencode."
}


Write-Host ""
if ($InstalledVia -eq "npm") {
    if (Get-Command bb -ErrorAction SilentlyContinue) {
        Write-Host "✅ Installed via npm. Run: bb --version" -ForegroundColor Green
    } else {
        $NpmPrefix = ""
        try {
            $NpmForPrefix = if ($NpmCmd) { $NpmCmd } else { "npm" }
            $NpmPrefix = (& $NpmForPrefix prefix -g 2>$null)
        } catch { }
        Write-Host "✅ Installed via npm." -ForegroundColor Green
        if ($NpmPrefix) {
            Write-Host "   bb is not on PATH yet - add $NpmPrefix to PATH, then run: bb --version"
        } else {
            Write-Host "   Open a new terminal, then run: bb --version"
        }
    }
} else {
    Write-Host "✅ Installed to $FinalPath" -ForegroundColor Green
    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if ([string]::IsNullOrEmpty($UserPath) -or ($UserPath -notlike "*$InstallDir*")) {
        Write-Host "Add $InstallDir to your PATH, then run: bb --version"
    } else {
        Write-Host "Run: bb --version"
    }
}
