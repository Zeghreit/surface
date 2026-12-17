# Surface

Surface — плагин-редактор изображений для **Kubik**: собственный канвас, базовые
инструменты Photoshop-уровня, слои и редактирование промптом через Gemini **Nano Banana**.
С версии с Marks: цветная разметка концепта по частям, перенос marks в JSON/sidecar
и инструмент `split_by_masks` — генерация концепта каждой отдельной части по меткам.
UI собран на дизайн-коде Kubik (`design-system/tokens.css`): нулевые радиусы, один
срезанный угол, стеклянные панели, Archivo + Geist Mono, сигнальный `#ff5230`,
акцент меняется по группе инструмента.

Репозиторий отдельный от Kubik и AssetForge. Позже Surface встраивается в AF HUB.

**[Открыть →](https://zeghreit.github.io/surface/)** — статическая версия как Kubik
(редактор работает целиком; Banana на Pages offline, для неё нужен локальный `server.py`).

## Запуск из репозитория (как Kubik)

`index.html` в корне — самодостаточный один файл (как `kubik/index.html`), поэтому
репозиторий можно просто раздать статикой:

```bat
cd C:\Users\a.bodrov\Projects\surface
py -m http.server 8000 --bind 127.0.0.1
```

или двойным кликом `serve.bat`. Открыть `http://localhost:8000/` — редактор
работает целиком, без бэкенда. Так же файл кладётся на GitHub Pages / любой
статический хостинг (открывать `index.html` можно и напрямую с диска).

Исходники лежат в `src/` (`index.template.html`, `surface.css`, `app.js`);
`index.html` пересобирается командой `py build.py` (аналогично `design-system/_build.py`
в Kubik). Для правки одной строки можно менять и `index.html`, но канон — `src/` + build.

## Полный запуск с Banana

```bat
cd C:\Users\a.bodrov\Projects\surface
run.bat
```

или `py server.py`; откроется `http://127.0.0.1:8768/`. Опции: `--port 8770`, `--no-browser`,
`--mock-banana` (детерминированная картинка без сети, для тестов).

Если редактор открыт со статики (`python -m http.server`, GitHub Pages), Banana-панель
сама пробует локальный мост `http://127.0.0.1:8768/` (на localhost) или адрес из поля
**Bridge** в панели Banana / параметра `?bridge=http://127.0.0.1:8768/`. `server.py`
отдаёт CORS на `/api/*`, так что статическая копия может ходить в локальный мост.
Совсем без моста Banana будет offline — остальной редактор работает.

## Иконка на рабочем столе

Бренд-иконка Surface лежит в `assets/surface.ico` (16–256 px) и
`assets/surface.png` (512 px); исходник собирается `scripts/make_surface_icon.py`
(тёмная плитка со срезанным углом, оранжевая рамка `#ff5230`, лаймовая полоса
`#d9ff3d` — по фавикону и дизайн-коду Kubik).

`surface.vbs` — тихий лаунчер: запускает `py server.py --no-browser` скрыто (если
порт 8768 уже занят работающим Surface, лишний процесс просто выходит) и открывает
`http://127.0.0.1:8768/` в браузере. Ярлык **Surface** на рабочем столе создаётся
командой:

```bat
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\create_desktop_shortcut.ps1
```

Ярлык запускает `wscript.exe "…\surface.vbs"` с иконкой
`assets\surface.ico`. Пересобрать иконку: `py scripts\make_surface_icon.py`.

## Что умеет

- Открыть изображение (кнопка Open, drag&drop, Ctrl+O) — документ получает размер картинки;
  изображение можно добавить слоем (Add image as layer).
- Пустой канвас без файла: цвет канваса меняется в шапке или в Layers → Canvas;
  рисование идёт на слоях, слой можно добавить, скрыть, дублировать, удалить,
  переставить, слить вниз, изменить opacity и blend mode.
- Инструменты: Brush, Eraser, Paint bucket, Gradient, Line, Rectangle, Ellipse,
  Text, Move (слой или выделенные пиксели), Rectangular select, Eyedropper, Crop,
  Pan, Zoom, **Marks** (цветная разметка частей, клавиша `K`). Shift ограничивает фигуры,
  `[`/`]` меняют размер кисти. **Pen pressure** для стилуса (`pointerType === 'pen'`):
  давление меняет размер кисти Brush и Eraser по ходу штриха (плавная интерполяция
  между событиями, кривая `0.12 + 0.88·p^0.75`), текущее давление показывается в
  статусбаре; галочка **Pen pressure** в опциях отключает реакцию, мышь и touch
  рисуют выбранным размером как раньше.
- Правки: Brightness / Contrast / Saturation / Hue / Blur с живым превью и Apply,
  быстрые Invert / Grayscale, Flip H/V и Rotate 90° для всего изображения.
- Undo/Redo (снимки состояния, до ~80 шагов; шаги Marks лёгкие — только точки),
  Copy/Cut/Paste выделения,
  Delete, Ctrl+A / Ctrl+D, стрелки двигают активный слой.
- Вставка изображения из буфера обмена: **Ctrl+V**, пункт меню
  **Paste image from clipboard** или кнопка с буфером в Layers. Картинка из ОС
  добавляется **новым слоем** над активным, в натуральном размере по центру
  (крупнее документа — масштабируется до вписывания); несколько картинок —
  несколько слоёв. Поддержаны image-файлы (в том числе с пустым MIME), HTML-only
  буфер с `<img src>` (включая `data:`) и явное чтение через
  `navigator.clipboard.read()` (нужно разрешение браузера; Ctrl+V внутри
  текстового поля с картинкой без текста тоже вставляет слой). Если в буфере ОС
  нет картинки, Ctrl+V вставляет внутреннее скопированное выделение.
- Экспорт PNG / JPG / WebP с именем и качеством; сохранение/открытие проекта
  `.surface.json` со всеми слоями.
- Banana: промпт редактирует видимый композит (или генерирует картинку без
  прикрепления). Результат приходит **новым слоем** над активным; Ctrl+Z откатывает.
- Marks / Split by masks: цветные точки поверх концепта, группы-части с
  переименованием/перекраской, перетаскивание и удаление точек, показ/скрытие,
  лупа и перекрестие, Undo/Redo, JSON-экспорт/импорт, sidecar рядом с картинкой;
  кнопка **Split by masks…** показывает план и промпты и только по подтверждению
  генерирует по одному изолированному концепту на часть (см. ниже).

## Banana (Gemini · Nano Banana)

`server.py` отдаёт `GET /api/health` и `POST /api/banana` (`{prompt, image?}` →
`{ok, image: dataURL}`). Режим выбирается `SURFACE_BANANA=auto|assetforge|gemini-api|mock`
(по умолчанию `auto`):

1. **assetforge** — основной путь на этой машине: вызывает штатный
   `assetforge.providers.gemini.generate` в отдельном процессе (`banana_worker.py`),
   через залогиненную веб-сессию Gemini в AF Chrome (профиль AssetForge, порт 9333).
   Нужен соседний checkout `C:\Users\a.bodrov\Projects\assetforge` или
   `SURFACE_ASSETFORGE_DIR=<путь>`. Рабочий python ищется как stock Python
   (`%LOCALAPPDATA%\Programs\Python\Python312\python.exe`) + site-packages AF venv;
   можно задать `SURFACE_BANANA_PY`. Промпт-правка идёт в текущий чат Gemini
   (`new_chat=False`), чтобы не плодить чаты. **Не запускайте Banana одновременно
   с агентом, который уже управляет тем же AF Chrome** — одна сессия браузера.
2. **gemini-api** — если задан `GEMINI_API_KEY` или `GOOGLE_API_KEY`, прямой вызов
   `generateContent` к `SURFACE_GEMINI_MODEL` (по умолчанию `gemini-2.5-flash-image`,
   Nano Banana). Ключ можно положить в `.env` рядом с `server.py` (файл gitignored).
3. **mock** — `--mock-banana` / `SURFACE_BANANA=mock`: тестовая шахматная PNG.

Таймаут запроса к Gemini — до 10 минут (AF-провайдер по умолчанию ждёт 5 минут).

`banana_worker.py` перед запуском Playwright выбирает рабочий Node: системный
`node` (или `SURFACE_NODE_EXE` / `PLAYWRIGHT_NODEJS_PATH`) либо, если его нет,
копирует встроенный `playwright/driver/node.exe` в
`%LOCALAPPDATA%\Surface\playwright-node.exe` и использует копию. Это обходит
`EPERM: mkdtemp ... playwright-artifacts-XXXXXX`, который появляется, если
встроенный `node.exe` в `.venv` AssetForge получил битые ACL/запреты при
переносе папок (проверка `_node_usable` реально создаёт и удаляет temp-каталог).

## Marks: цветная разметка частей

Режим **Marks** (`K` или кнопка с меткой в левом рельсе) кладёт поверх картинки
слой маркеров, не попадающий в пиксели документа:

- палитра из 10 цветов: `#39ff14`, `#00e5ff`, `#ff4dd8`, `#ffe14d`, `#ff5a2a`,
  `#ff2e2e`, `#4d7cff`, `#ffffff`, `#b06cff`, `#a0ffc8`; **один цвет = одна часть**
  (группа), точки одного цвета накапливаются в одну группу;
- клик по картинке добавляет точку в активную группу (или создаёт группу для
  выбранного цвета), перетаскивание двигает точку, ПКМ или Delete/Backspace
  удаляет точку под курсором/выделенную, стрелки сдвигают выделенную точку на
  1 px (Shift — 10 px);
- группу можно переименовать (поле Label), перекрасить (только в свободный цвет),
  очистить (Clear points) или удалить; пустой label подставляется как цвет/id;
- Show/Hide скрывает/показывает маркеры (при скрытых маркерах клики по картинке
  не добавляют точки); зум колесом и панорама Space+drag работают как обычно;
  при наведении в режиме Marks видны перекрестие и **лупа** 160×160;
- Undo/Redo откатывают/повторяют добавление, перетаскивание, удаление и правку
  групп (шаги Marks хранятся лёгкими снимками, без копирования слоёв);
- маркеры живут отдельно от изображения: `flattenToCanvas()`, Save/Export и
  проект `.surface.json` не прожигают их в картинку; открытие другой картинки
  сбрасывает marks (и эмитит `null`), а `setMarks()` загружает их обратно;
- Export при наличии marks показывает чекбокс «Also save marks sidecar» и
  скачивает `<export_name>.marks.json` рядом с экспортированной картинкой.

### Канонический формат marks (v1)

```json
{
  "version": 1,
  "image": "concept.png",
  "width": 1024,
  "height": 1536,
  "groups": [
    { "id": "g1", "color": "#39ff14", "label": "head",
      "points": [[0.512, 0.061], [0.49, 0.08]] },
    { "id": "g2", "color": "#00e5ff", "label": "",
      "points": [[0.51, 0.47]] }
  ]
}
```

`points` нормализованы в `0..1` относительно изображения `width×height` и
округляются до 4 знаков; `label` может быть пустым. Если точек нет,
`getMarks()` возвращает `null`. Sidecar для `<dir>/<stem>.<ext>` —
`<dir>/<stem>.marks.json` (`<image_stem>.marks.json`). Загрузка терпит UTF-8 BOM.
Хелперы канонизации/поиска sidecar: `surface_marks.py` (`validate_marks`,
`load_marks`, `save_marks_sidecar`, `load_marks_sidecar`, `slugify`).

### JS API (`window.Surface`) и события

- `getMarks()` → канонический marks-объект или `null`, если точек нет;
- `setMarks(marks)` — принять канонический объект (или JSON-строку), нормализовать,
  обновить UI/историю, эмитить изменения; возвращает `getMarks()`;
- `clearMarks()` — очистить marks, вернуть `null` (событие тоже с `null`);
- `onMarksChange(cb)` → функция отписки; `cb(marks|null)` вызывается при любом
  изменении marks (add/move/delete/rename/recolor/clear/setMarks/undo/redo);
- `window` также получает `CustomEvent('surface:marks-change', { detail: marks|null })`;
- `downloadMarksJson()`, `importMarksFile(file)`, `saveMarksSidecar(imagePath?)`
  (POST `/api/marks/save`), `loadMarksSidecar(imagePath?)` (GET `/api/marks/load`),
  `openSplitDialog()`, `updateMarksUI()`;
- `openImageFromSrc(url, name?)` и `openImageFile(file)` сбрасывают marks на
  новом документе; сценарий HUB для edited-image:
  `await openImageFromSrc(editedUrl, 'edited.png'); setMarks(marks);`
  (marks рисуются в координатах текущего документа);
- состояние режима: `state.marks`, `state.marksVisible`, `state.marksColor`,
  `state.activeGroupId`; слои/канвас — как раньше. Crop/Flip/Rotate
  трансформируют нормализованные точки и `width/height` marks.

Серверные роуты marks (CORS как у остальных `/api/*`):

- `POST /api/marks/save` `{ image: "<путь к картинке>", marks }` →
  `{ ok, path, image, marks }` — пишет `<stem>.marks.json` рядом с картинкой;
  поддерживается `{ out_dir, name, marks }`, если картинка ещё не создана;
- `GET /api/marks/load?image=<путь>` → `{ ok, image, sidecar, marks }` или 404,
  если sidecar отсутствует. Пути понимают абсолютные, относительные от корня
  Surface и `/output/...` из AssetForge.

Кнопки панели Marks: **Save JSON** (download `<stem>.marks.json`), **Load JSON**
(импорт файла), **Sidecar** (сохранить через сервер рядом с известной картинкой),
**Clear all**, **Hide/Show markers**.

## Split by masks

Отдельный публичный инструмент `split_by_masks` (Python-функция + CLI + HTTP-роут
`POST /api/split_by_masks`) по marks генерирует концепт каждой части за **один
ответ** навыка Gemini `@af-slicer`:

- группирует точки по `color`/`id` (один цвет = одна часть; дубли цветов/id
  сливаются);
- **skip-маркер — кружок с крестиком:** в палитре Marks есть отдельный
  swatch (круг с X, `kind:"skip"`, служебный цвет `#000000`). Им отмечают
  части, которые **не надо генерировать**: в overlay попадает сам символ
  кружка с крестиком и строка легенды `X = skip - do not generate`, а в
  `parts`/маску такая группа не входит. В marks JSON `kind:"skip"`
  сохраняется (Surface и Hub `surface_marks.validate_marks` его не теряют);
  если у части есть и цветная точка, и skip-маркер, побеждает skip;
- отправляет в **один новый чат** overlay (исходный концепт + цветные метки
  выбранных групп + легенда) и ровно промпт
  **`Make color mask of parts marked by dots.`** с навыком `@af-slicer`, моделью
  Neon и включённым разделом «Создание изображений»; ожидается `1 + N` картинок
  (`N` — число выбранных частей);
- навык в **одном ответе** сначала делает плоскую цветную маску (каждый
  помеченный регион залит цветом точки, фон чёрный), а затем сам генерирует все
  части из маски по одной — одна часть = одно изображение. Никаких
  `go on`/`next` и никаких follow-up сообщений больше нет: весь запрос — один
  вызов Gemini;
- Python сохраняет первую картинку как маску (`<stem>_mask_01.png`) и проверяет
  её пиксели/цвета (`coverage`, `bbox`, площадь регионов в `mask.parts`), а
  остальные картинки по порядку раскладывает по выбранным группам
  (`<stem>_<slug(label)>_01.png`). Если картинок меньше, чем частей, недостающие
  части получают `error` («no image generated for this part»), лишние
  игнорируются;
- **правка части в Gemini (17-12):** ответ бриджа/провайдера теперь несёт
  `url` чата; split сохраняет его в `gemini_url` результата и каждой части
  (`part.gemini_url`). Двойной клик по миниатюре сгенерированной части в плане
  открывает этот чат Gemini в новой вкладке — там можно нажать «Изменить» под
  картинкой; кнопка **Update** в ячейке части вызывает
  `/api/split_part_refresh`, который через `banana_worker` (`fetch_url` →
  `gemini.fetch_latest_image`) открывает тот же чат, берёт **последнюю**
  картинку ответа (результат правки) и перезаписывает файл части, после чего
  Surface обновляет миниатюру. Если URL у старого плана нет — показывается
  подсказка перегенерировать часть;
- все правила (весь регион цвета, порядок по легенде, изоляция части, только
  правая часть из симметричной пары, волосы без пустоты с внутренней стороны,
  стиль/фон/запрет текста, а также пропуск частей с кружком-крестиком — не
  включать их в маску и не генерировать) лежат в навыке `@af-slicer`; ответ
  навыка — только изображения, без таблиц и описаний;
- **повтор и проверка:** запрос к Gemini идёт с `retries=3, validate="image"` и
  `expect=1+N`. Если картинки нет, она не читается/меньше 128 px/однотонная или
  пришло меньше `N+1` изображений, worker нажимает **иконку Retry в Gemini** под
  последним ответом и ждёт весь набор снова — до 3 повторов. Если после трёх
  повторов набор неполный, запрос завершается ошибкой;
- **модель и инструмент:** bridge/worker передаёт `model="Neon"` и
  `skill="af-slicer"`; `gemini.generate` проверяет кнопку режима (выбирает Neon,
  если нужно) и включает раздел «Создание изображений», если плашки
  `Отменить выбор: Изображения` ещё нет;
- вызывает существующий мост Surface Banana (`server.banana_edit`, теперь
  возвращает список `images`), ключи/режим те же:
  `SURFACE_BANANA=auto|assetforge|gemini-api|mock`;
- пишет PNG маски (`<image_stem>_mask_01.png`) и PNG по частям:
  `<image_stem>_<slug(label)>_01.<ext>`; `slug` — ASCII lower + `_`, кириллица
  транслитерируется, пустой label даёт цвет/id; при коллизии без `force` берётся
  следующий свободный `_NN`, существующие файлы не перезаписываются;
  `force=true` перезаписывает `_01`;
- `dry_run=True` возвращает план/`bbox`/планируемые пути **без создания файлов и
  без генерации**; `part["prompt"]` пустой — дополнительных промптов нет,
  `mask_prompt` содержит единственную команду;
- `part_ids=[...]` ограничивает и overlay/легенду, и картинки выбранными
  группами. Это использует UI: **Retry**/ **Redo** одной части — это ещё один
  одноразовый запрос только с этой группой (маска + одна часть; при Redo старый
  файл остаётся до успеха и новый получает `_02`); **Retry failed parts**
  отправляет все недостающие части одним запросом; **Generate parts** —
  все части одним запросом;
- `timeout_s` — таймаут всего запроса (по умолчанию
  `SURFACE_SPLIT_PART_TIMEOUT_S` или **240 с**; `banana_worker` получает
  `timeout_ms`);
- `cancel_event` (threading.Event) и `proc_hook` — кооперативная отмена:
  сервер регистрирует процесс текущего `banana_worker`, по
  `POST /api/split_cancel {task_id}` выставляет event и убивает worker; UI Cancel
  и закрытие диалога вызывают этот роут;
- `cost`: для `dry_run`/mock — `known=true, credits=0`; для реального Gemini —
  `known=false, credits=null` с пояснением.

Сигнатура Python:

```python
from split_by_masks import split_by_masks
result = split_by_masks(
    image="concept.png",        # путь к исходному концепту
    marks=None,                 # dict, путь к JSON или None -> <stem>.marks.json
    out_dir=None,               # None -> папка картинки
    style_prompt="", extra_prompt="",
    model=None, options=None,
    dry_run=False, force=False,
    part_ids=None,              # None = все части; [id, ...] = только выбранные
    timeout_s=None,             # None -> env SURFACE_SPLIT_PART_TIMEOUT_S или 240
    cancel_event=None,          # threading.Event для рабочей отмены
    proc_hook=None,             # server передаёт сюда Popen воркера для kill
)
```

Параметры `phase`, `follow_up`, `command`, `consume`, `mask_bbox` оставлены в
сигнатуре только для совместимости старых вызовов и не используются в новом
протоколе (исключение: `phase="mask"` возвращает только маску после того же
одноразового запроса; UI его больше не вызывает).

Контракт результата:

```json
{
  "ok": true, "tool": "split_by_masks", "version": "1.0",
  "image": "C:/.../concept.png", "out_dir": "C:/.../parts",
  "dry_run": false, "force": false, "model": null, "options": {},
  "part_timeout_s": 240.0,
  "phase": "all", "mask_prompt": "Make color mask of parts marked by dots.",
  "mask": { "path": "C:/.../parts/concept_mask_01.png", "coverage": 0.31,
            "width": 1024, "height": 1024,
            "parts": { "g1": { "pixels": 8700, "ratio": 0.08, "missing": false,
                                "bbox": [0.42, 0.05, 0.61, 0.19],
                                "bbox_pixels": [420, 60, 610, 190] } } },
  "parts": [
    { "id": "g1", "label": "head", "slug": "head", "color": "#39ff14",
      "points": [[0.512, 0.061]], "prompt": "",
      "images": ["C:/.../parts/concept_head_01.png"],
      "bbox": [420, 60, 610, 190], "mask_bbox": [0.42, 0.05, 0.61, 0.19],
      "target": "C:/.../parts/concept_head_01.png" }
  ],
  "errors": [],
  "cost": { "known": false, "credits": null, "mode": "assetforge", "note": "..." }
}
```

`bbox` — пиксельный bbox региона маски или bbox точек; `mask.parts` содержит
нормализованный `bbox` и пиксельный `bbox_pixels`. В серверном ответе при
`want_data: true` у частей есть `images_data`, а у маски — `data_url`.

CLI:

```bat
py split_by_masks.py --image concept.png --marks concept.marks.json --dry-run
py split_by_masks.py --image concept.png --marks concept.marks.json --out-dir parts --mock
py split_by_masks.py --image concept.png --out-dir parts --force --json-out result.json
py split_by_masks.py --image concept.png --out-dir parts --part-ids g1 --timeout-s 240
```

Флаги: `--style-prompt`, `--extra-prompt`, `--model`, `--options '<json>'`,
`--dry-run`, `--force`, `--mock`, `--part-ids g1,g2`, `--timeout-s 240`,
`--json-out`. Код выхода 0 при `ok=true`, 1 при ошибке; stdout — JSON.

HTTP (`server.py`):

`POST /api/split_by_masks` принимает `{ image, marks, imageName?, out_dir?,
style_prompt?, extra_prompt?, model?, options?, dry_run?, force?, want_data?,
part_ids?, timeout_s?, task_id? }`; старые `follow_up`/`phase`/`command`/
`consume`/`mask_bbox` игнорируются. `image` может быть путём к файлу или data URL
(UI передаёт композит без маркеров); для data URL без `out_dir` результаты по
умолчанию идут в `out/split/<stem>/` внутри Surface. `out_dir` относительно
корня Surface. `POST /api/split_cancel { task_id }` прерывает активную генерацию:
выставляет cancel-event и убивает текущий worker-процесс; ответ
`{ok, cancelled, task_id}`.

В интерфейсе Surface кнопка **Split by masks…** сначала делает `dry_run` и
показывает план: легенду, цвет/метки, bbox, планируемые пути и единственный
setup-промпт `Make color mask of parts marked by dots.` (у частей отдельных
промптов нет). Генерация запускается кнопкой **Generate parts**: UI отправляет
**один** запрос `POST /api/split_by_masks` со всеми выбранными `part_ids`; в
новом чате Gemini создаёт маску и все части подряд. В плане видны статус
(pending / generating / done / error), таймер и превью. Недостающие части
получают **Retry** (ещё один одноразовый запрос только с этой группой) и при
успехе сохраняются; у готовой части есть **Redo** (новый чат + маска + только
эта часть, новый файл `_02`; при ошибке старая картинка остаётся). Общая
**Retry failed parts** отправляет все недостающие части одним запросом.
**Cancel** прерывает worker через `/api/split_cancel`; закрытие диалога во время
генерации тоже отменяет задачу.

План и сгенерированные части не теряются при сворачивании/закрытии окна:
**Minimize** оставляет внизу плавающую панель `Split by masks · N/M part(s)` с
кнопками **Restore** и **Apply parts** (если Surface встроен в Hub); после
**Restore** — тот же план со статусами и превью, без повторного `dry_run`.
Обычное закрытие (Cancel/клик мимо/повторное открытие кнопкой Split by masks)
тоже сохраняет план, пока не изменились marks или исходная картинка;
**Re-plan** сбрасывает его явно.

У каждой готовой части есть **Edit**: она открывается прямо в Surface с
плашкой `Editing generated part: …`; **Save part** записывает отредактированный
PNG обратно в файл этой части через `POST /api/split_part_save` (в Hub —
`/surface/api/split_part_save`, только файлы под `_hub/surface_split/`) и
возвращает исходный документ с marks и тем же планом Split; **Back to split**
возвращает без сохранения. В Hub кнопка **Apply parts** живёт внутри окна
Split by masks (и в мини-панели) и показывает число не применённых частей;
Surface запрашивает это состояние у родителя через `postMessage`
(`surface-host-request` / `surface-split-apply`), а Hub отвечает
`surface-host-state`. Платные вызовы в тестах не выполняются — только mock.

## AF HUB: точка интеграции

Surface уже экспортирует API на странице (`window.Surface`):

- `state` — документ (w/h, layers, active, ...);
- `newDocument(w, h, bg, image?, layerName?, pristine?)`,
  `openImageFromSrc(url, name?)`, `openImageFile(file)`,
  `addLayerFromImage(img, name, mode)` и `addImageLayerFile(file)`;
- `setCanvasColor(color, commit)`, `flattenToCanvas()`, `fitView()`,
  `renderAll/renderNow`, `undo/redo`, `applyCrop`, `applyText`, `runBanana`;
- marks: `getMarks()`, `setMarks(marks)`, `clearMarks()`, `onMarksChange(cb)`,
  `downloadMarksJson()`, `importMarksFile(file)`, `saveMarksSidecar(imagePath?)`,
  `loadMarksSidecar(imagePath?)`, `openSplitDialog()`; событие
  `surface:marks-change` (см. раздел Marks);
- буфер: `pasteImageFiles(files)`, `pasteFromClipboard()` (async, читает
  `navigator.clipboard.read()`; при отказе в разрешении возвращает 0);
- `?image=<url>&name=<name>` — открыть картинку сразу при загрузке (same-origin / CORS);
- `?bridge=<url>` — адрес моста Banana (или поле Bridge в панели / localStorage).

Контракт будущего хоста: iframe `surface/index.html?image=...` (или свой статик-роут
`/surface/`), внутри — те же относительные `api/health`, `api/banana`,
`api/marks/save`, `api/marks/load`, `api/split_by_masks`, `api/split_cancel`; хост может проксировать
их на свой бэкенд (для split_by_masks есть самостоятельная Python-функция/CLI).
Редактор не хранит серверных зависимостей, кроме этих JSON-роутов; marks
сохраняются хостом через `getMarks()`/sidecar или экспорт проекта.

## Проверка

```bat
node tests\smoke_test.mjs
node tests\paste_test.mjs
node tests\pressure_test.mjs
node tests\marks_test.mjs
py tests\split_masks_check.py
```

Тест сам поднимает `server.py --mock-banana` и headless Chrome по CDP (без npm-пакетов,
нужен Node 24 и Chrome; путь к Chrome — `CHROME_PATH`, python — `PYTHON`). Покрыты:
цвет канваса, кисть, слои/видимость/opacity/blend, фигуры, bucket, gradient,
pipette, выделение/Delete/Ctrl+D, Move, текст, Adjust, Rotate/Undo, Crop/Undo,
Banana edit + undo/redo, экспорт, открытие PNG и проекта, новый канвас и Banana
generate, мобильная шапка, отсутствие console errors. Скриншоты — `artifacts/`.

`marks_test.mjs` поднимает `server.py --mock-banana` и Chrome, проверяет Marks UI
и API: палитру/группы, нормализацию координат, переименование, перетаскивание,
ПКМ/Delete, Undo/Redo, Show/Hide, лупу, события/отписку, `setMarks/clearMarks`,
экспортный чекбокс sidecar, dry-run плана Split by masks и mock-генерацию через
`/api/split_by_masks` одним одноразовым запросом (`part_ids`, `task_id`), без
follow-up промптов; персональный Retry упавшей части, Redo, отмену через `/api/split_cancel`,
sidecar HTTP-роуты, сценарий edited-image; скриншоты —
`artifacts/surface_marks.png`, `artifacts/surface_split_dialog.png`,
`artifacts/surface_split_retry.png`.

`paste_test.mjs` проверяет вставку из буфера: файл с пустым MIME, HTML-only
`<img src="data:...">`, кнопку `Paste image from clipboard` через
`navigator.clipboard.read()`, картинку без текста в текстовом поле, обычный
текстовый Ctrl+V (не должен добавлять слой) и toast для пустого буфера.

`pressure_test.mjs` проверяет стилус синтетическими `PointerEvent` с
`pointerType='pen'` и разным `pressure`: толщина штриха растёт от лёгкого нажатия
к сильному, мышь/touch игнорируют давление, галочка Pen pressure выключает
реакцию, статусбар показывает давление и сбрасывается после pointerup, Eraser
тоже реагирует на давление.

`split_masks_check.py` проверяет Python-функцию и CLI без браузера: канонизацию,
группировку по цвету, кириллический slug, sidecar, `dry_run` без файлов, mock-
генерацию, одноразовый запрос (один новый чат + overlay, маска и все части в
одном ответе, `expect=1+N`), `part_ids`/
`timeout_s`, имена `_01`/`_02`, `force`, частичный ответ, пустые marks,
промпт/overlay, отмену по cancel-event и
убийство worker-процесса через `/api/split_cancel`-ядро.

## Файлы

- `index.html` — самодостаточный редактор (генерится `build.py`);
- `src/index.template.html`, `src/surface.css`, `src/app.js` — исходники редактора;
- `build.py`, `serve.bat`, `run.bat` — сборка и запуск;
- `server.py`, `banana_worker.py` — локальный сервер и мост Gemini;
- `surface.vbs`, `assets/surface.ico`, `assets/surface.png`,
  `scripts/make_surface_icon.py`, `scripts/create_desktop_shortcut.ps1` — тихий
  лаунчер, бренд-иконка и установка ярлыка на рабочий стол;
- `surface_marks.py` — канонизация marks v1, slugify, чтение/запись sidecar;
- `split_by_masks.py` — публичная Python-функция/CLI split_by_masks (Pillow +
  существующий Banana-мост);
- `tokens-kubik.css` — копия токенов Kubik (`design-system/tokens.css`) для сверки;
- `tests/` — CDP smoke/marks-тесты и Python-проверка split_by_masks.

## Ограничения v0.1

- Текстовый инструмент растрирует текст в активный слой (текстовых слоёв с
  повторным редактированием пока нет).
- Выделение прямоугольное; Copy/Paste выделения работает внутри редактора;
  картинка из ОС вставляется новым слоем (Ctrl+V / Paste).
- Flip/Rotate применяются ко всему изображению; Crop необратим на слоях после
  применения, но откатывается Undo.
- Banana-результат вписывается в документ по `contain` (пропорции Gemini могут
  не совпасть с канвасом); генерация без attach на пустом документе подменяет
  документ размером картинки.
- Marks не загружаются с диска автоматически при открытии локального файла
  (браузер не отдаёт путь): используйте Load JSON, `setMarks()`,
  `loadMarksSidecar(path)` или `?image=` + sidecar. Sidecar пишется только при
  известном серверном пути к картинке; для локального файла Export/ Save JSON
  даёт `<stem>.marks.json` скачиванием.
- `split_by_masks` — это генерация через Gemini/Banana: она может тратить
  кредиты/квоту и по качеству зависит от модели; реальные вызовы в этой сессии
  не проверялись (проверены mock-мост, структура/промпты, multi-turn флаги и
  отмена через убийство тестового worker-процесса). `dry_run` не пишет файлов;
  при отказе одной части остальные сохраняются, но общий `ok=false`.
- Маркеры привязаны к нормализованным координатам текущего документа; при
  открытии другой картинки они сбрасываются. Большие изображения в пределах
  текущего лимита сервера `MAX_BODY` (~64 МБ) передаются в data URL.
- Явная вставка кнопкой/пунктом меню и fallback `navigator.clipboard.read()`
  требуют разрешения браузера на чтение буфера (Chrome спросит один раз);
  Ctrl+V с image-файлом в буфере работает без разрешения.
- Проверка части (`validate="image"`) базовая: файл читается, размер ≥128 px,
  изображение не однотонное; семантическое совпадение с маской/исходником
  проверяется визуально/QA-гейтом, а не этим правилом.
- Чувствительность стилуса влияет на **размер** кисти/ластика; прозрачность и
  hardness остаются заданными слайдерами. Давление учитывается для
  `pointerType === 'pen'` (не для мыши/touch); если устройство сообщает
  `pressure=0` на контакте, берётся значение по умолчанию 0.5.
