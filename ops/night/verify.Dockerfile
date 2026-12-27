FROM node:24-bookworm-slim
RUN sed -i 's|deb.debian.org|mirror.yandex.ru|g' /etc/apt/sources.list.d/debian.sources \
 && apt-get update && apt-get install -y --no-install-recommends \
    python3 git ca-certificates openssl ffmpeg procps util-linux \
 && rm -rf /var/lib/apt/lists/*
ENV HOME=/tmp LANG=C.UTF-8 TELEGRAM_POLLING=false BOT_PLATFORM=telegram PYTHONDONTWRITEBYTECODE=1
USER node
WORKDIR /repo
