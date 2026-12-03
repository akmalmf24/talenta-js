# The official Playwright image bundles Node, Chromium, all its system
# dependencies, and Xvfb — exactly what the headed Mekari login needs on a
# server with no display.
FROM mcr.microsoft.com/playwright:v1.47.0-jammy

WORKDIR /app

ENV NODE_ENV=production \
    TZ=Asia/Jakarta

# Install dependencies first for better layer caching. Skip the postinstall
# browser download — the base image already ships Chromium.
COPY package.json ./
RUN npm install --omit=dev --ignore-scripts

COPY . .

RUN chmod +x scripts/entrypoint.sh scripts/run-headed-vps.sh 2>/dev/null || true

EXPOSE 8000

ENTRYPOINT ["./scripts/entrypoint.sh"]
CMD ["scheduler"]
