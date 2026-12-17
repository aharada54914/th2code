"""Localdive component test against an isolated application screenshot on stdin."""
from io import BytesIO
import json
import sys
import time

from PIL import Image
from localdive.grounding.grounder import VLMLocator, adapter_for
from localdive.interfaces import Shot
from localdive.providers.openai_compat import OpenAICompatBrain

image = Image.open(BytesIO(sys.stdin.buffer.read()))
model = "mertkayacs/deixis-4b:q4_k_m"
brain = OpenAICompatBrain("http://127.0.0.1:11487/v1", model)
locator = VLMLocator(brain, adapter_for("deixis"))
start = time.monotonic()
point = locator.locate(Shot(image, 1, (0, 0), 1), 'The button labeled "選択してプレビュー"')
print(json.dumps(dict(model=model, size=image.size, x=point.x, y=point.y,
                      found=point.found, elapsedMs=round(1000*(time.monotonic()-start)))))
