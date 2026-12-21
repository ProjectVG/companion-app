"""E2E가 남긴 합성 프레임·캡처에서 한눈에 보는 시트 PNG를 만든다(Pillow).  python sheets.py <결과 폴더>
expressions-sheet / gaze-sheet / enter-exit-sheet / perch-sheet / perch-ledge-zoom / bubble-sheet / talk-sheet"""
import json, os, sys
from PIL import Image

out = sys.argv[1]

def composed(name):
    d = os.path.join(out, name, 'composed')
    return d, sorted(os.listdir(d)) if os.path.isdir(d) else []

def grid(images, cols, size):
    rows = (len(images) + cols - 1) // cols
    sheet = Image.new('RGB', (size[0] * cols, size[1] * rows), (214, 222, 214))
    for k, im in enumerate(images):
        sheet.paste(im.resize(size), ((k % cols) * size[0], (k // cols) * size[1]))
    return sheet

def pick(files, count):
    n = len(files)
    return [files[min(n - 1, int(n * i / count))] for i in range(count)]

def clip_sheet(name, count, cols, crop, size):
    d, files = composed(name)
    if not files:
        return
    ims = [Image.open(os.path.join(d, f)).crop(crop) for f in pick(files, count)]
    grid(ims, cols, size).save(os.path.join(out, f'{name}-sheet.png'))

clip_sheet('gaze', 6, 3, (100, 0, 980, 740), (440, 370))
clip_sheet('enter-exit', 12, 6, (150, 0, 830, 740), (224, 247))
clip_sheet('perch', 9, 3, (0, 0, 1080, 740), (540, 370))

# 표정: 라벨이 바뀐 뒤 머문 시점을 골라 큰 얼굴로
fp = os.path.join(out, 'expressions', 'frames.json')
d, files = composed('expressions')
if os.path.exists(fp) and files:
    samples = json.load(open(fp, encoding='utf-8'))['samples']
    t0 = samples[0]['at']
    ts = [(x['at'] - t0) / 1000 for x in samples]
    want = [1.2, 2.6, 3.6, 6.0, 7.2, 9.4, 11.0, 12.8]
    ims = []
    for t in want:
        k = min(range(len(ts)), key=lambda j: abs(ts[j] - t))
        ims.append(Image.open(os.path.join(d, files[min(int(ts[k] * 15), len(files) - 1)])).crop((300, 0, 800, 520)))
    grid(ims, 4, (333, 347)).save(os.path.join(out, 'expressions-sheet.png'))

# 앉기: 발끝과 윗변 확대
fp = os.path.join(out, 'perch', 'frames.json')
d, files = composed('perch')
if os.path.exists(fp) and files:
    data = json.load(open(fp, encoding='utf-8'))
    area, samples = data['area'], data['samples']
    for k, s in enumerate(samples):
        if s['overlay'] and s['victim'] and abs(s['overlay']['y'] + s['overlay']['height'] - s['victim']['y']) < 40:
            fi = min(int((s['at'] - samples[0]['at']) / 1000 * 15), len(files) - 1)
            fx = s['overlay']['x'] - area['x'] + s['overlay']['width'] // 2
            fy = s['victim']['y'] - area['y']
            Image.open(os.path.join(d, files[fi])).crop((fx - 90, fy - 45, fx + 90, fy + 15)).resize((1080, 360), Image.LANCZOS).save(os.path.join(out, 'perch-ledge-zoom.png'))
            break

# 말풍선·말하기 버튼
def alpha_sheet(names, outname, cols, crop):
    ims = []
    for n in names:
        p = os.path.join(out, n + '.png')
        if os.path.exists(p):
            bg = Image.new('RGBA', Image.open(p).size, (214, 222, 214, 255))
            bg.alpha_composite(Image.open(p).convert('RGBA'))
            ims.append(bg.crop(crop))
    if ims:
        w, h = ims[0].size
        sheet = Image.new('RGB', (w * cols, h * ((len(ims) + cols - 1) // cols)))
        for k, im in enumerate(ims):
            sheet.paste(im.convert('RGB'), ((k % cols) * w, (k // cols) * h))
        sheet.save(os.path.join(out, outname))

alpha_sheet(['bubble-inside', 'bubble-left-flush', 'bubble-right-edge', 'bubble-top-edge', 'bubble-top-left', 'bubble-peek-right'], 'bubble-sheet.png', 3, (0, 0, 420, 330))
alpha_sheet(['talk-away', 'talk-near'], 'talk-sheet.png', 2, (0, 0, 420, 640))
