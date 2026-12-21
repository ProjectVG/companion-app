"""perch.mjs --record가 남긴 frames/를 단색 배경 위에 합쳐 mp4로 만든다(Pillow, ffmpeg 필요).
화면을 직접 녹화하지 않으므로 같은 PC에서 작업 중인 사람의 화면이 섞이지 않는다.
  python compose.py <frames.json이 있는 폴더> [--fps 15] [--ffmpeg <경로>]   → <폴더>.mp4
오버레이는 투명 PNG 그대로, 시험 창은 위치만 알아 단순한 창 그림으로 그린다."""
import argparse, json, os, subprocess, sys
from PIL import Image, ImageDraw, ImageFont

ap = argparse.ArgumentParser()
ap.add_argument('out')
ap.add_argument('--fps', type=int, default=15)
ap.add_argument('--ffmpeg', default='ffmpeg')
args = ap.parse_args()
args.out = args.out.rstrip('/\\')
data = json.load(open(os.path.join(args.out, 'frames.json'), encoding='utf-8'))
area, samples = data['area'], data['samples']
W, H = area['width'], area['height']

# 배경: 160도 그라디언트(#dfe5e1 → #cfd8d3)
back = Image.new('RGB', (W, H))
px = back.load()
for y in range(H):
    for x in range(W):
        t = (x * 0.34 + y * 0.94) / (W * 0.34 + H * 0.94)
        px[x, y] = tuple(round(a + (b - a) * t) for a, b in zip((0xdf, 0xe5, 0xe1), (0xcf, 0xd8, 0xd3)))
try:
    font = ImageFont.truetype('C:/Windows/Fonts/malgun.ttf', 13)
except OSError:
    font = ImageFont.load_default()

def window_art(w, h):
    art = Image.new('RGBA', (w + 24, h + 24), (0, 0, 0, 0))
    shadow = Image.new('RGBA', art.size, (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rectangle((12, 16, w + 12, h + 18), fill=(20, 30, 25, 70))
    from PIL import ImageFilter
    art.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(8)))
    d = ImageDraw.Draw(art)
    d.rectangle((12, 12, w + 11, h + 11), fill=(251, 250, 247, 255), outline=(200, 196, 188, 255))
    d.rectangle((12, 12, w + 11, 42), fill=(240, 238, 233, 255))
    d.text((24, 19), '시험 창', fill=(91, 100, 97, 255), font=font)
    d.rounded_rectangle((36, 62, 36 + int(w * 0.4), 74), radius=6, fill=(217, 213, 204, 255))
    for k in range(7):
        d.rounded_rectangle((36, 92 + k * 20, 36 + int(w * 0.88) - 24, 100 + k * 20), radius=4, fill=(233, 230, 223, 255))
    return art

arts = {}
t0, t1 = samples[0]['at'], samples[-1]['at']
frames_dir = os.path.join(args.out, 'composed')
os.makedirs(frames_dir, exist_ok=True)
count = int((t1 - t0) / 1000 * args.fps)
j = 0
for k in range(count):
    t = t0 + k * 1000 / args.fps
    while j + 1 < len(samples) and samples[j + 1]['at'] <= t:
        j += 1
    s = samples[j]
    frame = back.copy().convert('RGBA')
    if s['victim']:
        v = s['victim']
        key = (v['width'], v['height'])
        arts.setdefault(key, window_art(*key))
        frame.alpha_composite(arts[key], (v['x'] - area['x'] - 12, v['y'] - area['y'] - 12))
    o = s['overlay']
    if o:
        shot = Image.open(os.path.join(args.out, f"o{s['i']}.png")).convert('RGBA')
        ox, oy = o['x'] - area['x'], o['y'] - area['y']
        clip = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        clip.paste(shot, (ox, oy))
        frame.alpha_composite(clip)
    c = s.get('cursor')
    if c:  # 가짜 커서 위치(시선 확인용 표시)
        cx, cy = c['x'] - area['x'], c['y'] - area['y']
        d = ImageDraw.Draw(frame)
        d.ellipse((cx - 7, cy - 7, cx + 7, cy + 7), outline=(47, 79, 107, 255), width=2)
        d.line((cx - 12, cy, cx + 12, cy), fill=(47, 79, 107, 255), width=1)
        d.line((cx, cy - 12, cx, cy + 12), fill=(47, 79, 107, 255), width=1)
    label = s.get('label')
    if label:
        ImageDraw.Draw(frame).text((16, 14), label, fill=(91, 100, 97, 255), font=font)
    frame.convert('RGB').save(os.path.join(frames_dir, f'{k:04d}.png'))
name = args.out + '.mp4'
subprocess.run([args.ffmpeg, '-y', '-loglevel', 'error', '-framerate', str(args.fps), '-i', os.path.join(frames_dir, '%04d.png'),
                '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', name], check=True)
print(name, count, 'frames')
