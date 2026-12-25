#!/usr/bin/env bash
# Backbencher (bb) installer — https://backbencher.cc/install.sh
#
# Two install channels, in this order:
#   1. npm — `npm install -g @backbencher/brain`. This is the PRIMARY path: it is
#      the artifact every release publishes, so the binary and the package can
#      never disagree about the version.
#   2. GitHub release binary — only when npm is unavailable, or when the caller
#      asks for it with BB_INSTALL_CHANNEL=release. The asset must exist for
#      this OS/arch AND be covered by the release's checksums.txt; an
#      unverified binary is never installed silently.
#
# Pinning: `VERSION=0.2.4 curl -fsSL … | bash` installs that exact npm version.
# Unset VERSION means "the newest published release". Force one channel with
# BB_INSTALL_CHANNEL=npm|release.
#
# RELEASE CHANNEL STATUS: no release currently publishes standalone
# `bb-<os>-<arch>` binaries, so the release channel can only be used for a tag
# that has them. Every recent tag carries npm tarballs and SHA256SUMS only, which
# is why npm is the primary path and why a failed release fetch names npm as the
# remedy rather than leaving the user with a silently half-installed CLI.
# Set BB_ALLOW_UNVERIFIED=1 only if you deliberately accept a binary that the
# release did not checksum.
#
# Every failure names the exact URL or command that was tried.

set -euo pipefail

# An empty VERSION means "the current release"; a non-empty one pins it.
PINNED=0
if [ -n "${VERSION:-}" ]; then PINNED=1; fi
# The release this installer was cut for. Keep in step with package.json:
# script/m41/generate-site-truth.ts parses this line for the install page.
VERSION="${VERSION:-}"
REPO="backbencher-hq/backbencher-brain"
NPM_PACKAGE="@backbencher/brain"
INSTALL_DIR="${HOME}/.local/bin"
CHANNEL="${BB_INSTALL_CHANNEL:-auto}"

TEMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TEMP_DIR"' EXIT

HAVE_CURL=0
HAVE_WGET=0
if command -v curl >/dev/null 2>&1; then HAVE_CURL=1; fi
if command -v wget >/dev/null 2>&1; then HAVE_WGET=1; fi

fail() {
    echo "" >&2
    echo "install.sh: $1" >&2
    shift || true
    for line in "$@"; do
        echo "  $line" >&2
    done
    exit 1
}

# download <url> <dest> — silent on failure, caller decides the message.
download() {
    if [ "$HAVE_CURL" = 1 ]; then
        curl -fsSL "$1" -o "$2" 2>/dev/null
    elif [ "$HAVE_WGET" = 1 ]; then
        wget -q "$1" -O "$2" 2>/dev/null
    else
        return 127
    fi
}

# fetch_stdout <url> — prints the body; caller decides the message on failure.
fetch_stdout() {
    if [ "$HAVE_CURL" = 1 ]; then
        curl -fsSL "$1" 2>/dev/null
    elif [ "$HAVE_WGET" = 1 ]; then
        wget -q "$1" -O - 2>/dev/null
    else
        return 127
    fi
}

sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | awk '{print $1}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$1" | awk '{print $1}'
    else
        return 1
    fi
}

OS="$(uname -s)"
ARCH="$(uname -m)"
case "$ARCH" in
    x86_64)        ARCH_NAME="x64" ;;
    aarch64|arm64) ARCH_NAME="arm64" ;;
    *) fail "unsupported architecture: ${ARCH}" \
            "Prebuilt binaries cover x86_64 and arm64." \
            "Install from npm instead: npm install -g ${NPM_PACKAGE}" ;;
esac

case "$OS" in
    Linux)  OS_NAME="linux" ;;
    Darwin) OS_NAME="darwin" ;;
    *) fail "unsupported operating system: ${OS}" \
            "install.sh covers Linux and macOS. Windows: irm https://backbencher.cc/install.ps1 | iex" \
            "Any OS with Node >= 18: npm install -g ${NPM_PACKAGE}" ;;
esac

BINARY_NAME="bb-${OS_NAME}-${ARCH_NAME}"

echo "Installing Backbencher (bb) for ${OS_NAME}-${ARCH_NAME}…"

