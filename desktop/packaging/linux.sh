#!/usr/bin/env bash
set -euo pipefail
version=$(node -p 'require("./package.json").version')
prefix="release/packages/Pulse-$version-linux-x64"
mkdir -p release/packages
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
root="$work/root"
app="$root/usr/lib/pulse-desktop"
mkdir -p "$root/usr/lib" "$root/usr/bin"
cp -a release/Pulse-linux-x64 "$app"
chmod 755 "$app"
ln -s ../lib/pulse-desktop/Pulse "$root/usr/bin/pulse-desktop"
install -Dm644 desktop/packaging/icon.png "$root/usr/share/icons/hicolor/512x512/apps/pulse-desktop.png"
entry="$root/usr/share/applications/pulse-desktop.desktop"
mkdir -p "$(dirname "$entry")"
cat > "$entry" <<'ENTRY'
[Desktop Entry]
Name=Pulse
Comment=Market charts and trading terminal
Type=Application
Exec=pulse-desktop
Icon=pulse-desktop
Terminal=false
Categories=Office;Finance;
StartupWMClass=Pulse
ENTRY

mkdir "$root/DEBIAN"
cat > "$root/DEBIAN/control" <<CONTROL
Package: pulse-desktop
Version: ${version/-/~}
Architecture: amd64
Maintainer: ChartBench <kadbbs@users.noreply.github.com>
Homepage: https://github.com/kadbbs/ChartBench
Installed-Size: $(du -sk "$root/usr" | cut -f1)
Depends: libgtk-3-0 | libgtk-4-1, libnotify4, libnss3, libxss1, libxtst6, xdg-utils, libatspi2.0-0, libdrm2, libgbm1, libasound2t64 | libasound2, libx11-xcb1, libxkbcommon0
Description: Pulse market charts and trading terminal
 Multi-panel Bitget charts, order management and trade review.
CONTROL
chmod 4755 "$app/chrome-sandbox"
dpkg-deb --root-owner-group -Zxz -z4 --build "$root" "$prefix.deb"
dpkg-deb --info "$prefix.deb"
test "$(dpkg-deb -f "$prefix.deb" Architecture)" = amd64
rm -r "$root/DEBIAN"
chmod 755 "$app/chrome-sandbox"
ln -s usr/lib/pulse-desktop/Pulse "$root/AppRun"
cp "$entry" "$root/pulse-desktop.desktop"
cp desktop/packaging/icon.png "$root/pulse-desktop.png"
ln -s pulse-desktop.png "$root/.DirIcon"

# Pin both the runtime version and the upstream asset digest.
runtime="$work/runtime"
curl -fsSL --retry 3 https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64 -o "$runtime"
echo "2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d  $runtime" | sha256sum -c -
mksquashfs "$root" "$work/root.squashfs" -noappend -all-root -no-progress -comp gzip -b 1M
cat "$runtime" "$work/root.squashfs" > "$prefix.AppImage"
chmod +x "$prefix.AppImage"
test "$("$prefix.AppImage" --appimage-offset)" = "$(stat -c%s "$runtime")"
image=$(realpath "$prefix.AppImage")
(cd "$work" && "$image" --appimage-extract pulse-desktop.desktop)
cmp "$entry" "$work/squashfs-root/pulse-desktop.desktop"
