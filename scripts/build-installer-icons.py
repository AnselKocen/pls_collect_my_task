#!/usr/bin/env python3
"""Rasterize the existing favicon at platform icon sizes, preserving its alpha.

First render public/favicon.svg with scripts/render-installer-icon.js, then run
this script with the resulting 1024px PNG. No new artwork is generated.
"""
import struct
import subprocess
import sys
import tempfile
import zlib
from pathlib import Path


def rgba_png(filename):
    raw = Path(filename).read_bytes()
    assert raw[:8] == b'\x89PNG\r\n\x1a\n'
    chunks, offset, compressed = {}, 8, bytearray()
    while offset < len(raw):
        size = struct.unpack_from('>I', raw, offset)[0]
        kind = raw[offset + 4:offset + 8]
        data = raw[offset + 8:offset + 8 + size]
        chunks[kind] = data
        if kind == b'IDAT':
            compressed.extend(data)
        offset += size + 12
    width, height, depth, color, _, _, interlace = struct.unpack('>IIBBBBB', chunks[b'IHDR'])
    assert depth == 8 and color == 6 and interlace == 0, 'Expected 8-bit RGBA PNG'
    packed = zlib.decompress(compressed)
    rows, previous, stride = [], bytearray(width * 4), width * 4
    for y in range(height):
        start = y * (stride + 1)
        filtering, row = packed[start], bytearray(packed[start + 1:start + 1 + stride])
        for x in range(stride):
            left = row[x - 4] if x >= 4 else 0
            above, upper_left = previous[x], previous[x - 4] if x >= 4 else 0
            if filtering == 1:
                predictor = left
            elif filtering == 2:
                predictor = above
            elif filtering == 3:
                predictor = (left + above) // 2
            elif filtering == 4:
                p = left + above - upper_left
                distances = [abs(p - left), abs(p - above), abs(p - upper_left)]
                predictor = [left, above, upper_left][distances.index(min(distances))]
            else:
                assert filtering == 0
                predictor = 0
            row[x] = (row[x] + predictor) & 255
        rows.append(row)
        previous = row
    return width, height, rows


def ico_entry(filename):
    width, height, rows = rgba_png(filename)
    assert width == height
    pixels, mask = bytearray(), bytearray()
    mask_stride = ((width + 31) // 32) * 4
    for row in reversed(rows):
        bits = bytearray(mask_stride)
        for x in range(width):
            r, g, b, a = row[x * 4:x * 4 + 4]
            pixels.extend((b, g, r, a))
            if a < 128:
                bits[x // 8] |= 1 << (7 - x % 8)
        mask.extend(bits)
    header = struct.pack('<IiiHHIIiiII', 40, width, height * 2, 1, 32, 0, len(pixels), 0, 0, 0, 0)
    return width, header + pixels + mask


def main():
    project = Path(__file__).resolve().parent.parent
    original = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else project / 'output/installers/cat-icon.png'
    icons = project / 'installer/icons'
    icons.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='memo-platform-icons-') as temporary:
        iconset = Path(temporary) / 'journal.iconset'
        iconset.mkdir()
        for size in (16, 32, 128, 256, 512):
            for scale in (1, 2):
                output = iconset / f'icon_{size}x{size}{"@2x" if scale == 2 else ""}.png'
                subprocess.run(['/usr/bin/sips', '-s', 'format', 'png', '-z', str(size * scale), str(size * scale), str(original), '--out', str(output)], check=True, stdout=subprocess.DEVNULL)
        subprocess.run(['/usr/bin/iconutil', '-c', 'icns', str(iconset), '-o', str(icons / 'journal.icns')], check=True)
        entries = []
        for size in (16, 32, 48, 256):
            target = Path(temporary) / f'{size}.png'
            subprocess.run(['/usr/bin/sips', '-s', 'format', 'png', '-z', str(size), str(size), str(original), '--out', str(target)], check=True, stdout=subprocess.DEVNULL)
            entries.append(ico_entry(target))
        out = bytearray(struct.pack('<HHH', 0, 1, len(entries)))
        offset = 6 + 16 * len(entries)
        for size, data in entries:
            out.extend(struct.pack('<BBBBHHII', size if size < 256 else 0, size if size < 256 else 0, 0, 0, 1, 32, len(data), offset))
            offset += len(data)
        for _, data in entries:
            out.extend(data)
        (project / 'installer/windows/journal.ico').write_bytes(out)
    print('Platform icons generated from the existing favicon.')


if __name__ == '__main__':
    main()