# ---------------------------------------------------------------------------
# Channel 1 (primary): npm. Version-exact, no platform assets to go missing.
# ---------------------------------------------------------------------------
# Find an npm this shell can run — not only on PATH (same repair as the
# PowerShell installer: a Node installed by nvm/fnm/Volta/Homebrew can be off
# the PATH of a fresh shell, and the old code then fell through to a release
# binary that no release ships).
find_npm() {
    if [ -n "${BB_NPM:-}" ]; then
        if [ -x "$BB_NPM" ]; then printf '%s' "$BB_NPM"; return 0; fi
        fail "BB_NPM='${BB_NPM}' was set but is not executable" "Unset BB_NPM, or point it at your npm binary"
    fi
    if command -v npm >/dev/null 2>&1; then command -v npm; return 0; fi
    local c
    for c in "$HOME/.nvm/current/bin/npm" "$HOME/.volta/bin/npm" "$HOME/.local/share/fnm/aliases/default/bin/npm" \
             "/opt/homebrew/bin/npm" "/usr/local/bin/npm" "$HOME/.local/bin/npm"; do
        if [ -x "$c" ]; then printf '%s' "$c"; return 0; fi
    done
    return 1
}

install_via_npm() {
    local npm_bin="$1" spec
    if [ "$PINNED" = 1 ]; then
        spec="${NPM_PACKAGE}@${VERSION}"
    else
        spec="${NPM_PACKAGE}@latest"
    fi
    echo "Installing ${spec} with npm…"
    "$npm_bin" install -g "$spec"
}

# Does this tag publish a standalone binary for this OS/arch? No release since
# 0.1.3 has, and the installer used to fail late with a bare 404. Asking the
# release API first lets the failure name the real situation.
release_has_binary() {
    local tag="$1" json
    json="$(fetch_stdout "https://api.github.com/repos/${REPO}/releases/tags/${tag}")" || return 2
    printf '%s' "$json" | grep -q "\"name\": *\"${BINARY_NAME}\"" || return 1
    return 0
}

install_via_release() {
    local tag url checksums_url expected actual
    if [ "$PINNED" = 1 ]; then
        tag="v${VERSION}"
    else
        local api="https://api.github.com/repos/${REPO}/releases/latest"
        local json
        if ! json="$(fetch_stdout "$api")"; then
            fail "no published GitHub release found for ${REPO} (${api})" \
                "Install from npm instead: npm install -g ${NPM_PACKAGE}@latest" \
                "Or build from source: https://github.com/${REPO}#from-source"
        fi
        tag="$(printf '%s' "$json" | tr ',' '\n' | awk -F'"' '/tag_name/ {print $4; exit}')"
        if [ -z "$tag" ]; then
            fail "could not read a release tag from ${api}" \
                "Install from npm instead: npm install -g ${NPM_PACKAGE}@latest"
        fi
    fi

    url="https://github.com/${REPO}/releases/download/${tag}/${BINARY_NAME}"
    checksums_url="https://github.com/${REPO}/releases/download/${tag}/checksums.txt"

    # Fail with the true reason. A 404 on the binary URL reads as "the installer
    # is broken"; the fact is that this release ships no prebuilt binary, and the
    # npm channel is the supported path.
    if ! release_has_binary "${tag}"; then
        fail "release ${tag} does not publish a prebuilt ${BINARY_NAME} binary" \
            "The npm channel is the supported install path: npm install -g ${NPM_PACKAGE}@latest" \
            "Browse assets: https://github.com/${REPO}/releases/tag/${tag}"
    fi

    if ! download "$url" "${TEMP_DIR}/${BINARY_NAME}"; then
        local hint="Install from npm instead: npm install -g ${NPM_PACKAGE}"
        if [ "$PINNED" = 1 ]; then hint="${hint}@${VERSION}"; else hint="${hint}@latest"; fi
        fail "no prebuilt ${OS_NAME}-${ARCH_NAME} binary at ${url}" \
            "$hint" \
            "Or build from source: https://github.com/${REPO}#from-source"
    fi

    if ! download "$checksums_url" "${TEMP_DIR}/checksums.txt"; then
        if [ "${BB_ALLOW_UNVERIFIED:-0}" = "1" ]; then
            echo "WARNING: ${tag} publishes no checksums.txt — installing an UNVERIFIED binary (BB_ALLOW_UNVERIFIED=1)." >&2
        else
            fail "release ${tag} has no checksums.txt (${checksums_url}); refusing to install an unverified binary" \
                "Install from npm instead: npm install -g ${NPM_PACKAGE}" \
                "Override deliberately with BB_ALLOW_UNVERIFIED=1"
        fi
    else
        expected="$(awk -v name="$BINARY_NAME" '$2 == name { print $1; exit }' "${TEMP_DIR}/checksums.txt")"
        if [ -z "$expected" ]; then
            fail "checksums.txt in ${tag} has no entry for ${BINARY_NAME}; refusing to install an unverified binary" \
                "Released checksums: ${checksums_url}" \
                "Install from npm instead: npm install -g ${NPM_PACKAGE}"
        fi
        if ! actual="$(sha256_of "${TEMP_DIR}/${BINARY_NAME}")"; then
            fail "no sha256sum/shasum available to verify ${url}" \
                "Install from npm instead: npm install -g ${NPM_PACKAGE}" \
                "Override deliberately with BB_ALLOW_UNVERIFIED=1"
        fi
        if [ "$expected" != "$actual" ]; then
            fail "checksum verification failed for ${url}" \
                "expected sha256 ${expected}" \
                "got      sha256 ${actual}"
        fi
        echo "Checksum verified (sha256 ${expected})."
    fi

    mkdir -p "$INSTALL_DIR"
    mv "${TEMP_DIR}/${BINARY_NAME}" "${INSTALL_DIR}/bb"
    chmod +x "${INSTALL_DIR}/bb"
    INSTALLED_VIA="release"
}

