# Четыре обложки каталога

15 декабря 2026 года. Во всех трёх контурах у 1 007 из 1 007 карточек есть собственная обложка. Добавлены только четыре недостающих изображения и расширена проверка сохранённых копий. Выпуск сохранил состав каталога, тексты рецептов и ссылки на авторов. Изменений в коде приложения, схеме базы и событиях аналитики нет.

| Обложка | Рецепт на сайте | Файл |
|---|---|---|
| <img src="../public/assets/dinner/community-608565b250b063c3d3fee9b2-generated.jpg" alt="Жареный рис с курицей в медово-чесночном соусе" width="130"> | [Жареный рис с курицей в медово-чесночном соусе](https://dishfinder.ru/recipes/community-608565b250b063c3d3fee9b2) | [JPEG](../public/assets/dinner/community-608565b250b063c3d3fee9b2-generated.jpg) |
| <img src="../public/assets/dinner/community-8f2386279eb57b5108ceceff-generated.jpg" alt="Сливочная томатная паста в одной сковороде" width="130"> | [Сливочная томатная паста в одной сковороде](https://dishfinder.ru/recipes/community-8f2386279eb57b5108ceceff) | [JPEG](../public/assets/dinner/community-8f2386279eb57b5108ceceff-generated.jpg) |
| <img src="../public/assets/dinner/community-9c0e45cb75414415a9274b74-generated.jpg" alt="Домашние пельмени со свининой на пару" width="130"> | [Домашние пельмени со свининой на пару](https://dishfinder.ru/recipes/community-9c0e45cb75414415a9274b74) | [JPEG](../public/assets/dinner/community-9c0e45cb75414415a9274b74-generated.jpg) |
| <img src="../public/assets/dinner/community-f36410618fab78838151b4fd-generated.jpg" alt="Сибас, запечённый с лимоном и орегано" width="130"> | [Сибас, запечённый с лимоном и орегано](https://dishfinder.ru/recipes/community-f36410618fab78838151b4fd) | [JPEG](../public/assets/dinner/community-f36410618fab78838151b4fd-generated.jpg) |

Для четырёх блюд созданы фотореалистичные иллюстрации по составу и способу подачи из опубликованных рецептов. На сайте и в ботах используется штатное имя `community-…-generated.jpg`. В данных каждой из четырёх карточек стоит `imageGenerated: true`. Формат файлов — JPEG, 720 × 720 пикселей. Сохранённые рецепты без собственного изображения получают обложку при чтении, личные фотографии сохраняются. У 404 карточек из [предыдущего выпуска](CATALOG_DEMAND_20261214.md) по-прежнему показаны основные продукты.

## Выпуск и проверка

Рабочий коммит `9aa3ac032b4a9483561dcf856a9f1581a6ae53fb` основан на `b241528`. Выпуск выполнен штатными командами с проверкой перед каждым применением. Время запуска указано по Москве, метки резервных копий БД и архивов исходников — в UTC.

| Контур | Запуск | Резерв БД | Архив исходников | Проверено по HTTPS |
|---|---|---|---|---|
| Тестовый Telegram | 14:11:36 | `20261215T111134Z` | `20261215T110310Z` | 1 007 из 1 007 |
| Основной Telegram и сайт | 14:14:23 | `20261215T111358Z` | `20261215T111413Z` | 1 007 из 1 007 |
| MAX | 14:24:25 | `20261215T112418Z` | `20261215T111559Z` | 1 007 из 1 007 |

- Все 1 260 локальных тестов пройдены без пропусков. На сервере прошли 1 252 проверки тестового Telegram и 1 258 проверок MAX. В каждом образе без Python были пропущены две проверки, обе пройдены локально. Дополнительно на сервере пройдено 13 тестов резервного копирования и восстановления с временными данными.
- В каждом работающем контейнере с его собственной базой проверены все полные карточки, выдача по названию и 42 страницы каталога. Отдельно по публичному адресу каждого контура получены все 1 007 обложек. Каждая вернула HTTP 200 и тип `image/jpeg`, её SHA-256 совпал с файлом выпуска. В каждом контуре 1 007 разных путей и контрольных сумм. Общая сумма SHA-256 по отсортированным тройкам из идентификатора, пути и хеша файла — `190d884e2419ba5f1894e95bcfa8ab140f6294dd53df95c623890338e653e509`.
- В локальном мобильном Chromium через компонент сайта отрисованы все 1 007 карточек на ширине 375 пикселей. Проверены загрузка и декодирование всех изображений, отсутствие заглушек и горизонтальной прокрутки. Повторно сверены 8 042 строки ингредиентов и 5 888 шагов. На рабочем сайте в мобильном Chromium выполнен поиск каждого из четырёх блюд. В выдаче и в открытом рецепте загрузилось правильное изображение, ссылка на источник сохранилась. Тестовые запросы аналитики браузера перехватывались локально. Нативные приложения на физических телефонах не проверялись.
- У всех трёх контейнеров 1 356 файлов `src` и `public` совпадают с архивом коммита. SHA-256 по алгоритму `sourceHash` — `ba8564ea27626cc3e350d361a222b559deb721bc9a122f5ba7fbcee468b10bae`. Проверены готовность приложений, состояние обработчиков медиа, прежние тома БД и неизменность файлов окружения.

<details>
<summary>Промпты для встроенного ImageGen</summary>

К общей части для каждого изображения добавлялось описание соответствующего блюда.

Use case: photorealistic-natural. Asset type: a single square food photograph for a mobile recipe catalogue, full bleed, no typography. FRAME: A beautiful, believable home-cooked meal just served, photographed editorially from a high three-quarter angle roughly 52 degrees above the table, intimate and very appetizing. Single centered serving fills most of the square with the key food in the central area so it reads even in a small landscape thumbnail. Soft directional natural daylight from upper left, subtle contact shadows and realistic colors, a warm light stone counter and a little rumpled natural linen at a far edge. Let the individual ingredients, their glossy and matte textures and the handmade ceramic feel distinctly real. Focus throughout the food, natural asymmetry, restrained styling, no people, no hands, no utensils, no text, no marks, no branding, no graphic overlays.

**Жареный рис с курицей в медово-чесночном соусе**

Honey garlic chicken with vegetable egg fried rice. One low warm ivory speckled stoneware bowl. A mound of separate, lightly golden stir-fried rice grains with scattered tiny cubes of carrot, green peas, bits of yellow scrambled egg and fine scallion rings. On top, slightly off-center towards the back, sit about nine irregular bite-size pieces of seared boneless chicken breast, with caramelised edges coated in glossy amber honey garlic soy glaze, little garlic flecks and sliced green scallion. The glaze is just thick enough to cling to the meat, catching the light. The fried rice remains clearly visible around the chicken and across the foreground. No sesame seeds, no breading, no raw food.

**Сливочная томатная паста в одной сковороде**

Creamy tomato pappardelle with spinach, cherry tomatoes, Parmesan and basil, one serving in a shallow off-white handmade pasta bowl. Wide, flat, long silky ribbons of pasta gently tangled into relaxed folds, evenly coated with a velvety coral-orange tomato cream sauce. A handful of softened glistening red cherry tomato halves, small folds of dark green wilted spinach and a few thin curved slivers of cooked red onion nestled between the noodles. Finish with delicate grated Parmesan shavings and three fresh green basil leaves. Evoke a simple Italian home kitchen, fresh and inviting. The pasta must be really broad ribbons, not spaghetti, not tubes. No meat, no seafood, no extras.

**Домашние пельмени со свининой на пару**

Homemade steamed pork dumplings with ginger and green onion on a modest bed of white rice. Five individual crescent-shaped dumplings in a low muted blue-gray stoneware bowl. Their delicately pleated handmade wheat wrappers are pale ivory, slightly translucent and satiny from steaming, with little touches of golden browning specifically along the bottom edges from a brief pan sear. One dumpling turned gently on its side reveals a partly golden base. A little dark soy sauce, tiny dabs of red chili sauce, scattered thin green scallion rings and a few sesame seeds. Rice shows in the gaps and near the rim. Freshly steamed and tender, modest realistic portions, softly imperfect folds, visually distinct dumplings. No broth, no dipping dishes, no extra vegetables.

**Сибас, запечённый с лимоном и орегано**

Oven-roasted European sea bass with lemon and dried oregano. On a simple oval warm white ceramic platter, two tender, naturally tapered fillets taken off the backbone after roasting one sea bass. Arrange diagonally, very slightly overlapping. One fillet shows lightly blistered silver-grey skin with delicate golden edges and natural tiny scales pattern, the other reveals moist opaque pearly white flaky flesh and its natural fine flake structure. A restrained sprinkling of dried oregano, a little black pepper, a sheen of clear cooking juices, and three fresh yellow lemon wedges tucked against the fillets. Natural fish proportions fill the frame. Mediterranean simplicity. No head, no tail, no whole fish, no bones, no cutlery, no sauce, no green salad, no vegetables or extra garnish.

</details>
