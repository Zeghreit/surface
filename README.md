# Surface

Surface — плагин-редактор изображений для **Kubik**: собственный канвас, базовые
инструменты Photoshop-уровня, слои и редактирование промптом через Gemini **Nano Banana**.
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

## Что умеет

- Открыть изображение (кнопка Open, drag&drop, Ctrl+O) — документ получает размер картинки;
  изображение можно добавить слоем (Add image as layer).
- Пустой канвас без файла: цвет канваса меняется в шапке или в Layers → Canvas;
  рисование идёт на слоях, слой можно добавить, скрыть, дублировать, удалить,
  переставить, слить вниз, изменить opacity и blend mode.
- Инструменты: Brush, Eraser, Paint bucket, Gradient, Line, Rectangle, Ellipse,
  Text, Move (слой или выделенные пиксели), Rectangular select, Eyedropper, Crop,
  Pan, Zoom. Shift ограничивает фигуры, `[`/`]` меняют размер кисти.
- Правки: Brightness / Contrast / Saturation / Hue / Blur с живым превью и Apply,
  быстрые Invert / Grayscale, Flip H/V и Rotate 90° для всего изображения.
- Undo/Redo (снимки состояния, до ~24 шагов), Copy/Cut/Paste выделения,
  Delete, Ctrl+A / Ctrl+D, стрелки двигают активный слой.
- Вставка изображения из буфера обмена (Ctrl+V / контекстное меню Paste):
  картинка из ОС добавляется **новым слоем** над активным, в натуральном
  размере по центру (крупнее документа — масштабируется до вписывания);
  несколько картинок — несколько слоёв. Если в буфере ОС нет картинки,
  Ctrl+V вставляет внутреннее скопированное выделение.
- Экспорт PNG / JPG / WebP с именем и качеством; сохранение/открытие проекта
  `.surface.json` со всеми слоями.
- Banana: промпт редактирует видимый композит (или генерирует картинку без
  прикрепления). Результат приходит **новым слоем** над активным; Ctrl+Z откатывает.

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

## AF HUB: точка интеграции

Surface уже экспортирует API на странице (`window.Surface`):

- `state` — документ (w/h, layers, active, ...);
- `newDocument(w, h, bg, image?, layerName?, pristine?)`,
  `openImageFromSrc(url, name?)`, `openImageFile(file)`,
  `addLayerFromImage(img, name, mode)` и `addImageLayerFile(file)`;
- `setCanvasColor(color, commit)`, `flattenToCanvas()`, `fitView()`,
  `renderAll/renderNow`, `undo/redo`, `applyCrop`, `applyText`, `runBanana`;
- `?image=<url>&name=<name>` — открыть картинку сразу при загрузке (same-origin / CORS);
- `?bridge=<url>` — адрес моста Banana (или поле Bridge в панели / localStorage).

Контракт будущего хоста: iframe `surface/index.html?image=...` (или свой статик-роут
`/surface/`), внутри — те же относительные `api/health` и `api/banana`; хост может
проксировать `/api/banana` на свой бэкенд. Редактор не хранит серверных зависимостей,
кроме этих двух JSON-роутов.

## Проверка

```bat
node tests\smoke_test.mjs
```

Тест сам поднимает `server.py --mock-banana` и headless Chrome по CDP (без npm-пакетов,
нужен Node 24 и Chrome; путь к Chrome — `CHROME_PATH`, python — `PYTHON`). Покрыты:
цвет канваса, кисть, слои/видимость/opacity/blend, фигуры, bucket, gradient,
pipette, выделение/Delete/Ctrl+D, Move, текст, Adjust, Rotate/Undo, Crop/Undo,
Banana edit + undo/redo, экспорт, открытие PNG и проекта, новый канвас и Banana
generate, мобильная шапка, отсутствие console errors. Скриншоты — `artifacts/`.

## Файлы

- `index.html` — самодостаточный редактор (генерится `build.py`);
- `src/index.template.html`, `src/surface.css`, `src/app.js` — исходники редактора;
- `build.py`, `serve.bat`, `run.bat` — сборка и запуск;
- `server.py`, `banana_worker.py` — локальный сервер и мост Gemini;
- `tokens-kubik.css` — копия токенов Kubik (`design-system/tokens.css`) для сверки;
- `tests/` — CDP smoke-тест.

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