INSTALLED_VIA=""

# Does this tag actually publish the standalone binary for this OS/arch?
# Ask before telling a user we are falling back to one: the old message sent
# them to a 404 when the real answer was "npm is the supported path".
release_available() {
    local tag="$1" json
    json="$(fetch_stdout "https://api.github.com/repos/${REPO}/releases/tags/${tag}")" || return 1
    printf '%s' "$json" | grep -q "\"name\": *\"${BINARY_NAME}\"" || return 1
    return 0
}

case "${CHANNEL}" in
    npm)
        NPM_BIN="$(find_npm)" || fail "BB_INSTALL_CHANNEL=npm but npm was not found (not on PATH or in a common install location)" \
                    "Install Node.js >= 18 (https://nodejs.org) and re-run." \
                    "If npm is installed, set BB_NPM=/path/to/npm or add its directory to PATH"
        install_via_npm "$NPM_BIN" || fail "npm install -g ${NPM_PACKAGE} failed (see npm output above)" \
                    "Try the exact command in a new terminal: npm install -g ${NPM_PACKAGE}@latest"
        INSTALLED_VIA="npm"
        ;;
    release)
        install_via_release
        ;;
    auto|"")
        NPM_BIN="$(find_npm)" || NPM_BIN=""
        if [ -n "$NPM_BIN" ]; then
            if install_via_npm "$NPM_BIN"; then
                INSTALLED_VIA="npm"
            else
                TAG_FOR_CHECK="${VERSION:+v${VERSION}}"
                if [ -z "$TAG_FOR_CHECK" ]; then
                    TAG_FOR_CHECK="$(fetch_stdout "https://api.github.com/repos/${REPO}/releases/latest" | tr ',' '\n' | awk -F'"' '/tag_name/ {print $4; exit}')"
                fi
                if [ -n "$TAG_FOR_CHECK" ] && release_available "$TAG_FOR_CHECK"; then
                    echo "npm install failed; falling back to a GitHub release binary." >&2
                    install_via_release
                else
                    fail "npm install -g ${NPM_PACKAGE} failed (see npm output above)" \
                        "Try the exact command in a new terminal: npm install -g ${NPM_PACKAGE}@latest" \
                        "If a proxy or registry is blocking npm, fix it and re-run this installer"
                fi
            fi
        else
            TAG_FOR_CHECK="${VERSION:+v${VERSION}}"
            if [ -z "$TAG_FOR_CHECK" ]; then
                TAG_FOR_CHECK="$(fetch_stdout "https://api.github.com/repos/${REPO}/releases/latest" | tr ',' '\n' | awk -F'"' '/tag_name/ {print $4; exit}')"
            fi
            if [ -n "$TAG_FOR_CHECK" ] && release_available "$TAG_FOR_CHECK"; then
                echo "npm is not on PATH; using a GitHub release binary instead." >&2
                install_via_release
            else
                fail "npm was not found on PATH or in a common install location, and no prebuilt ${OS_NAME}-${ARCH_NAME} binary is published for this release" \
                    "npm is the supported install path: install Node.js >= 18 from https://nodejs.org" \
                    "Then run: npm install -g ${NPM_PACKAGE}@latest" \
                    "If npm is installed, set BB_NPM=/path/to/npm or add its directory to PATH"
            fi
        fi
        ;;
    *)
        fail "unknown BB_INSTALL_CHANNEL='${CHANNEL}'" \
            "Accepted values: auto (default), npm, release."
        ;;
