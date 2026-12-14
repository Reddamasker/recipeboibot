"""Build Dishfinder campaign URLs offline. Network operations require an explicit flag."""
import argparse
import json
import re
import sys
import urllib.error
import urllib.parse as url
import urllib.request as request

PLATFORMS = ("instagram", "tiktok")


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def fetch(address):
    req = request.Request(address, headers={"User-Agent":"RecipeLinksPreviewBot/1.0"})
    try:
        response = request.build_opener(NoRedirect).open(req, timeout=12)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        return response.status, response.headers.get("Location"), response.read(500)


def destination(network, campaign):
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,62}", campaign):
        raise ValueError("Используйте публичный код ролика из строчных латинских букв, цифр, _ и -")
    if network not in PLATFORMS:
        raise ValueError(network)
    return "https://dishfinder.ru/?" + url.urlencode(
        dict(utm_source=network, utm_medium="social", utm_campaign=campaign))


def verify(short, expected, get=fetch):
    if not re.fullmatch(r"https://clck\.ru/[A-Za-z0-9_-]{2,40}", short):
        raise ValueError("Ожидается короткая ссылка clck.ru")
    address = short
    for _ in range(5):
        parts = url.urlsplit(address)
        if parts.scheme != "https" or parts.netloc not in ("clck.ru", "sba.yandex.ru", "dishfinder.ru"):
            raise ValueError("Неожиданный внешний домен в цепочке переходов")
        if parts.netloc == "dishfinder.ru" and address != expected:
            raise ValueError("Целевой адрес отличается от ожидаемой ссылки с метками")
        code, location, _ = get(address)
        if code == 200 and address == expected:
            return True
        if code not in (301, 302, 303, 307, 308) or not location:
            break
        address = url.urljoin(address, location)
    raise ValueError("Не удалось подтвердить адрес с метками и ответ сайта 200")


def shorten(target, get=fetch):
    code, _, body = get("https://clck.ru/--?" + url.urlencode({"url":target}))
    if code != 200:
        raise ValueError(f"Кликер ответил HTTP {code}")
    return body.decode("utf-8").strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("campaign")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--shorten", action="store_true", help="Отправить только две публичные ссылки в Яндекс Кликер")
    mode.add_argument("--verify", nargs=2, metavar=("INSTAGRAM", "TIKTOK"), help="Проверить уже созданную пару ссылок")
    args = parser.parse_args()
    failed = False
    for i, network in enumerate(PLATFORMS):
        target = destination(network, args.campaign)
        item = {"network":network, "url":target}
        if args.shorten or args.verify:
            try:
                short = shorten(target) if args.shorten else args.verify[i]
                verify(short, target)
                item.update(short=short, verified=True)
            except (OSError, ValueError, UnicodeError) as error:
                item.update(verified=False, error=str(error))
                failed = True
        print(json.dumps(item, ensure_ascii=False))
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
