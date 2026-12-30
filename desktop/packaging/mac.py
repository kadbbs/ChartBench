# Settings loaded by dmgbuild from the repository root.
import os

app = os.environ["PULSE_APP"]
files = [app]
symlinks = {"Applications": "/Applications"}
format = "UDZO"
icon = "desktop/packaging/icon.icns"
background = "desktop/packaging/background.png"
window_rect = ((120, 120), (560, 340))
icon_locations = {"Pulse.app": (144, 156), "Applications": (416, 156)}
icon_size = 100
text_size = 13
