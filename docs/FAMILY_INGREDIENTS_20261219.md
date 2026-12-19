# Изображения и состав семейного меню · 19 декабря 2026 года

[Семейное меню](https://dishfinder.ru/family-menu/) · [События](ANALYTICS_CONTRACT.md) · [Предыдущий выпуск](FAMILY_MENU_FIX_20261219.md)

## Что изменилось

В исключениях и домашних запасах на сайте, в Telegram и в MAX используются одни и те же 35 изображений. У минтая отдельная фотографическая иллюстрация белого филе. У 11 продуктов вместо схем теперь предметные изображения. Общий фильтр «Рыба» в других разделах не менялся. Для неизвестного ингредиента исключена подстановка случайного овоща. Тест проверяет наличие отдельного WebP для каждого ингредиента семейного меню.

Расписание показывает завтраки, обеды и ужины раздельно. Число разных блюд считается по идентификаторам рецептов на неделю, только для положительного числа порций. Повторы и число людей не увеличивают показатель. Он пересчитывается при изменении меню. В наборе на дату выпуска 60 рецептов, в том числе 18 запасных. Состав доступных блюд зависит от магазина, техники и ограничений. На полный день предусмотрен 21 приём пищи за неделю. Это число мест в расписании. Подбор, цены, приём оплаты и выдача меню остались прежними.

## Проверки

- 89 тестов семейного меню без ошибок или пропусков. Покрыты повтор одного блюда, отключённые приёмы пищи, учёт порций, изображения, пересчёт, ошибки и подтверждение оплаты.
- В браузерах WebKit при ширине 320 пикселей и Chromium при 390 пикселях проверены загрузка всех 35 изображений, отсутствие горизонтальной прокрутки, повтор после недоступности каталога и выход к оплате с расчётом. Выбор только ужинов для четырёх человек даёт семь разных блюд в контрольном примере. Контрольные цены зафиксированы на 19 декабря. Ошибки загрузки моделируются в браузере. Внешние отправки и заказы перехвачены.
- В интерфейсе мини-приложений с локальным окружением Telegram и MAX прошли путь от анкеты до недели и замены. События `family_plan` и `family_generate` завершились по одному разу, когда результат стал виден. Проверено на уровне веб-интерфейсов, без реальных платежей и без тестирования на физических телефонах.

## Загрузка изображений

После первого выпуска серия из семи быстрых запусков в отдельных браузерных контекстах завершилась HTTP 429. Запросы к `ingredients-v5` учитывались в общем лимите вместо существующего лимита фотографий. Тест в `test/web-catalog.test.js` воспроизвёл ошибку до исправления. При повторном прогоне 96 запросов к изображению версии 4 и 96 к версии 5 прошли, а каталог оставался доступен. Изменена только категория для GET статических изображений этой версии. Порог для действий, API и оформления заказа сохранён.

После исправления на публичном сайте последовательно прошли семь сценариев WebKit и Chromium, включая пересчёт с действующим каталогом, возврат из несовместимых ограничений, повторную загрузку и выбор каждого мессенджера. При согласии в каждом из двух сценариев перехвачены три цели Метрики, при отказе обращений не было. Отказ при открытии оплаты моделировался ответом 503. Платёж не создавался.

## Выход в рабочую версию

- Версия изображений и подписей `1f7a3e51d0fea61303ab4c8637728d517be4ce8d`. Тестовый архив `7a03503656f02e0af441ffbf5fb59f867517f6ec60f2f5959224fa93a3e170f9`. После выпуска во всех шести контейнерах сверено по 1 436 файлов общих каталогов `src` и `public`. SHA-256 `ccd0575ba8fa0ae037e0ca8a194ae438fac74942f7f87d7743f03eab6496e033`.
- Версия с исправлением лимита `b13b2a271a7388d1c32712c762bd2ca8d7f2499f`. Тестовый архив `596d547992107b54075338c8eddeb4be4f59bd45bb2e66bbc24f7bd28180bf47`. Версия работает в тестовом Telegram, в основном Telegram с сайтом и в MAX. После завершения второго выпуска в 12:22 мск сверены те же 1 436 файлов по отсортированным именам с нулевым разделителем перед байтами файла. Общий SHA-256 `1b8c3154fbbf66f72847169056a0a8578242deb98cffc414cb159dee2cd86dc4` совпал с Git во всех шести контейнерах.
- В каждом выпуске локально прошли 1 408 тестов, на тестовом сервере 1 396, на сервере MAX 1 402. В каждом прогоне три пропуска, ошибок нет. Подписанные проверки MAX подтвердили 13 магазинов в обоих режимах. Успешна проверка `bash deploy/retention.sh --check-all`. На 12:22 мск свободно около 4,95 ГиБ. Перед следующим выпуском проверить место с учётом порога 6 ГиБ после загрузки архива.

## Хранение резервных копий

На компьютере владельца в `%LOCALAPPDATA%\RecipeBot\release-archives\20261219\family-fix\` размещены старые неактивные образы `main` (тег `before-git-20261218T180609Z`) и `max` (тег `before-max-20261218T180732Z`). В каждом архиве проверены 19 объектов и соответствие тега. Перед освобождением места повторно сверены SHA-256 пяти файлов и манифеста на компьютере, состояние работающих контейнеров и наличие предыдущей версии на сервере. Инструкции для восстановления и манифесты также оставлены в одноимённых подкаталогах `/root/df-family-fix-20261219/`. Настройки, ключи и базы не переносились.

В подкаталоге `previous-set` сохранены ещё три неактивных образа с тегами `before-parity-20261219T074935Z`, `before-git-20261219T080134Z` и `before-max-20261219T080318Z`. Сверены 31 объект, три тега, манифест и контрольные суммы файлов. Два самых старых архива исходников тестового и два архива основного приложения перенесены в `%LOCALAPPDATA%\RecipeBot\release-archives\20261219\family-photos\sources-test` и `sources-main`. Для каждого архива сверены SHA-256 на сервере и локально. На сервере оставлены по две последние копии исходников обоих приложений и инструкции в `/root/df-family-photos-20261219/`.

## Изображения

Встроенный генератор изображений, один исходный лист из 12 ячеек. Итоговые файлы находятся в [public/assets/filters/ingredients-v5](../public/assets/filters/ingredients-v5). Каждый квадрат 362 × 362 пикселя, формат WebP. Порядок в строках слева направо.

1. `pepper.webp`, `broccoli.webp`, `cauliflower.webp`, `pumpkin.webp`.
2. `spinach.webp`, `pollock.webp`, `oats.webp`, `bread.webp`.
3. `sour-cream.webp`, `flour.webp`, `sunflower-oil.webp`, `salt.webp`.

<details>
<summary>Запрос для генератора</summary>

```text
Use case: product-mockup. Make ONE cohesive, precision-aligned photographic ingredient sprite sheet for the Russian family meal planner, a single 4:3 landscape image, 4 equal columns by 3 equal rows of square cells, all cells exactly flush with each other, no grid marks. This is a production UI asset which will be displayed one square at a time. Uniform seamless very pale grey lavender (#f0eef7) studio floor across entire sheet. Full-bleed color, no text, no icons, no labels, no numbers, no shadows from neighboring cells, no borders, no cards, no rounded corners. Clean, highly photorealistic fresh grocery catalog photography on a pale cool studio surface. Soft daylight from top left, soft close grey contact shadows at bottom right. Camera at 35 degrees above product, natural food textures. Each product group is alone and centered in its own identical invisible square with a narrow but unmistakable clear margin on ALL sides. Group fills 78 to 84 percent of its cell's width OR height, products completely uncropped. Strong identifiable silhouettes for small 48px thumbnails.
Strict arrangement: the centers are x 12.5%,37.5%,62.5%,87.5% and y 16.7%,50%,83.3%.
Top row left to right: 1. a glossy whole bright red sweet bell pepper, green stem and one red half showing a few seeds. 2. A small grouping of vivid dark green broccoli florets with delicate natural texture and pale green stems, lightly frosted. 3. A small grouping of separate ivory white cauliflower florets with a hint of green stalks, lightly frosted. 4. A squat orange pumpkin with a thick freshly cut orange wedge in front showing seeds.
Middle row left to right: 1. Dark green spinach leaves with two small deep-green frozen chopped spinach portions, spinach only, no bowl. 2. Two long slender tapered raw skinless ALASKA POLLOCK WHITE FISH fillets overlapping diagonally, very pale ivory to pearly white translucent lean whitefish flesh, delicate parallel flaky fibers and a faint grey central seam, realistic uneven fillet shape, zero orange, NO salmon, not chicken, no skin, no fish heads, no garnish. 3. A white ceramic bowl full of pale tan rolled oats, visibly individual flat oat flakes. 4. A single golden oval short white bread loaf with diagonal scoring and two oval slices of white bread propped against it.
Bottom row left to right: 1. A small white ceramic bowl of thick smooth white sour cream with soft glossy swirl, no garnish. 2. A heap of fine white wheat flour in a light wooden bowl with a tiny dusting beside it. 3. One upright clear unbranded plastic bottle filled with clear golden sunflower oil, yellow cap, no writing. 4. A small clear glass salt shaker with a perforated silver lid full of salt, a little white salt spilling in front.
All twelve separate products must be present in their specified exact cells. No other objects. No illustration, painting or cartoon; true professional food photography. Keep composition strictly rectilinear, shot independently, same distance and lighting.
```

</details>
