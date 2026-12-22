#!/usr/bin/env python3
"""The Finder window of the Mac DMG: the app on the left, an arrow, and a
link to Applications on the right, so dragging the app across installs it.

  write  DIR APP   add the picture (.background/background.png) and the
                   window layout (.DS_Store) to the folder the image is made from
  check  DIR APP   say what is wrong with an image's top level, or nothing

The picture has no words, so nothing in it needs translating. Python's
standard library only: no display, no Finder and nothing from the network,
so it works the same on a build server.
"""
import os
import plistlib
import re
import struct
import sys
import zlib
from pathlib import Path

VOLUME = "BitSov"
WIDTH, HEIGHT = 640, 400
# Icon centres, in window points from the top left.
APP_AT = (160, 190)
APPLICATIONS_AT = (480, 190)
ICON_SIZE = 128
BACKGROUND = ".background/background.png"
# The window's top left on screen, then its size.
WINDOW_AT = (200, 120)

PAPER = (246, 246, 248)
INK = (138, 143, 152)


# --- the picture ---------------------------------------------------------

def _arrow_cover(x, y):
    """How much of the pixel at (x, y) the arrow covers, 0 to 16 (4 x 4 samples)."""
    cy = APP_AT[1]
    tail, tip = APP_AT[0] + ICON_SIZE // 2 + 28, APPLICATIONS_AT[0] - ICON_SIZE // 2 - 28
    neck, half_shaft, half_head = tip - 34, 7, 24
    n = 0
    for sy in range(4):
        for sx in range(4):
            px, py = x + (sx + 0.5) / 4, y + (sy + 0.5) / 4
            dy = abs(py - cy)
            if tail <= px <= neck and dy <= half_shaft:
                n += 1
            elif neck <= px <= tip and dy <= half_head * (tip - px) / (tip - neck):
                n += 1
            elif px < tail and (px - tail) ** 2 + dy ** 2 <= half_shaft ** 2:
                n += 1  # a round tail
    return n


def background_png():
    """A light picture with one grey arrow from the app towards Applications."""
    rows = []
    for y in range(HEIGHT):
        row = bytearray(b"\x00")
        for x in range(WIDTH):
            c = _arrow_cover(x, y) if abs(y - APP_AT[1]) < 30 and 200 < x < 440 else 0
            row += bytes(round(p + (i - p) * c / 16) for p, i in zip(PAPER, INK))
        rows.append(bytes(row))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", WIDTH, HEIGHT, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(b"".join(rows), 9))
            + chunk(b"IEND", b""))


def png_size(data):
    if data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        return None
    return struct.unpack(">II", data[16:24])


# --- the alias Finder reads to find the picture ----------------------------

