FROM node:22-bookworm-slim

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
    ffmpeg \
    ca-certificates \
    tar \
    unzip \
    python3 \
    python3-pip \
    && python3 -m pip install --no-cache-dir --break-system-packages yt-dlp \
    && ln -s /usr/bin/python3 /usr/bin/python \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

EXPOSE 3000 3001

ENTRYPOINT ["node", "index.js"]