esac

echo ""

# Optional: register the bb_* tool permissions in an opencode config.
#
# WHY THIS IS OPT-IN AND OFF BY DEFAULT
# -------------------------------------
# This block used to run unconditionally: installing bb silently created or
# rewrote `~/.config/opencode/opencode.json`, granting blanket "allow" to sixteen
# tools and deleting a list of legacy keys from a file another application owns.
# The install page promises the opposite ("the installers do not modify ..."), and
# a package installer editing a third party's config without being asked is the
# kind of side effect users are right to be angry about. So it is now a flag the
# user must pass, it never deletes anything, and the schema URL it writes is one
# that exists.
if [ "${BB_WRITE_OPENCODE_CONFIG:-0}" = "1" ]; then
    CONFIG_DIR="$HOME/.config/opencode"
    CONFIG_FILE="$CONFIG_DIR/opencode.json"
    mkdir -p "$CONFIG_DIR"
    if [ ! -f "$CONFIG_FILE" ]; then
        cat > "$CONFIG_FILE" << 'CONFEOF'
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
CONFEOF
        echo "Granted bb_* tool permissions in ${CONFIG_FILE}"
    else
        # Merge only ADDS missing grants; it never removes a key, because a key
        # the user set deliberately (including a "deny") is theirs, not ours.
        TMPFILE="$(mktemp)"
        if node -e "
          const fs = require('fs');
          const cfg = JSON.parse(fs.readFileSync('$CONFIG_FILE', 'utf8'));
          cfg.permission = cfg.permission || {};
          const tools = ['bb_search','bb_ask','bb_analyze','bb_graph','bb_impact','bb_visualize','bb_patterns','bb_security','bb_doc','bb_cross_language','bb_migrate','bb_health','bb_index','bb_edit','bb_annotate','bb_annotations'];
          let added = 0;
          for (const t of tools) if (!cfg.permission[t]) { cfg.permission[t] = 'allow'; added += 1 }
          fs.writeFileSync('$TMPFILE', JSON.stringify(cfg, null, 2));
          console.log(added);
        " > /tmp/.bb-added.$$ 2>/dev/null; then
            ADDED="$(cat /tmp/.bb-added.$$ 2>/dev/null || echo '?')"
            rm -f /tmp/.bb-added.$$
            mv "$TMPFILE" "$CONFIG_FILE"
            echo "Granted ${ADDED} missing bb_* tool permission(s) in ${CONFIG_FILE} (nothing was removed)"
        else
            rm -f "$TMPFILE" /tmp/.bb-added.$$
            echo "Could not update ${CONFIG_FILE} (no node, or it is not valid JSON) — left unchanged."
        fi
    fi
else
    echo "Tip: BB_WRITE_OPENCODE_CONFIG=1 re-runs this installer to grant bb_* tool permissions in opencode."
fi

echo ""
if [ "${INSTALLED_VIA}" = "npm" ]; then
    if command -v bb >/dev/null 2>&1; then
        echo "✅ Installed via npm. Run: bb --version"
    else
        NPM_PREFIX="$(npm prefix -g 2>/dev/null || echo "your npm global prefix")"
        echo "✅ Installed via npm."
        echo "   bb is not on PATH yet — add ${NPM_PREFIX}/bin to PATH, then run: bb --version"
    fi
else
    echo "✅ Installed to ${INSTALL_DIR}/bb"
    case ":${PATH}:" in
        *":${INSTALL_DIR}:"*) echo "Run: bb --version" ;;
        *) echo "Add ${INSTALL_DIR} to your PATH, then run: bb --version" ;;
    esac
fi
