# The official Playwright image bundles Chromium, all its system dependencies,
# and Xvfb — exactly what the headed Mekari login needs on a server with no
# display. It ships Node 20, but we need Node 24+ for the built-in node:sqlite
# module (DatabaseSync), so we install Node 24 over it via NodeSource.
FROM mcr.microsoft.com/playwright:v1.47.0-jammy

WORKDIR /app

ENV NODE_ENV=production \
    TZ=Asia/Jakarta

# Replace the bundled Node with Node 24 (node:sqlite is unflagged from v24).
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates gnupg \
    && curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && node -v \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Install dependencies first for better layer caching. Use the lockfile so the
# installed Playwright version matches the browsers bundled in this base image
# (v1.47.0) — a newer Playwright would look for a browser revision that isn't
# here. Skip the postinstall browser download; the base image already ships it.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY . .

RUN chmod +x scripts/entrypoint.sh scripts/run-headed-vps.sh 2>/dev/null || true

EXPOSE 8000

ENTRYPOINT ["./scripts/entrypoint.sh"]
CMD ["scheduler"]