def background_alias():
    """A version 2 alias record for the picture, found by volume name and path.

    The image's volume does not exist yet, so its date and file ids are left
    zero; Finder finds the file by the volume name and the paths in it, as it
    does for a layout copied between images of the same name.
    """
    folder, name = BACKGROUND.split("/")
    body = struct.pack(">h28pI2shI64pII4s4shhI2s10s",
                       0, VOLUME.encode(), 0, b"H+", 5, 0, name.encode(), 0, 0,
                       b"\0" * 4, b"\0" * 4, -1, -1, 0, b"\0\0", b"\0" * 10)

    def tag(n, data):
        return struct.pack(">hh", n, len(data)) + data + (b"\0" if len(data) & 1 else b"")

    def utf16(text):
        raw = text.encode("utf-16-be")
        return struct.pack(">h", len(raw) // 2) + raw

    extras = (tag(0, folder.encode())
              + tag(2, f"{VOLUME}:{folder}:{name}".encode())
              + tag(14, utf16(name))
              + tag(15, utf16(VOLUME))
              + tag(18, f"/{BACKGROUND}".encode())
              + tag(19, f"/Volumes/{VOLUME}".encode())
              + struct.pack(">hh", -1, 0))
    record = b"\0" * 4 + struct.pack(">hh", 0, 2) + body + extras
    return record[:4] + struct.pack(">h", len(record)) + record[6:]


def alias_posix_path(alias):
    """The path inside its volume an alias record names, or None."""
    at = 150
    while at + 4 <= len(alias):
        n, size = struct.unpack(">hh", alias[at:at + 4])
        if n == -1:
            return None
        if n == 18:
            return alias[at + 4:at + 4 + size].decode()
        at += 4 + size + (size & 1)
    return None


# --- .DS_Store ------------------------------------------------------------

def _record(name, code, kind, value):
    raw = name.encode("utf-16-be")
    out = struct.pack(">I", len(raw) // 2) + raw + code + kind
    if kind == b"blob":
        return out + struct.pack(">I", len(value)) + value
    if kind == b"long":
        return out + struct.pack(">I", value)
    if kind == b"type" and len(value) == 4:
        return out + value
    raise ValueError(kind)


def _free_lists(used, start=0, size=1 << 31):
    """The buddy allocator's free blocks around the blocks in use."""
    lists = {k: [] for k in range(32)}

    def walk(start, size):
        inside = [(o, s) for o, s in used if o < start + size and start < o + s]
        if not inside:
            lists[size.bit_length() - 1].append(start)
        elif inside != [(start, size)]:
            walk(start, size // 2)
            walk(start + size // 2, size // 2)

    walk(start, size)
    return lists


def ds_store(app_name, view_style=b"icnv"):
    """A .DS_Store for the image's top folder: one leaf of records.

    `vstl` icnv opens the window in icon view whatever view the person's Finder
    prefers; without it a list or column Finder shows none of the arrangement.
    `view_style` exists only so the check can be shown another one.
    """
    window = {
        "ContainerShowSidebar": False, "ShowPathbar": False, "ShowSidebar": False,
        "ShowStatusBar": False, "ShowTabView": False, "ShowToolbar": False, "SidebarWidth": 0,
        "WindowBounds": "{{%d, %d}, {%d, %d}}" % (*WINDOW_AT, WIDTH, HEIGHT),
    }
    view = {
        "arrangeBy": "none", "backgroundColorBlue": 1.0, "backgroundColorGreen": 1.0,
        "backgroundColorRed": 1.0, "backgroundImageAlias": background_alias(), "backgroundType": 2,
        "gridOffsetX": 0.0, "gridOffsetY": 0.0, "gridSpacing": 100.0, "iconSize": float(ICON_SIZE),
        "labelOnBottom": True, "showIconPreview": False, "showItemInfo": False, "textSize": 13.0,
        "viewOptionsVersion": 1,
    }

    def at(x, y):
        return struct.pack(">II", x, y) + b"\xff" * 6 + b"\0\0"

    records = [
        (".", b"bwsp", b"blob", plistlib.dumps(window, fmt=plistlib.FMT_BINARY)),
        (".", b"icvp", b"blob", plistlib.dumps(view, fmt=plistlib.FMT_BINARY)),
        (".", b"vSrn", b"long", 1),
        *([(".", b"vstl", b"type", view_style)] if view_style else []),
        ("Applications", b"Iloc", b"blob", at(*APPLICATIONS_AT)),
        (app_name, b"Iloc", b"blob", at(*APP_AT)),
    ]
    records.sort(key=lambda r: (r[0].lower(), r[1]))
    leaf = struct.pack(">II", 0, len(records)) + b"".join(_record(*r) for r in records)
    if len(leaf) > 4096:
        raise ValueError("layout does not fit one page")

    # Offsets count from byte 4. Header 0..32, tree header 32..64,
    # allocator 2048..4096, leaf 4096..8192.
    blocks = [(2048, 11), (32, 5), (4096, 12)]  # allocator, tree header, leaf
    tree = struct.pack(">IIIII", 2, 0, len(records), 1, 0x1000)
    used = [(0, 32)] + [(o, 1 << s) for o, s in blocks]
    free = _free_lists(used)
    alloc = struct.pack(">II", len(blocks), 0)
    alloc += struct.pack(">256I", *([o | s for o, s in blocks] + [0] * (256 - len(blocks))))
    alloc += struct.pack(">I", 1) + struct.pack(">B", 4) + b"DSDB" + struct.pack(">I", 1)
    for k in range(32):
        alloc += struct.pack(">I", len(free[k])) + b"".join(struct.pack(">I", o) for o in free[k])

    out = bytearray(4 + 8192)
    out[0:36] = struct.pack(">I4sIII", 1, b"Bud1", 2048, 2048, 2048) + bytes.fromhex("0000100c000000870000200b00000000")
    for offset, data in ((2048, alloc), (32, tree), (4096, leaf)):
        out[4 + offset:4 + offset + len(data)] = data
    return bytes(out)


def read_ds_store(data):
    """Every record in a .DS_Store, as {(name, code): value}. Raises ValueError if unreadable."""
    try:
        one, magic, offset, size, offset2 = struct.unpack(">I4sIII", data[:20])
        if one != 1 or magic != b"Bud1" or offset != offset2:
            raise ValueError("not a .DS_Store")

        def block(address):
            start = 4 + (address & ~0x1F)
            return data[start:start + (1 << (address & 0x1F))]

        root = data[4 + offset:4 + offset + size]
        count = struct.unpack(">I", root[:4])[0]
        addresses = struct.unpack(">%dI" % count, root[8:8 + 4 * count])
        at = 8 + 4 * ((count + 255) // 256 * 256)
        toc = {}
        for _ in range(struct.unpack(">I", root[at:at + 4])[0]):
            n = root[at + 4]
            name = root[at + 5:at + 5 + n]
            toc[name] = struct.unpack(">I", root[at + 5 + n:at + 9 + n])[0]
            at += 5 + n
        node_id = struct.unpack(">I", block(addresses[toc[b"DSDB"]])[:4])[0]
        found = {}

        def node(number):
            page = block(addresses[number])
            nxt, n = struct.unpack(">II", page[:8])
            at = 8
            for _ in range(n):
                if nxt:
                    node(struct.unpack(">I", page[at:at + 4])[0])
                    at += 4
                length = struct.unpack(">I", page[at:at + 4])[0]
                name = page[at + 4:at + 4 + 2 * length].decode("utf-16-be")
                at += 4 + 2 * length
                code, kind = page[at:at + 4], page[at + 4:at + 8]
                at += 8
                if kind == b"blob":
                    size = struct.unpack(">I", page[at:at + 4])[0]
                    value, at = page[at + 4:at + 4 + size], at + 4 + size
                elif kind in (b"long", b"shor"):
                    value, at = struct.unpack(">I", page[at:at + 4])[0], at + 4
                elif kind == b"type":
                    value, at = bytes(page[at:at + 4]), at + 4
                elif kind == b"bool":
                    value, at = page[at] != 0, at + 1
                else:
                    raise ValueError("record kind %r" % kind)
                found[(name, code)] = value
            if nxt:
                node(nxt)

        node(node_id)
        return found
    except (struct.error, IndexError, KeyError, UnicodeDecodeError) as e:
        raise ValueError("unreadable .DS_Store: %s" % e) from e


# --- write and check -------------------------------------------------------

def _write_file(path, data):
    """A new plain file, never through a link that is already there."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0), 0o644)
    with os.fdopen(fd, "wb") as f:
        f.write(data)


def write(folder, app_name):
    """The picture and the layout, inside folder only: a link anywhere on the way is refused."""
    folder = Path(folder)
    background = folder / ".background"
    for path in (folder, background, folder / BACKGROUND, folder / ".DS_Store"):
        if path.is_symlink():
            raise ValueError("refused: %s is a link" % path.name)
    if background.exists() and not background.is_dir():
        raise ValueError("refused: .background is not a folder")
    background.mkdir(exist_ok=True)
    try:
        _write_file(folder / BACKGROUND, background_png())
        _write_file(folder / ".DS_Store", ds_store(app_name))
    except OSError as e:
        raise ValueError("refused: cannot write the layout without following a link (%s)" % e.strerror) from e


# The file system event log macOS keeps on a volume mounted writable: a folder of
# plain files named by a 16-digit hex event id, and its own id file.
FSEVENTS_NAME = re.compile(r"\A(?:[0-9a-f]{16}|fseventsd-uuid)\Z")


def fseventsd_problems(path):
    """`.fseventsd` as macOS makes it, and nothing put there: a real folder of
    plain, non-executable files with the names it uses."""
    import stat
    try:
        st = os.lstat(path)
        if not stat.S_ISDIR(st.st_mode):
            return [".fseventsd is not a folder"]
        entries = list(os.scandir(path))
    except OSError:
        return [".fseventsd cannot be read"]
    out = []
    for entry in sorted(entries, key=lambda e: e.name):
        st = entry.stat(follow_symlinks=False)
        if not stat.S_ISREG(st.st_mode):
            out.append(".fseventsd holds something other than a plain file: %s" % entry.name)
        elif st.st_mode & 0o111:
            out.append(".fseventsd holds an executable file: %s" % entry.name)
        elif not FSEVENTS_NAME.match(entry.name):
            out.append(".fseventsd holds a file macOS does not make: %s" % entry.name)
    return out


def problems(folder, app_name):
    """What is wrong with an image's top level: the app, the link, the layout and nothing else."""
    folder = Path(folder)
    out = []
    expected = {app_name, "Applications", ".background", ".DS_Store"}
    names = {p.name for p in folder.iterdir()}
    # What macOS itself leaves on a volume once mounted writable: allowed only as what it is.
    if ".fseventsd" in names:
        out += fseventsd_problems(folder / ".fseventsd")
        names.discard(".fseventsd")
    for extra in sorted(names - expected):
        out.append("unexpected item in the image: %s" % extra)
    for missing in sorted(expected - names):
        out.append("missing from the image: %s" % missing)
    link = folder / "Applications"
    if "Applications" in names:
        import os
        if not link.is_symlink() or os.readlink(link) != "/Applications":
            out.append("Applications is not a link to /Applications")
    app = folder / app_name
    if app_name in names and (app.is_symlink() or not app.is_dir()):
        out.append("%s is not the app folder" % app_name)
    # Never read through a link: .background and .DS_Store are checked as what they are.
    if ".background" in names and (folder / ".background").is_symlink():
        out.append(".background is a link")
    elif ".background" in names:
        inside = sorted(p.name for p in (folder / ".background").iterdir()) if (folder / ".background").is_dir() else None
        if inside != ["background.png"] or (folder / BACKGROUND).is_symlink() or not (folder / BACKGROUND).is_file():
            out.append(".background holds more or less than the picture")
        elif png_size((folder / BACKGROUND).read_bytes()) != (WIDTH, HEIGHT):
            out.append("the background picture is not a %dx%d PNG" % (WIDTH, HEIGHT))
    if ".DS_Store" in names and ((folder / ".DS_Store").is_symlink() or not (folder / ".DS_Store").is_file()):
        out.append(".DS_Store is not a plain file")
    elif ".DS_Store" in names:
        try:
            layout = read_ds_store((folder / ".DS_Store").read_bytes())
        except ValueError as e:
            out.append(str(e))
        else:
            out += layout_problems(layout, app_name)
    return out


def layout_problems(layout, app_name):
    out = []
    names = {name for name, _ in layout}
    for extra in sorted(names - {".", app_name, "Applications"}):
        out.append("the layout names an item not in the image: %s" % extra)
    for name, want in ((app_name, APP_AT), ("Applications", APPLICATIONS_AT)):
        got = layout.get((name, b"Iloc"))
        if got is None or struct.unpack(">II", got[:8]) != want:
            out.append("%s is not placed at %s" % (name, want))
    if layout.get((".", b"vstl")) != b"icnv":
        out.append("the window does not open in icon view")
    try:
        view = plistlib.loads(layout[(".", b"icvp")])
        if view.get("backgroundType") != 2 or alias_posix_path(view.get("backgroundImageAlias", b"")) != "/" + BACKGROUND:
            out.append("the window does not show the background picture")
    except (KeyError, plistlib.InvalidFileException, struct.error):
        out.append("the window has no view settings")
    return out


def main(argv):
    if len(argv) != 3 or argv[0] not in ("write", "check"):
        print(__doc__, file=sys.stderr)
        return 2
    if argv[0] == "write":
        try:
            write(argv[1], argv[2])
        except ValueError as e:
            print(str(e), file=sys.stderr)
            return 1
        return 0
    found = problems(argv[1], argv[2])
    for line in found:
        print(line, file=sys.stderr)
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
