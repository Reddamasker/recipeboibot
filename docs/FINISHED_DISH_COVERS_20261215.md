# Четыре обложки блюд из курицы

15 декабря 2026 года. В «Твоих рецептах» заменили четыре коллажа с одним и тем же изображением сырого филе. Для каждой карточки сгенерировали отдельное изображение готового блюда во встроенном ImageGen. Состав и подачу сверили с ингредиентами и шагами приготовления.

| Рецепт на сайте | Обложка в репозитории |
|---|---|
| [Куриное филе по-французски с болгарским перцем](https://dishfinder.ru/recipes/vkuso-104414) | [vkuso-104414.jpg](../public/assets/dinner/vkuso-104414.jpg) |
| [Спагетти с курицей в сливках с прованскими травами](https://dishfinder.ru/recipes/vkuso-104857) | [vkuso-104857.jpg](../public/assets/dinner/vkuso-104857.jpg) |
| [Салат из куриного филе и моцареллы с творожным соусом](https://dishfinder.ru/recipes/vkuso-104867) | [vkuso-104867.jpg](../public/assets/dinner/vkuso-104867.jpg) |
| [Куриные рулетики с беконом и чесноком на сковороде](https://dishfinder.ru/recipes/vkuso-104887) | [vkuso-104887.jpg](../public/assets/dinner/vkuso-104887.jpg) |

В рабочем коммите `e30e1c2e73ed683313d00ca65be33b8df93e0d81` изменены только эти четыре файла. Все четыре JPEG имеют размер 720 × 720 пикселей. Адреса и признак `imageGenerated: true` сохранены. Уже открывавшие карточки пользователи могут видеть прежнюю обложку в течение часа из-за `max-age=3600`. События аналитики, содержимое рецептов и пользовательские данные не менялись.

После первого этапа осталось 400 коллажей с продуктами из 404, указанных в [предыдущем отчёте](CATALOG_COVERS_20261215.md). Среди них нашлись ещё 72 обложки с тем же изображением сырого филе. Сравнили фрагменты в разных положениях и масштабах и визуально сверили найденные совпадения. Четыре обложки, добавленные при прошлом выпуске, оставили без изменений.

## Публикация первого этапа

Штатные `--check` и `--apply` выполнены по очереди. Время запуска указано по Москве, имена копий содержат время UTC.

| Контур | Запуск | Резерв БД | Архив исходников |
|---|---|---|---|
| Тестовый Telegram | 17:14:26 | `20261215T141425Z` | `20261215T140605Z` |
| Основной Telegram и сайт | 17:16:26 | `20261215T141600Z` | `20261215T141617Z` |
| MAX | 17:27:18 | `20261215T142711Z` | `20261215T141854Z` |

- Локально прошли все 1 260 тестов. На сервере прошли 1 252 проверки тестового Telegram и 1 258 MAX. Оба образа пропустили по две проверки для Python. Они прошли локально. Отдельно на сервере прошли 13 тестов хранилища на временных данных.
- Локально в Chromium проверены 1 007 карточек, 1 007 декодированных изображений, 8 042 позиции ингредиентов и 5 888 шагов. Заглушек и переполнений нет. На сайте проверены поиск, плитка и открытие всех четырёх рецептов. Аналитика перехвачена в браузере локально.
- В каждом контуре проверены все 42 страницы, 1 007 карточек каталога, поиск по точному названию, 18 полных ответов API и 1 007 разных JPEG по HTTPS. Байты каждого изображения совпали с файлом в контейнере. Состав и содержимое 1 356 файлов `src/public` во всех контейнерах совпали с архивом Git. SHA-256 по алгоритму `sourceHash` равен `ee5df94e342aa5bd59e369d7fb9636e557f83a1b008b54f0eca24093b0890db2`. Файлы окружения и подключённые тома контуров сохранились.
- Изменения отдельной страницы `/my-recipes/` до `d884ffa` включены без изменений. После объединения прошли шесть проверок страницы и каталога. Публикация страницы в Nginx выполнялась отдельно.

<details>
<summary>Промпты для четырёх обложек</summary>

**Куриное филе по-французски с болгарским перцем**

Use case: photorealistic-natural. A single square editorial food photo for a mobile recipe cover. Show the finished Russian домашнее куриное филе по-французски с болгарским перцем, freshly baked. Two flattened boneless chicken breast cutlets baked to juicy, completely opaque white doneness, each individually topped with a generous layer of softened red bell pepper strips and sautéed onion half-rings, all under a thin, savory melted cheese crust, bubbly and toasted golden brown in small irregular patches. Some soft red strips peek through the cheese. A slice is cut across the front cutlet and slightly separated to show the clearly white cooked meat fibres beneath the colorful topping. A little glistening golden cooking juice around the base. Tasty, naturally irregular homemade food on a clean ivory speckled stoneware plate. The two cutlets fill the frame, viewed from a high three-quarter angle. The front cut edge and the golden topping are centered, safe inside a wide mobile thumbnail crop. Soft directional window light from the left, warm pale stone tabletop, neutral linen just at the far border. True camera optics, subtle natural texture, appetizing and fresh. Only the finished hot plated dish. No raw food, no pink, grey or translucent meat, no raw vegetable props, no seasoning bowls, no extra garnish, no side dish, no people, no typography or watermark.

**Спагетти с курицей в сливках с прованскими травами**

Use case: photorealistic-natural. A single square editorial food photograph for a mobile recipe cover. Spaghetti with diced cooked chicken breast, cream and herbes de Provence. A generous casually twirled mound of long delicate yellow spaghetti strands glistening with a silky pale cream sauce and studded generously with bite-sized hand-cut cubes of chicken breast, lightly sautéed on the edges, fully cooked with pure white fibrous interiors, tiny bits of translucent diced sautéed onion and scattered flecks of dried Provençal herbs. Glossy cream just coats the strands. Shallow ivory speckled stoneware pasta bowl. No tomato, cheese, basil leaves, mushrooms or grated toppings. The finished dish fills most of the square in a close high three-quarter view. Make its distinguishing features clear in the central area, safe for a horizontal crop. Natural soft directional window light from the left, warm pale stone tabletop, neutral linen just at the far border. True camera optics, appetizing natural texture, homemade, unpretentious and fresh. Only the plated completed dish with its own ingredients. No uncooked meat, no grey or translucent chicken, no unrelated props, no raw ingredient display, no side dishes, no hands, no typography or watermark.

**Салат из куриного филе и моцареллы с творожным соусом**

Use case: photorealistic-natural. A single square editorial food photograph for a mobile recipe cover. A bright fresh Russian chicken and mozzarella salad with a cucumber and cottage cheese dressing, served on an elegant wide matte ivory ceramic plate. An appetizing loose arrangement of thinly sliced paprika pan-seared chicken breast showing the distinct golden seasoned edges and opaque fully cooked white meat interiors, halved ripe cherry tomatoes, small fresh white mozzarella balls, finely chopped fresh green basil scattered on top. Tucked against one edge of the salad a single generous spoonful of the thick white curd dressing with finely shredded green cucumber. The dish looks lively and homemade. No lettuce, no croutons, no other ingredients, no extra bowls. The finished dish fills most of the square in a close high three-quarter view. Make its distinguishing features clear in the central area, safe for a horizontal crop. Natural soft directional window light from the left, warm pale stone tabletop, neutral linen just at the far border. True camera optics, appetizing natural texture, homemade, unpretentious and fresh. Only the plated completed dish with its own ingredients. No uncooked meat, no grey or translucent chicken, no unrelated props, no raw ingredient display, no side dishes, no hands, no typography or watermark.

**Куриные рулетики с беконом и чесноком на сковороде**

Use case: photorealistic-natural. A single square editorial food photograph for a mobile recipe cover. Garlic chicken rolls wrapped in bacon, seared in a skillet and served on a warm ivory stoneware plate. Five short plump boneless chicken breast pieces each snugly spirally wrapped with a strip of thin bacon pan-fried to golden chestnut brown caramelized crisp rippled edges. One roll in front cut cleanly diagonally across and opened to show solid opaque fully cooked bright white chicken fibres with a single slender sliver of garlic inside, surrounded by a thin layer of crispy browned bacon. A few drops of savoury pan juices, faint specks of black pepper. Simple, irresistible, juicy glossy highlights on the crispy browned bacon. No added garnish, no herbs, no sauce, no cheese, no skewers, no pink meat. The finished dish fills most of the square in a close high three-quarter view. Make its distinguishing features clear in the central area, safe for a horizontal crop. Natural soft directional window light from the left, warm pale stone tabletop, neutral linen just at the far border. True camera optics, appetizing natural texture, homemade, unpretentious and fresh. Only the plated completed dish with its own ingredients. No uncooked meat, no grey or translucent chicken, no unrelated props, no raw ingredient display, no side dishes, no hands, no typography or watermark.

</details>
